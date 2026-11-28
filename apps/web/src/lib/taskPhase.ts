import type { TaskPhase } from '@ffbeacon/contract';

/**
 * `muxing` is a heuristic: ffmpeg reports 100% before it has finished writing
 * the container. The wording says "收尾" rather than claiming a precise stage.
 */
export function phaseLabel(phase: TaskPhase | null): string | null {
  switch (phase) {
    case 'probing':
      return '探测中';
    case 'encoding':
      return '编码中';
    case 'muxing':
      return '收尾：写入索引';
    case 'finalizing':
      return '收尾：校验产物';
    case 'verifying':
      return '收尾：测量画质';
    default:
      return null;
  }
}

export function isFinishingPhase(phase: TaskPhase | null): boolean {
  return phase === 'muxing' || phase === 'finalizing' || phase === 'verifying';
}
