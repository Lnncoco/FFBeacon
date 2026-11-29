import type { FsData, ProbeData } from '@ffbeacon/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ApiError, fetchFs, probeSource, toApiError } from './api';

export interface MediaItem {
  path: string;
  name: string;
  size: number | null;
  /** Batch only: whether this file joins the current job. */
  selected: boolean;
  probe:
    | { status: 'probing' }
    | { status: 'ready'; data: ProbeData }
    | { status: 'error'; error: ApiError };
}

export type MediaState =
  | { status: 'empty' }
  | { status: 'probing'; path: string }
  | { status: 'ready'; path: string; data: ProbeData }
  | { status: 'error'; path: string; error: ApiError }
  | { status: 'batch'; path: string; items: MediaItem[]; truncated: boolean };

export interface MediaProgress {
  total: number;
  ready: number;
  failed: number;
  pending: number;
}

export function mediaProgress(media: MediaState): MediaProgress {
  if (media.status !== 'batch') {
    return { total: 0, ready: 0, failed: 0, pending: 0 };
  }
  let ready = 0;
  let failed = 0;
  for (const item of media.items) {
    if (item.probe.status === 'ready') {
      ready += 1;
    } else if (item.probe.status === 'error') {
      failed += 1;
    }
  }
  return {
    total: media.items.length,
    ready,
    failed,
    pending: media.items.length - ready - failed,
  };
}

export function isProbing(media: MediaState): boolean {
  if (media.status === 'probing') {
    return true;
  }
  return media.status === 'batch' && mediaProgress(media).pending > 0;
}

// ffprobe is cheap; the fingerprint reads four 1 MiB samples. Four in flight
// keeps a folder of clips moving without flooding a network share.
const PROBE_CONCURRENCY = 6;

/**
 * One path can be a file or a folder. `/api/fs` only lists directories and
 * answers `fs_not_directory` for a file, so that code is the branch between the
 * single-file probe and a folder batch; any other fs error is a bad path.
 */
export function useMediaProbe(): {
  media: MediaState;
  probe: (path: string, refresh: boolean) => void;
  setSelected: (path: string, selected: boolean) => void;
  setAllSelected: (selected: boolean) => void;
} {
  const [media, setMedia] = useState<MediaState>({ status: 'empty' });
  const generation = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const probe = useCallback((path: string, refresh: boolean): void => {
    const current = ++generation.current;
    const live = (): boolean => mounted.current && generation.current === current;
    const commit = (next: MediaState): void => {
      if (live()) {
        setMedia(next);
      }
    };
    const patchItem = (itemPath: string, probeState: MediaItem['probe']): void => {
      if (!live()) {
        return;
      }
      setMedia((previous) =>
        previous.status === 'batch'
          ? {
              ...previous,
              items: previous.items.map((item) =>
                item.path === itemPath ? { ...item, probe: probeState } : item,
              ),
            }
          : previous,
      );
    };

    setMedia({ status: 'probing', path });
    void (async () => {
      let listing: FsData;
      try {
        listing = await fetchFs(path, 'files');
      } catch (cause) {
        const error = toApiError(cause);
        if (error.code !== 'fs_not_directory') {
          commit({ status: 'error', path, error });
          return;
        }
        try {
          commit({ status: 'ready', path, data: await probeSource(path, refresh) });
        } catch (probeCause) {
          commit({ status: 'error', path, error: toApiError(probeCause) });
        }
        return;
      }

      // Only this folder's own files; subfolders stay out of the batch.
      const items = listing.entries
        .filter((entry) => entry.kind === 'file')
        .map(
          (entry): MediaItem => ({
            path: entry.path,
            name: entry.name,
            size: entry.size,
            selected: true,
            probe: { status: 'probing' },
          }),
        );
      commit({ status: 'batch', path: listing.path, items, truncated: listing.truncated });
      await runPool(items, PROBE_CONCURRENCY, async (item) => {
        try {
          const data = await probeSource(item.path, refresh);
          patchItem(item.path, { status: 'ready', data });
        } catch (cause) {
          patchItem(item.path, { status: 'error', error: toApiError(cause) });
        }
      });
    })();
  }, []);

  const setSelected = useCallback((path: string, selected: boolean): void => {
    setMedia((previous) =>
      previous.status === 'batch'
        ? {
            ...previous,
            items: previous.items.map((item) =>
              item.path === path ? { ...item, selected } : item,
            ),
          }
        : previous,
    );
  }, []);

  const setAllSelected = useCallback((selected: boolean): void => {
    setMedia((previous) =>
      previous.status === 'batch'
        ? {
            ...previous,
            items: previous.items.map((item) => ({ ...item, selected })),
          }
        : previous,
    );
  }, []);

  return { media, probe, setSelected, setAllSelected };
}

async function runPool<T>(
  list: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const index = next;
      next += 1;
      await task(list[index] as T);
    }
  });
  await Promise.all(workers);
}
