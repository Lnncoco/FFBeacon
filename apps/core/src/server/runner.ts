import type { Database } from 'bun:sqlite';
import { existsSync, renameSync, rmSync, statSync } from 'node:fs';
import {
  type Config,
  type ErrorCode,
  type ErrorInfo,
  type FfmpegInfo,
  makeError,
  type TaskBuild,
  type TaskKind,
} from '@ffbeacon/contract';
import { createProgressTracker } from '@ffbeacon/ffmpeg';
import { currentBuild } from './build';
import { partialOutputPath, removePartialOutput } from './paths';
import { killProcessTree } from './process';
import { getMediaById } from './repo/media';
import {
  appendTaskWarning,
  failTask,
  finishTaskDone,
  getTaskById,
  markTaskRunning,
  nextQueuedTask,
  setTaskChildPid,
  type TaskRow,
  toTaskSummary,
  updateTaskPhase,
  updateTaskProgress,
} from './repo/tasks';
import { openTaskLog, type TaskLogSink } from './service/log-sink';
import {
  baseMetricsJson,
  buildMeasureArgv,
  durationMsFromStored,
  MEASURE_TIMEOUT_MS,
  measureContextFromStored,
  metricsJsonOf,
  parseMeasurement,
  targetHitOf,
  targetSizeMbOf,
} from './service/metrics';
import { recordOutputFacts } from './service/output-facts';
import { cleanupTrialTemp } from './service/tmp';
import { ensureTrialDirs } from './service/trial';
import type { EventBus } from './sse';

export interface TaskRunner {
  /** Dequeues whatever is queued right now. */
  start(): void;
  /** Re-checks the queue; call after a row was committed as `queued`. */
  notify(): void;
  /** Kills in-flight jobs and waits for them to exit. */
  stop(): Promise<void>;
  activeCount(): number;
  /** Kills a running job's process tree; false when it is not running here. */
  requestCancel(taskId: string): boolean;
}

export interface RunnerOptions {
  db: Database;
  dataDir: string;
  ffmpeg: FfmpegInfo;
  execution: Config['execution'];
  events?: EventBus;
  now?: () => number;
  /** Identity of this process; recorded per task and in the run's log header. */
  build?: TaskBuild;
  /** Test seam: observes the spawned encoder pid (process-tree kill checks). */
  onSpawn?: (taskId: string, pid: number) => void;
}

/** The subprocess surface the scheduler touches; avoids Bun's spawn generics. */
interface LiveProcess {
  readonly pid: number;
  kill(signal?: number | NodeJS.Signals): void;
}

interface RunningJob {
  taskId: string;
  kind: TaskKind;
  pid: number;
  /** Set right after the spawn; null before it and after a failed spawn. */
  proc: LiveProcess | null;
  cancelRequested: boolean;
  timedOut: boolean;
  exited: Promise<void>;
}

const STDERR_TAIL_BYTES = 4096;
const PROGRESS_INTERVAL_MS = 1000;
const DRAIN_GRACE_MS = 5000;
/** After the kill helper returns, the child gets this long before SIGKILL. */
const KILL_WATCHDOG_MS = 15_000;
/** A child that survives SIGKILL must not hold a trial slot past this. */
const STUCK_SLOT_RELEASE_MS = 10_000;

/**
 * One in-process scheduler with two independent queues (interface.md §4.3):
 * trials and renders each fill their own concurrency slot, so a long trial
 * pair cannot starve an approved render. `notify` re-checks queued rows, so
 * the queues live in SQLite and survive a restart.
 */
