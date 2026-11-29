import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MediaState } from './useMediaProbe';

/**
 * Which probed files belong to the current job. Selection is view state, not
 * a media fact: it lives here instead of inside the probe results, and it
 * resets whenever the chosen folder/file changes. Newly probed files are
 * selected by default (an *excluded* set keeps that rule simple).
 */
export interface SourceSelection {
  /** Ready paths that join the job (single-file media: that file). */
  selected: ReadonlySet<string>;
  readyPaths: readonly string[];
  selectedReady: number;
  allSelected: boolean;
  setSelected: (path: string, selected: boolean) => void;
  setAllSelected: (selected: boolean) => void;
}

export function useSourceSelection(media: MediaState): SourceSelection {
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());

  // A new pick (or a refresh of the same path) starts from "all selected".
  useEffect(() => {
    if (media.status !== 'batch') {
      setExcluded(new Set());
    }
  }, [media.status]);

  const readyPaths = useMemo(
    () =>
      media.status === 'batch'
        ? media.items.filter((item) => item.probe.status === 'ready').map((item) => item.path)
        : media.status === 'ready'
          ? [media.path]
          : [],
    [media],
  );

  const selected = useMemo(
    () => new Set(readyPaths.filter((path) => !excluded.has(path))),
    [readyPaths, excluded],
  );

  const setSelected = useCallback((path: string, select: boolean): void => {
    setExcluded((current) => {
      const next = new Set(current);
      if (select) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  const setAllSelected = useCallback(
    (select: boolean): void => {
      if (select) {
        setExcluded(new Set());
        return;
      }
      setExcluded(
        new Set(media.status === 'batch' ? media.items.map((item) => item.path) : readyPaths),
      );
    },
    [media, readyPaths],
  );

  return {
    selected,
    readyPaths,
    selectedReady: selected.size,
    allSelected: readyPaths.length > 0 && selected.size === readyPaths.length,
    setSelected,
    setAllSelected,
  };
}
