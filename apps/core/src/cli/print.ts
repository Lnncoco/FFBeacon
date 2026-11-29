import type {
  DoctorData,
  InfoData,
  InspectData,
  PresetListData,
  ProbeData,
  RawData,
  RenderResponse,
  SettingsView,
  SuggestData,
  TaskDetail,
  TaskListData,
  TaskSummary,
  TrialResponse,
  VerifyData,
  WaitData,
} from '@ffbeacon/contract';
import { formatTaskBuild, taskBuildsDiffer } from '@ffbeacon/contract';
import { formatUptime, logError, writeLine } from '../stdio';
import {
  dimensions,
  formatBitrate,
  formatBytes,
  formatDuration,
  formatProgress,
  valueOrDash,
} from './format';

/** Plain-text renderers; commands own IO and exit codes, this file only formats. */

export function printInspect(data: InspectData): void {
  writeLine(`inspect    ${data.path}`);
  for (const [section, payload] of Object.entries(data.sections)) {
    writeLine('');
    writeLine(`== ${section} ==`);
    writeLine(JSON.stringify(payload, null, 2));
  }
}

/** `status [--group] [--ids] [--kind] [--since] [--limit]`. */

export function printSuggest(data: SuggestData): void {
  writeLine(`suggest    ${data.media_id}  estimates only (v${data.suggest_version})`);
  if (data.target_size_mb !== null) {
    writeLine(`target     ${data.target_size_mb} MB (two-pass)`);
  }
  for (const tier of data.tiers) {
    const video = tier.params.video;
    const quality = video.quality === null ? '-' : String(video.quality);
    const bitrate = video.bitrate === null ? '-' : formatBitrate(video.bitrate);
    writeLine('');
    writeLine(
      `${tier.tier.padEnd(9)} quality ${quality.padEnd(4)} bitrate ${bitrate.padEnd(9)} speed ${video.speed}`,
    );
    writeLine(
      `  size ${tier.estimated_output_mb === null ? '-' : `${tier.estimated_output_mb} MB`}  time ${
        tier.estimated_seconds === null ? '-' : `${tier.estimated_seconds}s`
      }  (estimates)`,
    );
    writeLine(`  ${tier.reason}`);
  }
}

/**
 * `trial` — one of `--media`/`--source` and exactly one parameter source:
 * `--params`/`--params-file`/`--preset`, or `--auto` (suggest tiers). The
 * service owns expansion, hashing and queueing; the CLI only resolves paths
 * against its own cwd.
 */

export function printRenderResult(data: RenderResponse): void {
  writeLine(`id         ${data.id}`);
  writeLine(`status     ${data.status} (review it in the UI, then confirm or reject)`);
  writeLine(`media      ${data.media_id}`);
  writeLine(`group      ${data.group_id}`);
  writeLine(`params     ${data.params_hash} contract ${data.params_contract}`);
  writeLine(`output     ${data.output}`);
  writeLine(`derived    ${valueOrDash(data.derived_from)}`);
}

export function printTrialResult(data: TrialResponse): void {
  writeLine(`media      ${data.media_id}`);
  writeLine(`group      ${data.group_id}`);
  for (const task of data.tasks) {
    const reuse = task.reused_from === null ? '' : `  reused from ${task.reused_from}`;
    writeLine(`${task.id}  ${task.status}${reuse}`);
  }
}

/** Public `/api/info?full=1` needs the token from the matching server.json. */

export function printInfoTable(info: InfoData): void {
  writeLine(`FFBeacon ${info.version}${info.commit ? ` (${info.commit.slice(0, 7)})` : ''}`);
  writeLine(
    `server    ${info.server.url}  pid ${info.server.pid}  up ${formatUptime(info.server.uptime)}`,
  );
  writeLine(
    `sqlite    seq ${info.seq}  drafts ${info.counts.drafts}  queued ${info.counts.queued}  running ${info.counts.running}  (WAL)`,
  );
  if (info.ffmpeg.path) {
    writeLine(`ffmpeg    ${info.ffmpeg.version ?? 'unknown version'}  ${info.ffmpeg.path}`);
    writeLine(`ffprobe   ${info.ffmpeg.ffprobe ?? 'missing'}`);
  } else {
    writeLine('ffmpeg    missing');
  }
  writeLine(`config    ${info.config.path}`);
  writeLine(`data      ${info.data_dir}`);
}

export function printSettingsTable(data: SettingsView): void {
  writeLine(`config    ${data.path}`);
  writeLine(`ffmpeg    ${valueOrDash(data.ffmpeg.path)}`);
  writeLine(`ffprobe   ${valueOrDash(data.ffmpeg.ffprobe_path)}`);
  writeLine(
    `queue     trial ${data.execution.trial_concurrency}  render ${data.execution.render_concurrency}`,
  );
  writeLine(`temp      max ${formatBytes(data.execution.max_temp_bytes)}`);
  writeLine(`output    ${valueOrDash(data.output.default_dir)}`);
}