export function createTaskRunner(options: RunnerOptions): TaskRunner {
  const { db, execution, events } = options;
  const now = options.now ?? Date.now;
  const jobs = new Map<string, RunningJob>();
  let pumping = false;
  let stopping = false;

  const publish = (row: TaskRow | null): void => {
    if (events && row) {
      events.publish(toTaskSummary(row));
    }
  };

  const runningOf = (kind: TaskKind): number => {
    let count = 0;
    for (const job of jobs.values()) {
      if (job.kind === kind) {
        count += 1;
      }
    }
    return count;
  };

  const pump = (): void => {
    if (pumping || stopping) {
      return;
    }
    pumping = true;
    try {
      while (runningOf('trial') < execution.trial_concurrency) {
        const row = nextQueuedTask(db, 'trial');
        if (!row) {
          break;
        }
        // A CAS miss means the row was canceled between the SELECT and now;
        // keep dequeuing instead of spinning on the same row.
        launch(row);
      }
      while (runningOf('render') < execution.render_concurrency) {
        const row = nextQueuedTask(db, 'render');
        if (!row) {
          break;
        }
        launch(row);
      }
    } finally {
      pumping = false;
    }
  };

  const launch = (row: TaskRow): boolean => {
    const ffmpegPath = options.ffmpeg.path;
    if (ffmpegPath === null) {
      // The row is still `queued`; the running-only failure CAS needs the
      // transition first.
      const failed = failTaskAfterMark(
        row,
        makeError(
          'ffmpeg_missing',
          'ffmpeg was not found, so the queued task cannot run.',
          'Install ffmpeg, put it under ./bin, or set ffmpeg.path in config.json.',
          {},
        ),
      );
      publish(failed);
      return false;
    }

    const argv = parseArgv(row.argv_json);
    if (!argv) {
      const failed = failTaskAfterMark(
        row,
        makeError(
          'ffmpeg_failed',
          'The stored command could not be read.',
          'Create the task again.',
          { reason: 'argv_unreadable' },
        ),
      );
      publish(failed);
      return false;
    }

    const startedIso = new Date(now()).toISOString();
    const runMetaJson = JSON.stringify({
      build: options.build ?? currentBuild(),
      started_at: startedIso,
    });
    const running = markTaskRunning(db, row.id, startedIso, runMetaJson);
    if (!running) {
      return false;
    }
    publish(running);

    const job: RunningJob = {
      taskId: row.id,
      kind: row.kind === 'render' ? 'render' : 'trial',
      pid: -1,
      proc: null,
      cancelRequested: false,
      timedOut: false,
      exited: Promise.resolve(),
    };
    jobs.set(row.id, job);
    job.exited = runJob(running, argv, ffmpegPath, job)
      .catch((error: unknown) => {
        // A throw here would otherwise strand the row in `running` until the
        // next boot recovery; record it as a failure while the slot is closed.
        const reason = error instanceof Error ? error.message : String(error);
        try {
          const current = getTaskById(db, row.id);
          if (current?.status === 'running') {
            removePartialOutput(row.output_path, row.id);
            publish(
              failTask(db, row.id, {
                error: makeError(
                  'unknown',
                  'The task runner failed unexpectedly.',
                  'Check the server console, then create the task again.',
                  { reason },
                ),
                nowIso: new Date(now()).toISOString(),
              }),
            );
          }
        } catch {
          // The failure handler must never leak a rejection into `stop()`.
        }
      })
      .finally(() => {
        jobs.delete(row.id);
        pump();
      })
      .catch(() => {
        // The cleanup above must not be rethrown to `stop()` callers.
      });
    return true;
  };

  /**
   * A row that is `queued` cannot be failed by `failTask` (CAS is running only),
   * so it is canceled first and the failure is recorded through the same path a
   * crash uses at boot.
   */
  const failTaskAfterMark = (row: TaskRow, error: ErrorInfo): TaskRow | null => {
    const running = markTaskRunning(db, row.id, new Date(now()).toISOString());
    if (!running) {
      return null;
    }
    return failTask(db, row.id, { error, nowIso: new Date(now()).toISOString() });
  };

  const runJob = async (
    row: TaskRow,
    argv: string[],
    ffmpegPath: string,
    job: RunningJob,
  ): Promise<void> => {
    const logPath = row.log_path;
    const finalOutputPath = row.output_path;
    // Encode beside the final path and rename only after a successful exit, so
    // a failure can never truncate a deliverable that already existed.
    const runOutputPath =
      finalOutputPath === null ? null : partialOutputPath(finalOutputPath, row.id);
    const executionArgv = executionArgvFor(argv, finalOutputPath, runOutputPath);
    const discardPartial = (): void => {
      removePartialOutput(finalOutputPath, row.id);
    };
    const timeoutSeconds =
      job.kind === 'render' ? execution.render_timeout_seconds : execution.trial_timeout_seconds;
    const timeoutConfigKey =
      job.kind === 'render'
        ? 'execution.render_timeout_seconds'
        : 'execution.trial_timeout_seconds';
    let sink: TaskLogSink | null = null;
    let stderrTail = '';
    const tracker = createProgressTracker(durationOf(row));
    let lastProgressAt = 0;
    let muxingMarked = false;

    const onProgressLine = (line: string): void => {
      if (!tracker.consume(line)) {
        return;
      }
      const state = tracker.state();
      if (state.ended && !muxingMarked) {
        // ffmpeg is done writing frames but may still be finalizing the
        // container; 100% must not read as "finished" yet (plan T2.1).
        muxingMarked = true;
        publish(updateTaskPhase(db, row.id, 'muxing', ['probing', 'encoding']));
      }
      const nowMs = now();
      if (!state.ended && nowMs - lastProgressAt < PROGRESS_INTERVAL_MS) {
        return;
      }
      lastProgressAt = nowMs;
      const updated = updateTaskProgress(db, row.id, {
        progress: state.progress,
        speed: state.speed,
        eta_seconds: etaSeconds(state.progress, state.speed, durationOf(row)),
      });
      // A CAS miss means cancel/terminal already won; nothing to publish.
      publish(updated);
    };

    let exitCode = -1;
    let spawnError: string | null = null;
    // The timeout budget is a deadline across every pass of the job: a two-pass
    // target-size encode gets one wall clock for analysis plus encode
    // (docs/ffmpeg.md §6.2), and the kill lands on whichever pass is live.
    let currentProc: LiveProcess | null = null;
    const deadline = now() + timeoutSeconds * 1000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const armTimer = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(
        () => {
          job.timedOut = true;
          const proc = currentProc;
          if (proc !== null) {
            void killProcessTree(proc.pid, { forceFallback: () => killQuietly(proc) });
          }
        },
        Math.max(1, deadline - now()),
      );
    };

    const spawnPass = async (passArgv: string[], track: boolean): Promise<void> => {
      const proc = Bun.spawn({
        cmd: [ffmpegPath, ...passArgv],
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        // POSIX cancellation signals the whole process group, so the encoder
        // must lead its own group; Windows walks the tree with taskkill /T.
        detached: process.platform !== 'win32',
      });
      currentProc = proc;
      job.proc = proc;
      job.pid = proc.pid;
      setTaskChildPid(db, row.id, proc.pid);
      options.onSpawn?.(row.id, proc.pid);
      // A cancel that arrived between `markTaskRunning` and this spawn found no
      // process yet; kill the freshly started encoder instead of letting it run.
      if (job.cancelRequested) {
        cancelJob(job);
      }

      // Pass 1 produces no deliverable; its stdout feeds the log only so the
      // progress bar reflects the real encode instead of resetting to zero.
      const readStdout = pumpStream(proc.stdout, sink, track ? onProgressLine : () => {});
      const readStderr = pumpStream(proc.stderr, sink, (line) => {
        stderrTail = appendTail(stderrTail, `${line}\n`);
      });

      exitCode = await proc.exited;
      // Stop the wall-clock timer before draining pipes: a process that already
      // exited must never be re-marked as timed out while its output drains.
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      // A grandchild that inherited the pipes can keep them open after the
      // encoder exits; the slot must not hang on that forever.
      await settlesWithin(Promise.all([readStdout, readStderr]), DRAIN_GRACE_MS);
    };

    const metaFlags = compileMetaFlags(row.compile_meta_json);

    try {
      try {
        ensureTrialDirs(options.dataDir);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        publish(
          failTask(db, row.id, {
            error: makeError(
              'output_not_writable',
              'The task directories could not be created.',
              'Check that the data directory is writable, then create the task again.',
              { reason: 'ensure_dirs_failed', detail: reason },
            ),
            nowIso: new Date(now()).toISOString(),
          }),
        );
        pump();
        return;
      }
      const changed = mediaChanged(db, row);
      if (changed) {
        discardPartial();
        publish(
          failTask(db, row.id, {
            error: makeError(
              'media_changed',
              'The source file changed after it was probed, so this task was not started.',
              'Run `ffbeacon probe` again, then create the task with the refreshed media.',
              { reason: 'source_changed' },
            ),
            nowIso: new Date(now()).toISOString(),
          }),
        );
        pump();
        return;
      }
      if (logPath) {
        // The log sink is its own failure domain: an unwritable log is an
        // output/permission problem, not an encoder spawn failure.
        try {
          sink = openTaskLog(
            logPath,
            runHeader(row, argv, ffmpegPath, options.build ?? currentBuild(), now()),
          );
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          publish(
            failTask(db, row.id, {
              error: makeError(
                'output_not_writable',
                'The task log could not be opened.',
                'Check that the data directory is writable, then create the task again.',
                { reason: 'log_open_failed', detail: reason },
              ),
              nowIso: new Date(now()).toISOString(),
            }),
          );
          pump();
          return;
        }
      }

      armTimer();
      const pass1 = metaFlags.pass1Argv;
      let startMainPass = true;
      if (pass1 !== null) {
        await spawnPass(pass1, false);
        if (job.cancelRequested || job.timedOut || spawnError !== null || exitCode !== 0) {
          // Leave exitCode/spawnError as the pass-1 values; the shared failure
          // handling below reports the analysis pass with its stderr tail.
          startMainPass = false;
        } else {
          exitCode = -1;
          spawnError = null;
          armTimer();
        }
      }
      if (startMainPass) {
        await spawnPass(executionArgv, true);
      }
    } catch (error) {
      spawnError = error instanceof Error ? error.message : String(error);
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (sink) {
        const notes = [
          job.timedOut ? 'timeout' : null,
          job.cancelRequested ? 'canceled' : null,
          spawnError !== null ? `spawn failed: ${spawnError}` : null,
        ].filter((note): note is string => note !== null);
        try {
          await sink.end(
            `===== exit ${exitCode}${notes.length > 0 ? ` (${notes.join(', ')})` : ''} | ${new Date(now()).toISOString()} =====`,
          );
        } catch {
          // The log file is best effort; a failed close must not change state.
        }
      }
    }

    if (job.cancelRequested) {
      discardPartial();
      pump();
      return;
    }

    if (job.timedOut) {
      discardPartial();
      publish(
        failTask(db, row.id, {
          error: makeError(
            'timeout',
            'The task exceeded its time limit and was stopped.',
            `Trim a shorter range, pick a faster preset, or raise ${timeoutConfigKey}.`,
            {
              timeout_seconds: timeoutSeconds,
              stderr_tail: truncate(stderrTail),
            },
          ),
          nowIso: new Date(now()).toISOString(),
        }),
      );
      pump();
      return;
    }

    if (spawnError !== null || exitCode !== 0) {
      discardPartial();
      const classified = spawnError === null ? classifyFfmpegFailure(stderrTail) : null;
      const error =
        spawnError !== null
          ? makeError(
              'ffmpeg_failed',
              'The encoder process could not be started.',
              'Check the ffmpeg path in config.json and that the binary is executable.',
              { reason: 'spawn_failed', stderr_tail: truncate(spawnError) },
            )
          : makeError(
              classified?.code ?? 'ffmpeg_failed',
              classified?.message ?? 'The encoder process exited with an error.',
              classified?.hint ??
                'Read the task log for the failing filter or encoder option, then adjust the parameters.',
              { exit_code: exitCode, stderr_tail: truncate(stderrTail) },
            );
      publish(failTask(db, row.id, { error, nowIso: new Date(now()).toISOString() }));
      pump();
      return;
    }

    // Two-pass passlog files are plan artifacts, not deliverables; the task is
    // past its failure points, so they can go before the output is committed.
    const passlogPrefix = passlogPrefixOf(argv);
    if (passlogPrefix !== null) {
      removePasslogFiles(passlogPrefix);
    }

    const bytes = fileSize(runOutputPath);
    if (bytes === null || bytes <= 0) {
      publish(
        failTask(db, row.id, {
          error: makeError(
            'ffmpeg_failed',
            'The encoder reported success but produced no output.',
            'Check the task log and the output path permissions.',
            { reason: 'output_missing', stderr_tail: truncate(stderrTail) },
          ),
          nowIso: new Date(now()).toISOString(),
        }),
      );
      pump();
      return;
    }

    let metricsJson: string | null = null;
    publish(updateTaskPhase(db, row.id, 'finalizing', ['probing', 'encoding', 'muxing']));
    const targetMb = targetSizeMbOf(row.params_json);
    const targetHit = targetHitOf(bytes, targetMb);
    if (targetHit === false && targetMb !== null) {
      // Written before `done` so the published summary carries the warning.
      appendTaskWarning(db, row.id, {
        code: 'target_missed',
        message: `The encoded size missed the ${targetMb} MB target by more than 5%.`,
      });
    }
    if (job.kind === 'trial' && metaFlags.metricsRequested) {
      publish(updateTaskPhase(db, row.id, 'measuring', ['probing', 'encoding', 'muxing']));
      metricsJson = await measureTrialQuality(
        row,
        runOutputPath as string,
        ffmpegPath,
        job,
        bytes,
        targetHit,
      );
      if (job.cancelRequested) {
        discardPartial();
        pump();
        return;
      }
    } else {
      metricsJson = baseMetricsJson({ outputBytes: bytes, durationMs: durationOf(row), targetHit });
    }

    if (runOutputPath !== null && finalOutputPath !== null) {
      try {
        commitOutput(runOutputPath, finalOutputPath, row.overwrite !== 0);
      } catch (error) {
        discardPartial();
        const detail = error instanceof Error ? error.message : String(error);
        const raced = detail === 'output_exists';
        publish(
          failTask(db, row.id, {
            error: raced
              ? makeError(
                  'output_exists',
                  'The output file appeared after this render was confirmed.',
                  'Choose another output name, or pass --overwrite when creating the render.',
                  { reason: 'output_appeared' },
                )
              : makeError(
                  'output_not_writable',
                  'The finished output could not be moved into place.',
                  'Check the output directory permissions and whether the target file is locked.',
                  { reason: 'output_commit_failed', detail },
                ),
            nowIso: new Date(now()).toISOString(),
          }),
        );
        pump();
        return;
      }
    }

    const done = finishTaskDone(db, row.id, {
      output_bytes: bytes,
      metrics_json: metricsJson,
      nowIso: new Date(now()).toISOString(),
    });
    if (!done) {
      // Cancel/terminal won while we were finishing; do not leave a stray file.
      const current = getTaskById(db, row.id);
      if (current?.status === 'canceled') {
        discardPartial();
      }
    }
    publish(done);
    if (done !== null) {
      // docs/spec.md §3.10: probe the deliverable after `done`; failure is a
      // warning on the task, never a state change.
      await recordOutputFacts(db, row, options.ffmpeg.ffprobe);
    }
    if (job.kind === 'trial') {
      sweepTrialTemp();
    }
    pump();
  };

  /**
   * Post-encode SSIM/PSNR pass (interface.md §3). Best effort: an unavailable
   * reference or a failed metric run still leaves the trial `done`, with null
   * numbers and the reason in `metrics.reference`. A cancellation kills the
   * metric child exactly like the encoder.
   */
  const measureTrialQuality = async (
    row: TaskRow,
    outputPath: string,
    ffmpegPath: string,
    job: RunningJob,
    bytes: number,
    targetHit: boolean | null,
  ): Promise<string | null> => {
    const context = measureContextFromStored(row.params_json, row.compile_meta_json);
    if (context === null) {
      // The comparison chain cannot be proven (older rows, hand-written
      // fixtures); fall back to the plain size/bitrate record.
      return baseMetricsJson({
        outputBytes: bytes,
        durationMs: durationMsFromStored(row.compile_meta_json),
        targetHit,
      });
    }
    const durationMs = durationMsFromStored(row.compile_meta_json);
    const failure = (reason: string): string =>
      metricsJsonOf({
        outputBytes: bytes,
        durationMs,
        ssim: null,
        psnr: null,
        targetHit,
        context,
        measuredAt: null,
        reason,
      });

    const sourcePath = row.source_path_snapshot;
    if (!sourcePath || !existsSync(sourcePath)) {
      return failure('source_missing');
    }

    const verifying = updateTaskProgress(db, row.id, {
      progress: 1,
      speed: null,
      eta_seconds: null,
      phase: 'verifying',
    });
    publish(verifying);

    let child: ReturnType<typeof Bun.spawn>;
    try {
      child = Bun.spawn({
        cmd: [ffmpegPath, ...buildMeasureArgv({ sourcePath, outputPath, context })],
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'pipe',
        detached: process.platform !== 'win32',
      });
    } catch {
      return failure('measure_spawn_failed');
    }
    job.proc = child;
    job.pid = child.pid;
    if (job.cancelRequested) {
      cancelJob(job);
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void killProcessTree(child.pid, { forceFallback: () => killQuietly(child) });
    }, MEASURE_TIMEOUT_MS);
    let tail = '';
    const readStderr = pumpStream(child.stderr as ReadableStream<Uint8Array>, null, (line) => {
      tail = appendTail(tail, `${line}\n`);
    });
    let exitCode = -1;
    try {
      exitCode = await child.exited;
    } finally {
      clearTimeout(timer);
    }
    await settlesWithin(readStderr, DRAIN_GRACE_MS);

    if (timedOut) {
      return failure('measure_timeout');
    }
    if (exitCode !== 0) {
      return failure('measure_failed');
    }
    const parsed = parseMeasurement(tail);
    if (parsed.ssim === null && parsed.psnr === null) {
      return failure('no_metrics');
    }
    return metricsJsonOf({
      outputBytes: bytes,
      durationMs,
      ssim: parsed.ssim,
      psnr: parsed.psnr,
      targetHit,
      context,
      measuredAt: new Date(now()).toISOString(),
    });
  };

  /** Post-success retention sweep; it must never change this task's state. */
  const sweepTrialTemp = (): void => {
    try {
      cleanupTrialTemp(db, options.dataDir, { now: now() });
    } catch (error) {
      console.error('[ffbeacon] temp sweep failed:', error);
    }
  };

  /**
   * Kills one job's process tree. On Windows `taskkill /T /F` runs immediately
   * and `proc.kill()` is the fallback when taskkill reports a failure; POSIX
   * gets SIGTERM on the group, 5 s, then SIGKILL. A child that is still alive
   * after the helper returns is raced against a watchdog, then SIGKILLed, and
   * its slot is released even if it never exits (interface.md §4.3/§5.3).
   */
  const cancelJob = (job: RunningJob): void => {
    const proc = job.proc;
    if (!proc) {
      return;
    }
    void (async () => {
      const alive = await killProcessTree(proc.pid, {
        forceFallback: () => killQuietly(proc),
      });
      if (!alive) {
        return;
      }
      let relief: ReturnType<typeof setTimeout> | null = null;
      const watchdog = setTimeout(() => {
        killQuietly(proc, 'SIGKILL');
        relief = setTimeout(() => {
          if (jobs.get(job.taskId) !== job) {
            return;
          }
          jobs.delete(job.taskId);
          console.error(
            `[ffbeacon] task ${job.taskId} (pid ${job.pid}) did not exit after SIGKILL; freeing its slot.`,
          );
          pump();
        }, STUCK_SLOT_RELEASE_MS);
        relief.unref?.();
      }, KILL_WATCHDOG_MS);
      watchdog.unref?.();
      void job.exited.then(() => {
        clearTimeout(watchdog);
        if (relief !== null) {
          clearTimeout(relief);
        }
      });
    })();
  };

  return {
    start(): void {
      pump();
    },
    notify(): void {
      pump();
    },
    async stop(): Promise<void> {
      stopping = true;
      const exits = [...jobs.values()].map(async (job) => {
        const proc = job.proc;
        if (proc) {
          job.cancelRequested = true;
          await killProcessTree(proc.pid, { forceFallback: () => killQuietly(proc) });
        }
        await job.exited;
      });
      await Promise.all(exits);
    },
    activeCount(): number {
      return jobs.size;
    },
    requestCancel(taskId: string): boolean {
      const job = jobs.get(taskId);
      if (!job) {
        return false;
      }
      // The cancel service already CASed the row to `canceled`; the runner only
      // stops the process and must never write task state again.
      job.cancelRequested = true;
      cancelJob(job);
      return true;
    },
  };
}

