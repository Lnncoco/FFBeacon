import {
  type ExpandedParams,
  expandedParamsSchema,
  paramsLabel,
  type TaskDetail,
  type TaskKind,
  type TaskStatus,
  type TaskSummary,
} from '@ffbeacon/contract';

/** At most this many trials are fetched and shown side by side. */
export const COMPARE_COLUMN_LIMIT = 8;

export interface CompareEntry {
  id: string;
  created_at: string;
  status: TaskStatus;
  kind: TaskKind;
  summarySsim: number | null;
  summaryOutputBytes: number | null;
  /** Live list values, used before (or instead of) the detail response. */
  summaryFinishedAt?: string | null;
  summaryProgress?: number | null;
  summaryErrorCode?: TaskSummary['error_code'];
  detail: TaskDetail | null;
}

export interface CompareColumn {
  id: string;
  label: string;
  /** Server-derived phrase shared with the queue and detail pages. */
  paramsLabel: string | null;
  status: TaskStatus;
  kind: TaskKind;
  /** A done trial can become a render draft; nothing else can. */
  canDerive: boolean;
  codec: string | null;
  quality: number | null;
  videoBitrateKbps: number | null;
  speed: string | null;
  resolution: string | null;
  fps: number | null;
  audio: string | null;
  container: string | null;
  outputBytes: number | null;
  bitrateKbps: number | null;
  ssim: number | null;
  psnr: number | null;
  finishedAt: string | null;
  progress: number | null;
  warnings: string[];
  errorCode: string | null;
  errorHint: string | null;
}

/** Oldest first so the column order matches the order the trials were created. */
export function orderCompareEntries<T extends { id: string; created_at: string }>(
  entries: T[],
): T[] {
  return [...entries].sort(
    (left, right) =>
      left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id),
  );
}

/**
 * Turns summaries plus optional details into one column per trial. Missing
 * detail or params stay null: the comparison never invents a value or a zero.
 */
export function buildCompareColumns(entries: CompareEntry[]): CompareColumn[] {
  return orderCompareEntries(entries)
    .slice(0, COMPARE_COLUMN_LIMIT)
    .map((entry, index) => {
      const params = parseParams(entry.detail);
      const metrics = entry.detail?.metrics ?? null;
      return {
        id: entry.id,
        label: `T${index + 1}`,
        paramsLabel: paramsLabel(entry.detail?.params),
        status: entry.status,
        kind: entry.kind,
        canDerive: entry.status === 'done' && entry.kind === 'trial',
        codec: params?.video.codec ?? null,
        quality: params?.video.quality ?? null,
        videoBitrateKbps:
          params?.video.bitrate === null || params?.video.bitrate === undefined
            ? null
            : Math.round(params.video.bitrate / 1000),
        speed: params?.video.speed ?? null,
        resolution: params?.video.resolution ?? null,
        fps: params?.video.fps ?? null,
        audio: params === null ? null : audioLabel(params),
        container: params?.container ?? null,
        outputBytes: metrics?.output_bytes ?? entry.summaryOutputBytes,
        bitrateKbps: metrics?.bitrate_kbps ?? null,
        ssim: metrics?.ssim ?? entry.summarySsim,
        psnr: metrics?.psnr ?? null,
        finishedAt: entry.summaryFinishedAt ?? entry.detail?.summary.finished_at ?? null,
        progress: entry.summaryProgress ?? entry.detail?.summary.progress ?? null,
        warnings: entry.detail?.warnings.map((warning) => warning.message) ?? [],
        errorCode: entry.summaryErrorCode ?? entry.detail?.summary.error_code ?? null,
        errorHint: entry.detail?.error?.hint ?? null,
      };
    });
}

function parseParams(detail: TaskDetail | null): ExpandedParams | null {
  if (detail?.params === null || detail?.params === undefined) {
    return null;
  }
  const parsed = expandedParamsSchema.safeParse(detail.params);
  return parsed.success ? parsed.data : null;
}

function audioLabel(params: ExpandedParams): string {
  const audio = params.audio;
  if (audio.mode === 'copy') {
    return 'copy';
  }
  if (audio.mode === 'none' || audio.codec === null) {
    return '无';
  }
  return audio.bitrate === null
    ? audio.codec
    : `${audio.codec} ${Math.round(audio.bitrate / 1000)}k`;
}