export function printProbeTable(data: ProbeData): void {
  const facts = data.facts;
  writeLine(`probe     ${data.media_id} (${data.cached ? 'cached' : 'fresh'})`);
  writeLine(`container ${valueOrDash(facts.container)}`);
  writeLine(`duration  ${formatDuration(facts.duration_ms)}`);
  writeLine(
    `video     ${valueOrDash(facts.video_codec)} ${dimensions(facts.width, facts.height)} ` +
      `display ${dimensions(facts.display_width, facts.display_height)} ` +
      `rot ${valueOrDash(facts.rotation)} ${valueOrDash(facts.pix_fmt)} ` +
      `${facts.bit_depth === null ? '-' : `${facts.bit_depth}-bit`}`,
  );
  writeLine(
    `motion    ${valueOrDash(facts.fps)} fps avg ${valueOrDash(facts.avg_fps)} ` +
      `VFR ${facts.vfr ? 'yes' : 'no'}  SAR ${valueOrDash(facts.sar)} DAR ${valueOrDash(facts.dar)}`,
  );
  const color = [facts.color.primaries, facts.color.transfer, facts.color.matrix, facts.color.range]
    .filter((part): part is string => part !== null)
    .join('/');
  writeLine(`hdr       ${facts.hdr ? 'yes' : 'no'}${color === '' ? '' : `  ${color}`}`);
  if (facts.audio.length === 0) {
    writeLine('audio     none');
  } else {
    const tracks = facts.audio
      .map((track, index) => {
        const channels = track.channels === null ? '?' : `${track.channels}ch`;
        const rate = track.sample_rate === null ? '?' : String(track.sample_rate);
        const language = track.language === null ? '' : ` ${track.language}`;
        return `${index + 1}: ${valueOrDash(track.codec)} ${channels} ${rate}${language}`;
      })
      .join('  ');
    writeLine(`audio     ${tracks}`);
  }
  writeLine(`subs      ${facts.subtitle_count}`);
  writeLine(`size      ${formatBytes(facts.size)}  bitrate ${formatBitrate(facts.bitrate)}`);
}

export function printDoctor(data: DoctorData): void {
  writeLine(`ffmpeg    ${data.ffmpeg.path}`);
  writeLine(`version   ${valueOrDash(data.ffmpeg.version)}  os ${data.os}`);
  writeLine(`digest    ${data.capability_digest}`);
  writeLine(
    `verified  ${data.verified_at}${data.cached ? ' (cached)' : ''}  expires ${data.expires_at}`,
  );
  writeLine(`hwaccels  ${data.hwaccels.length === 0 ? '-' : data.hwaccels.join(', ')}`);
  writeLine(
    [
      'ENCODER'.padEnd(16),
      'CODEC'.padEnd(5),
      'HW'.padEnd(12),
      'STATUS'.padEnd(10),
      'QUALITY'.padEnd(20),
      'DETAIL',
    ].join(' '),
  );
  for (const row of data.encoders) {
    const status = row.verified ? 'ok' : row.present ? 'failed' : 'absent';
    const quality = `${row.quality_option} ${row.quality_range.min}-${row.quality_range.max}`;
    writeLine(
      [
        row.name.padEnd(16),
        row.codec.padEnd(5),
        row.hwaccel.padEnd(12),
        status.padEnd(10),
        quality.padEnd(20),
        row.error ?? '',
      ].join(' '),
    );
  }
  writeLine(
    `filters   ${data.filters.map((row) => `${row.name} ${row.present ? 'ok' : 'missing'}`).join(', ')}`,
  );
}

export function printPresetsTable(data: PresetListData): void {
  if (data.presets.length === 0) {
    writeLine('no presets');
    return;
  }
  for (const preset of data.presets) {
    const kind = preset.builtin ? 'builtin' : 'custom ';
    writeLine(`${preset.name.padEnd(24)} ${kind} ${preset.description}`);
  }
}

export function printWait(data: WaitData): void {
  for (const task of data.tasks) {
    const where =
      task.terminal || task.phase === null
        ? ''
        : ` ${task.phase}${task.progress === null ? '' : ` ${task.progress.toFixed(1)}%`}`;
    writeLine(`${task.id}  ${task.status}${where}`);
  }
  if (data.pending_review) {
    logError('draft needs review; confirm or reject it in the FFBeacon UI.');
  } else if (data.timed_out) {
    logError(`timed out after ${data.waited_ms} ms; tasks are still active.`);
  }
}