function killQuietly(proc: LiveProcess, signal?: NodeJS.Signals): void {
  try {
    proc.kill(signal);
  } catch {
    // Already exited, or the signal is not supported here.
  }
}

function settlesWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void promise
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        resolve();
      });
  });
}

/**
 * First lines of every run. The build/boot line is the anchor when a job was
 * started by an older binary than the one currently on disk: an error in the
 * log can always be traced back to the exact build that produced it.
 */
function runHeader(
  row: TaskRow,
  argv: string[],
  ffmpegPath: string,
  build: TaskBuild,
  nowMs: number,
): string[] {
  const commit = build.commit ? ` (${build.commit.slice(0, 12)})` : '';
  return [
    `===== FFBeacon ${row.kind} ${row.id} | ${new Date(nowMs).toISOString()} =====`,
    `build ${build.version}${commit} | boot ${build.boot_id ?? 'unknown'} | ffmpeg ${ffmpegPath}`,
    `source ${row.source_path_snapshot ?? '-'}`,
    `output ${row.output_path ?? '-'}`,
    `argv ${[ffmpegPath, ...argv].join(' ')}`,
    '',
  ];
}

async function pumpStream(
  stream: ReadableStream<Uint8Array>,
  sink: TaskLogSink | null,
  onLine: (line: string) => void,
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        sink?.write(value);
      }
      pending += decoder.decode(value, { stream: true });
      let newline = pending.indexOf('\n');
      while (newline >= 0) {
        onLine(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        newline = pending.indexOf('\n');
      }
    }
    pending += decoder.decode();
    if (pending !== '') {
      onLine(pending);
    }
  } catch {
    // A killed process closes its pipes mid-read; the exit code decides state.
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released.
    }
  }
}

