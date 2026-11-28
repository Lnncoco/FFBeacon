export interface PageReplaceInput {
  /** Fetched with the current (widest) window. */
  currentWindow: boolean;
  pageMaxSeq: number;
  lastSeq: number;
  pageCount: number;
  knownCount: number;
}

/**
 * A REST page may replace the list only when it was fetched with the current
 * window, reaches the newest seq already seen, and is not narrower than the
 * rows already held. The last check matters after a snapshot: the stream can
 * hand the client up to 5000 rows while the REST window still starts at 200,
 * so a later `loadMore` answer must merge, never shrink the list.
 */
export function shouldReplacePage(input: PageReplaceInput): boolean {
  return (
    input.currentWindow && input.pageMaxSeq >= input.lastSeq && input.pageCount >= input.knownCount
  );
}

export interface MergeResult {
  changed: boolean;
  maxSeq: number;
}

/**
 * Merges a REST page into the held rows. A page fetched before a stream event
 * can be older than a held row; the newer row wins, otherwise a poll would
 * never refresh a status that the stream already advanced.
 */
export function mergePageRows<T extends { id: string; seq: number }>(
  rows: Map<string, T>,
  page: T[],
): MergeResult {
  let changed = false;
  let maxSeq = 0;
  for (const row of page) {
    const existing = rows.get(row.id);
    if (existing === undefined || row.seq > existing.seq) {
      rows.set(row.id, row);
      changed = true;
    }
    maxSeq = Math.max(maxSeq, row.seq);
  }
  return { changed, maxSeq };
}