export function printVerify(data: VerifyData): void {
  writeLine(`task       ${data.task_id}`);
  writeLine(`output     ${data.output_path}`);
  writeLine(`size       ${formatBytes(data.file_bytes)}  source ${formatBytes(data.source_bytes)}`);
  for (const check of data.checks) {
    const mark =
      check.severity === 'pass'
        ? 'ok'
        : check.severity === 'warn'
          ? 'WARN'
          : check.severity === 'fail'
            ? 'FAIL'
            : '-';
    writeLine(
      `${mark.padEnd(5)} ${check.name.padEnd(13)} expected ${valueOrDash(check.expected)}  actual ${valueOrDash(check.actual)}`,
    );
  }
  writeLine(data.passed ? 'passed     yes' : 'passed     no');
}

export function printRaw(data: RawData): void {
  writeLine(`raw_id     ${data.raw_id}`);
  writeLine(`tool       ${data.tool}${data.from_task === null ? '' : `  from ${data.from_task}`}`);
  if (data.dry_run) {
    writeLine('dry_run    yes');
  } else {
    writeLine(
      `exit       ${valueOrDash(data.exit_code)}${data.timed_out ? ' (timed out)' : ''}  ${data.duration_ms ?? 0} ms`,
    );
    writeLine(`log        ${valueOrDash(data.log_path)}`);
  }
  writeLine(`argv       ${JSON.stringify(data.argv)}`);
  if (data.stderr_tail !== '') {
    logError(data.stderr_tail);
  }
}

export function printStatusTable(data: TaskListData): void {
  writeLine(
    [
      'ID'.padEnd(24),
      'SEQ'.padStart(5),
      'KIND'.padEnd(6),
      'STATUS'.padEnd(9),
      'PROGRESS'.padStart(8),
      'SIZE'.padStart(9),
      'GROUP',
    ].join(' '),
  );
  for (const task of data.tasks) {
    writeLine(
      [
        task.id.padEnd(24),
        String(task.seq).padStart(5),
        task.kind.padEnd(6),
        task.status.padEnd(9),
        formatProgress(task).padStart(8),
        formatBytes(task.output_bytes).padStart(9),
        task.group_id ?? '-',
      ].join(' '),
    );
  }
  writeLine(
    `next_seq ${data.next_seq}  has_more ${data.has_more ? 'yes' : 'no'}  rows ${data.tasks.length}`,
  );
}

export function printTaskDetail(detail: TaskDetail): void {
  const task: TaskSummary = detail.summary;
  writeLine(`id          ${task.id}`);
  writeLine(
    `task        ${task.kind} ${task.status} seq ${task.seq} ` +
      `terminal ${task.terminal ? 'yes' : 'no'} next ${valueOrDash(task.next_action)}`,
  );
  writeLine(`group       ${valueOrDash(task.group_id)}`);
  writeLine(`source      ${valueOrDash(detail.source_path)}`);
  writeLine(`output      ${valueOrDash(detail.output_path)}`);
  if (detail.media) {
    writeLine(`media       ${detail.media.media_id} ${detail.media.path}`);
  }
  writeLine(`created     ${task.created_at} by ${task.created_by}`);
  if (detail.build.created || detail.build.runner) {
    writeLine(
      `build       created ${detail.build.created === null ? '-' : formatTaskBuild(detail.build.created)}  ran ${detail.build.runner === null ? '-' : formatTaskBuild(detail.build.runner)}`,
    );
    if (taskBuildsDiffer(detail.build.created, detail.build.runner)) {
      logError(
        'warning: this task was compiled by a different build than the one that ran it; compare both before trusting the error.',
      );
    }
  }
  writeLine(
    `params      ${valueOrDash(detail.params_hash)} contract ${valueOrDash(detail.params_contract)}`,
  );
  if (detail.compiled) {
    writeLine(
      `compiled    ${valueOrDash(detail.compiled.encoder)} ` +
        `${valueOrDash(detail.compiled.quality_option)}=${valueOrDash(detail.compiled.quality_value)}`,
    );
  }
  if (detail.argv.length > 0) {
    writeLine('argv');
    for (const arg of detail.argv) {
      writeLine(`  ${arg}`);
    }
  }
  if (detail.metrics) {
    writeLine(
      `metrics     size ${formatBytes(detail.metrics.output_bytes)} ` +
        `ssim ${valueOrDash(detail.metrics.ssim)} psnr ${valueOrDash(detail.metrics.psnr)}`,
    );
  }
  for (const warning of detail.warnings) {
    logError(`warning: ${warning.code} ${warning.message}`);
  }
  if (detail.error) {
    logError(`error: ${detail.error.code} ${detail.error.message}`);
    if (detail.error.hint) {
      logError(`hint:  ${detail.error.hint}`);
    }
  }
}