function parseArgv(text: string | null): string[] | null {
  if (!text) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) && value.every((item) => typeof item === 'string')
      ? (value as string[])
      : null;
  } catch {
    return null;
  }
}

/**
 * Reads the plan extras the runner acts on (docs/spec.md §3.9, ffmpeg.md §6.2):
 * the stored `-pass 1` argv and whether quality metrics were requested.
 */
function compileMetaFlags(compileMetaJson: string | null): {
  pass1Argv: string[] | null;
  metricsRequested: boolean;
} {
  if (!compileMetaJson) {
    return { pass1Argv: null, metricsRequested: false };
  }
  try {
    const meta: unknown = JSON.parse(compileMetaJson);
    if (typeof meta !== 'object' || meta === null) {
      return { pass1Argv: null, metricsRequested: false };
    }
    const record = meta as Record<string, unknown>;
    const pass1 = record.pass1_argv;
    const pass1Argv =
      Array.isArray(pass1) && pass1.every((item) => typeof item === 'string')
        ? (pass1 as string[])
        : null;
    return { pass1Argv, metricsRequested: record.metrics === true };
  } catch {
    return { pass1Argv: null, metricsRequested: false };
  }
}

function passlogPrefixOf(argv: string[]): string | null {
  const index = argv.indexOf('-passlogfile');
  const value = index >= 0 ? argv[index + 1] : undefined;
  return typeof value === 'string' ? value : null;
}

