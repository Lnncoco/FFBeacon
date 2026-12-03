import { FS_ENTRY_LIMIT, type FsData, type FsEntry } from '@ffbeacon/contract';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { type ApiError, fetchFs, toApiError } from '../lib/api';
import { formatBytes } from '../lib/format';
import { readLastDir, rememberLastDir } from '../lib/recentSources';

/** Read-only filesystem browser used by the source picker. */
export function SourcePickerDialog({
  onClose,
  onPickFile,
  onPickDir,
}: {
  onClose: () => void;
  onPickFile: (entry: FsEntry) => void;
  onPickDir: (path: string) => void;
}) {
  const lastDirRef = useRef<string | undefined>(readLastDir());
  const [dir, setDir] = useState<string | undefined>(lastDirRef.current);
  const [data, setData] = useState<FsData | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [pathText, setPathText] = useState('');
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  const triedLastDir = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchFs(dir, 'files')
      .then((listing) => {
        if (!cancelled) {
          triedLastDir.current = true;
          rememberLastDir(listing.path);
          setData(listing);
          setPathText(listing.path);
          setError(null);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          // A remembered folder may be gone (unplugged drive, offline share):
          // fall back to the default location once instead of dead-ending.
          if (dir !== undefined && dir === lastDirRef.current && !triedLastDir.current) {
            triedLastDir.current = true;
            setDir(undefined);
          } else {
            setError(toApiError(cause));
          }
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [dir]);

  const videos = data?.entries.filter((entry) => entry.kind === 'file').length ?? 0;
  const go = (): void => {
    const next = pathText.trim();
    if (next.length > 0 && next !== data?.path) {
      setDir(next);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="flex max-h-[min(640px,85vh)] w-[min(720px,100%)] flex-col gap-0 p-0 sm:max-w-[720px]">
        <DialogHeader className="gap-0 border-b px-5 py-4 pr-12 text-left">
          <DialogTitle className="text-base font-semibold tracking-tight">
            选择文件或文件夹
          </DialogTitle>
          <DialogDescription className="mt-0.5 text-meta leading-relaxed">
            点文件只探测它；「使用此文件夹」会探测当前层的全部视频。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          {data?.parent ? (
            <Button variant="ghost" size="xs" onClick={() => setDir(data.parent ?? undefined)}>
              ← 上级
            </Button>
          ) : (
            <span className="px-1 text-2xs text-muted-foreground">根目录</span>
          )}
          <Input
            ref={pathInputRef}
            value={pathText}
            onChange={(event) => setPathText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                go();
              }
            }}
            spellCheck={false}
            aria-label="文件夹路径"
            placeholder="本地路径或 \\server\share"
            className="h-8 min-w-0 flex-1 font-mono text-meta"
          />
          {data && data.roots.length > 0 ? (
            <Button
              variant="ghost"
              size="xs"
              title="输入网络共享路径，如 \\nas\media"
              onClick={() => {
                setPathText('\\\\');
                pathInputRef.current?.focus();
              }}
            >
              网络
            </Button>
          ) : null}
          {data && data.roots.length > 0
            ? data.roots.map((root) => (
                <Button key={root.path} variant="ghost" size="xs" onClick={() => setDir(root.path)}>
                  {root.name}
                </Button>
              ))
            : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {data?.truncated ? (
            <p className="px-2.5 py-2 text-meta text-muted-foreground">
              目录项过多，仅显示前 {FS_ENTRY_LIMIT} 项
            </p>
          ) : null}
          {error ? (
            <p className="px-2.5 py-3 text-body-sm text-destructive">
              {error.message} {error.hint}
            </p>
          ) : null}
          {!error && data && data.entries.length === 0 && !loading ? (
            <p className="px-2.5 py-3 text-body-sm text-muted-foreground">
              此目录下没有子目录或视频文件。
            </p>
          ) : null}
          <ul>
            {data?.entries.map((entry) =>
              entry.kind === 'dir' ? (
                <li key={entry.path}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left text-body-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    onClick={() => setDir(entry.path)}
                  >
                    <span className="w-8 shrink-0 font-mono text-2xs text-muted-foreground">
                      DIR
                    </span>
                    <span className="truncate">{entry.name}</span>
                  </button>
                </li>
              ) : (
                <li key={entry.path}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-body-sm transition-colors hover:bg-accent"
                    onClick={() => onPickFile(entry)}
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <span className="w-8 shrink-0 font-mono text-2xs text-brand">VID</span>
                      <span className="truncate">{entry.name}</span>
                    </span>
                    <span className="shrink-0 font-mono text-meta text-muted-foreground">
                      {entry.size === null ? '' : formatBytes(entry.size)}
                    </span>
                  </button>
                </li>
              ),
            )}
          </ul>
        </div>

        <DialogFooter className="mx-0 mb-0 flex-row flex-wrap items-center justify-between gap-3 rounded-b-xl px-4 py-3">
          <span className="text-meta text-muted-foreground">
            {loading
              ? '读取中…'
              : data === null
                ? ''
                : videos > 0
                  ? `当前文件夹有 ${videos} 个视频`
                  : '当前文件夹没有视频'}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={!data || loading}
              onClick={() => data && onPickDir(data.path)}
            >
              使用此文件夹
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
