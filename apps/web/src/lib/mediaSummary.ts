import type { MediaFacts } from '@ffbeacon/contract';
import type { MediaItem } from './useMediaProbe';

/** Partial-aware totals for one batch of probed items (single source). */
export interface MediaSummary {
  files: number;
  ready: number;
  failed: number;
  durationMs: number | null;
  /** Some items still lack duration; totals are lower bounds. */
  durationPartial: boolean;
  bytes: number | null;
  bytesPartial: boolean;
  /** Facts of the ready items, for feature flags and HDR hints. */
  facts: MediaFacts[];
}

export function summarizeItems(items: readonly MediaItem[]): MediaSummary {
  let ready = 0;
  let failed = 0;
  let durationMs = 0;
  let durationCount = 0;
  let bytes = 0;
  let bytesCount = 0;
  const facts: MediaFacts[] = [];

  for (const item of items) {
    if (item.probe.status === 'ready') {
      ready += 1;
      facts.push(item.probe.data.facts);
      if (item.probe.data.facts.duration_ms !== null) {
        durationMs += item.probe.data.facts.duration_ms;
        durationCount += 1;
      }
    } else if (item.probe.status === 'error') {
      failed += 1;
    }
    if (item.size !== null) {
      bytes += item.size;
      bytesCount += 1;
    }
  }

  return {
    files: items.length,
    ready,
    failed,
    durationMs: durationCount > 0 ? durationMs : null,
    durationPartial: durationCount < items.length,
    bytes: bytesCount > 0 ? bytes : null,
    bytesPartial: bytesCount < items.length,
    facts,
  };
}