/** Removes x264/x265 passlog artifacts written next to the shared prefix. */
function removePasslogFiles(prefix: string): void {
  for (const suffix of ['-0.log', '-0.log.mbtree']) {
    try {
      rmSync(`${prefix}${suffix}`, { force: true });
    } catch {
      // Best effort; a leftover log only costs a little temp space.
    }
  }
}

function durationOf(row: TaskRow): number | null {
  if (!row.compile_meta_json) {
    return null;
  }
  try {
    const meta: unknown = JSON.parse(row.compile_meta_json);
    if (typeof meta !== 'object' || meta === null) {
      return null;
    }
    const value = (meta as Record<string, unknown>).duration_ms;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function etaSeconds(
  progress: number | null,
  speed: number | null,
  durationMs: number | null,
): number | null {
  if (progress === null || speed === null || speed <= 0 || durationMs === null) {
    return null;
  }
  const remainingMs = durationMs * (1 - progress);
  if (remainingMs <= 0) {
    return 0;
  }
  return Math.round(remainingMs / 1000 / speed);
}

function appendTail(current: string, text: string): string {
  const next = current + text;
  return next.length <= STDERR_TAIL_BYTES ? next : next.slice(-STDERR_TAIL_BYTES);
}

function truncate(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= STDERR_TAIL_BYTES ? trimmed : trimmed.slice(-STDERR_TAIL_BYTES);
}

function fileSize(path: string | null): number | null {
  if (!path) {
    return null;
  }
  try {
    const stats = statSync(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

function executionArgvFor(
  argv: string[],
  finalOutputPath: string | null,
  runOutputPath: string | null,
): string[] {
  if (finalOutputPath === null || runOutputPath === null) {
    return argv;
  }
  const next = [...argv];
  const index = next.lastIndexOf(finalOutputPath);
  if (index >= 0) {
    next[index] = runOutputPath;
  }
  return next;
}

function commitOutput(tempPath: string, finalPath: string, overwrite: boolean): void {
  if (!overwrite) {
    // The confirmation re-checked this, so only a concurrent writer can hit it;
    // renaming without a check would replace their file on POSIX.
    if (existsSync(finalPath)) {
      throw new Error('output_exists');
    }
    renameSync(tempPath, finalPath);
    return;
  }
  try {
    renameSync(tempPath, finalPath);
    return;
  } catch (error) {
    // Windows can refuse to replace an existing target even though the caller
    // asked for --overwrite; remove the old deliverable only in that case.
    if (!existsSync(finalPath)) {
      throw error;
    }
    rmSync(finalPath, { force: true });
    renameSync(tempPath, finalPath);
  }
}

/**
 * interface.md §3: argv geometry and trim bounds were compiled from probed
 * facts, so a source whose size or mtime moved must not be encoded as-is.
 * A vanished source is a change too.
 */
function mediaChanged(db: Database, row: TaskRow): boolean {
  if (!row.media_id) {
    return false;
  }
  const media = getMediaById(db, row.media_id);
  if (!media) {
    // Without the probed row nothing proves the stored argv still matches the
    // file; treat it like a changed source instead of encoding blind.
    return true;
  }
  const path = media.real_path ?? media.path;
  if (!path) {
    return true;
  }
  try {
    const stats = statSync(path);
    return (
      !stats.isFile() || stats.size !== media.size || Math.round(stats.mtimeMs) !== media.mtime_ms
    );
  } catch {
    return true;
  }
}

/** The classified part of a non-zero encoder exit (interface.md §6). */
export interface FfmpegFailure {
  code: ErrorCode;
  message: string;
  hint: string;
}

/**
 * interface.md §6: an encoder that exits non-zero already told us why on
 * stderr. Match the documented English hints so the failure is `encoder_missing`,
 * `filter_missing`, `disk_full` or `output_not_writable` instead of a generic
 * `ffmpeg_failed`; anything unrecognised stays `ffmpeg_failed`.
 */
export function classifyFfmpegFailure(stderr: string): FfmpegFailure | null {
  if (/unknown encoder/i.test(stderr) || /encoder .{0,40}not found/i.test(stderr)) {
    return {
      code: 'encoder_missing',
      message: 'The encoder this task needs is not available in this ffmpeg build.',
      hint: 'Run `ffbeacon doctor` to see verified encoders, then pick another codec or install an ffmpeg build that has it.',
    };
  }
  if (
    /no such filter/i.test(stderr) ||
    /error initializing filter/i.test(stderr) ||
    /failed to configure filter/i.test(stderr)
  ) {
    return {
      code: 'filter_missing',
      message: 'The filter this task needs is not available in this ffmpeg build.',
      hint: 'Run `ffbeacon doctor`, or remove the advanced flag that needs that filter.',
    };
  }
  if (/no space left on device/i.test(stderr)) {
    return {
      code: 'disk_full',
      message: 'The disk ran out of space while encoding.',
      hint: 'Free space on the temporary drive, then create the task again.',
    };
  }
  if (/permission denied/i.test(stderr)) {
    return {
      code: 'output_not_writable',
      message: 'The encoder could not write its output file.',
      hint: 'Check the permissions of the output and data directories, then create the task again.',
    };
  }
  return null;
}
