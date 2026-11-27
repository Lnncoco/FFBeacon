import {
  FS_ENTRY_LIMIT,
  type FsData,
  type FsEntry,
  type MediaFacts,
  type ProbeData,
} from '@ffbeacon/contract';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { type ApiError, fetchFs, mediaFileUrl, mediaThumbnailUrl, toApiError } from '../lib/api';
import { type DropPayload, type DroppedPath, parseDroppedPath } from '../lib/droppedPath';
import {
  readLastDir,
  readRecentSources,
  rememberLastDir,
  rememberSource,
} from '../lib/recentSources';
import { type MediaItem, type MediaState, mediaProgress } from '../lib/useMediaProbe';
import { BeaconMark, Card, Pill } from './ui';

interface SourcePanelProps {
  media: MediaState;
  onProbe: (path: string, refresh: boolean) => void;
}

/**
 * Source step: pick a file through the read-only `/api/fs` browser (or type a
 * path), probe it, then show the facts the compiler will use. A folder is
 * listed and every video inside it is probed as one batch.
 */
export function SourcePanel({ media, onProbe }: SourcePanelProps) {
  const [path, setPath] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [dropMessage, setDropMessage] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>(readRecentSources);
  const dragDepth = useRef(0);

  useEffect(() => {
    if (media.status === 'ready' || media.status === 'error' || media.status === 'batch') {
      setPath(media.path);
    }
  }, [media]);

  const probedPath = media.status === 'ready' || media.status === 'batch' ? media.path : null;
  useEffect(() => {
    if (probedPath !== null) {
      setRecent(rememberSource(probedPath));
    }
  }, [probedPath]);

  // Dropping a file outside the panel would otherwise navigate the page to it
  // and discard the batch state.
  useEffect(() => {
    const preventFileNavigation = (event: globalThis.DragEvent): void => {
      if (event.dataTransfer?.types.includes('Files')) {
        event.preventDefault();
      }
    };
    const resetDragState = (): void => {
      dragDepth.current = 0;
      setDragActive(false);
    };
    window.addEventListener('dragover', preventFileNavigation);
    window.addEventListener('drop', preventFileNavigation);
    window.addEventListener('drop', resetDragState);
    window.addEventListener('dragend', resetDragState);
    return () => {
      window.removeEventListener('dragover', preventFileNavigation);
      window.removeEventListener('drop', preventFileNavigation);
      window.removeEventListener('drop', resetDragState);
      window.removeEventListener('dragend', resetDragState);
    };
  }, []);

  const probing = media.status === 'probing';
  const mediaReady = media.status === 'ready';
  const trimmed = path.trim();
  // Same path, already probed: the only useful action is a cache refresh.
  const reprobing = (mediaReady || media.status === 'batch') && media.path === trimmed;
  const canProbe = trimmed.length > 0 && !probing;
  const probe = (): void => onProbe(trimmed, reprobing);

  const acceptDrop = (payload: DropPayload): void => {
    const result = parseDroppedPath(payload);
    if (result.kind !== 'path') {
      setDropMessage(dropMessageFor(result));
      return;
    }
    const next = result.path;
    const refresh = (mediaReady || media.status === 'batch') && media.path === next;
    setDragActive(false);
    setDropMessage(null);
    setPath(next);
    onProbe(next, refresh);
  };

  const subtitle = sourceSubtitle(media, probing);

  const resetDrag = (): void => {
    dragDepth.current = 0;
    setDragActive(false);
  };

  return (
    <section
      className="relative"
      aria-label="源文件拖放区域"
      onDragEnter={(event) => {
        if (pickerOpen || !dragHasPaths(event.dataTransfer)) {
          return;
        }
        event.preventDefault();
        dragDepth.current += 1;
        setDragActive(true);
      }}
      onDragOver={(event) => {
        if (pickerOpen || !dragHasPaths(event.dataTransfer)) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) {
          setDragActive(false);
        }
      }}
      onDrop={(event) => {
        if (pickerOpen || !dragHasPaths(event.dataTransfer)) {
          return;
        }
        event.preventDefault();
        resetDrag();
        acceptDrop({
          text: event.dataTransfer.getData('text/plain'),
          uriList: event.dataTransfer.getData('text/uri-list'),
          fileCount: event.dataTransfer.files.length,
        });
      }}
    >
      <Card
        index="01"
        label="SOURCE"
        title="源文件"
        subtitle={subtitle}
        id="source"
        className="flex h-full flex-col"
        bodyClassName="flex flex-1 flex-col"
      >
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 font-mono text-[11px] text-[var(--faint)]">
              ▸
            </span>
            <input
              value={path}
              onChange={(event) => {
                setPath(event.target.value);
                setDropMessage(null);
              }}
              spellCheck={false}
              aria-label="源文件或文件夹路径"
              placeholder="粘贴或拖入文件/文件夹路径，支持 \\server\share"
              className="input-field h-10 pl-7"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && canProbe) {
                  probe();
                }
              }}
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            className="h-10 shrink-0 px-3.5 text-[13px]"
            onClick={() => setPickerOpen(true)}
          >
            选择
          </Button>
          <Button
            variant={mediaReady || media.status === 'batch' ? 'outline' : 'default'}
            size="sm"
            className="h-10 shrink-0 px-4 text-[13px]"
            disabled={!canProbe}
            onClick={probe}
          >
            {probing ? '探测中…' : reprobing ? '重新探测' : '探测'}
          </Button>
        </div>

        {dropMessage ? (
          <div
            role="status"
            className="mt-2 flex items-start justify-between gap-3 rounded-lg border border-[color:var(--line-strong)] bg-[color:var(--subtle)] px-3 py-2"
          >
            <p className="text-[12px] leading-relaxed text-[var(--muted-2)]">{dropMessage}</p>
            <button
              type="button"
              aria-label="关闭提示"
              className="shrink-0 text-[14px] leading-none text-[var(--faint)] hover:text-[var(--fg)]"
              onClick={() => setDropMessage(null)}
            >
              ×
            </button>
          </div>
        ) : null}

        {recent.length > 0 && (media.status === 'empty' || media.status === 'error') ? (
          <div className="mt-2 flex min-w-0 items-center gap-2">
            <span className="micro shrink-0">RECENT</span>
            <div className="flex min-w-0 gap-1.5 overflow-x-auto pb-0.5">
              {recent.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  title={entry}
                  className="max-w-[260px] shrink-0 truncate rounded-md border border-[color:var(--line)] bg-[color:var(--subtle)] px-2 py-1 font-mono text-[11px] text-[var(--muted-2)] transition-colors hover:border-[color:var(--signal-line)] hover:text-[var(--signal-text)]"
                  onClick={() => {
                    setPath(entry);
                    setDropMessage(null);
                    onProbe(entry, false);
                  }}
                >
                  {entry}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {pickerOpen ? (
          <SourcePickerDialog
            onClose={() => setPickerOpen(false)}
            onPickFile={(entry) => {
              setPickerOpen(false);
              setPath(entry.path);
              onProbe(entry.path, false);
            }}
            onPickDir={(dir) => {
              setPickerOpen(false);
              setPath(dir);
              onProbe(dir, false);
            }}
          />
        ) : null}

        {media.status === 'error' ? (
          <div className="mt-3 flex items-start gap-3 rounded-xl border border-[color:rgba(207,34,46,0.25)] bg-[rgba(207,34,46,0.06)] px-4 py-3">
            <span className="dot dot--danger mt-1.5" />
            <div className="min-w-0">
              <p className="break-all text-[13px] font-medium text-[var(--danger)]">
                {media.error.message}
              </p>
              <p className="mt-0.5 break-all text-[12px] leading-relaxed text-[var(--muted-2)]">
                {media.error.hint}
              </p>
            </div>
          </div>
        ) : null}

        <div className="mt-3.5 flex flex-1 flex-col">
          {media.status === 'ready' ? (
            <MediaFactsView media={media.data} />
          ) : media.status === 'batch' ? (
            <BatchMediaView media={media} />
          ) : media.status === 'error' ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-[color:var(--line-strong)] bg-[color:var(--subtle)] px-6 py-10 text-center">
              <span className="dot dot--danger" />
              <p className="text-[14px] font-medium text-[var(--muted-2)]">没有信号</p>
              <p className="max-w-[360px] text-[12.5px] leading-relaxed text-[var(--faint)]">
                修正路径后重新探测；文件需存在且可读，文件夹下需要有视频文件。网络共享需先能通过系统凭据访问。
              </p>
            </div>
          ) : probing ? (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-[color:var(--line)] bg-[color:var(--subtle)] py-10">
              <BeaconMark compact label="正在读取媒体信息" hint={media.path} />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="flex w-full flex-1 flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-[color:var(--line-strong)] bg-[color:var(--subtle)] px-6 py-10 text-center transition-colors hover:border-[color:var(--signal-line)] hover:bg-[color:var(--signal-soft)]"
            >
              <BeaconMark
                label="还没有源文件"
                hint="点击这里浏览本地或网络位置，也可以把文件/文件夹的路径文本拖到面板任意处。选文件夹会探测其中所有视频，参数一次应用到全部文件。"
              />
            </button>
          )}
        </div>
      </Card>

      {dragActive ? (
        <div className="pointer-events-none absolute inset-0 z-30 grid place-items-center rounded-[10px] border-2 border-dashed border-[color:var(--signal)] bg-[rgba(221,244,255,0.86)]">
          <div className="px-6 text-center">
            <p className="text-[14px] font-semibold text-[var(--signal-text)]">松开以读取路径</p>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted-2)]">
              支持本地、映射盘和 UNC 共享（\\server\share）
            </p>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function dragHasPaths(dataTransfer: DataTransfer): boolean {
  return (
    dataTransfer.types.includes('Files') ||
    dataTransfer.types.includes('text/plain') ||
    dataTransfer.types.includes('text/uri-list')
  );
}

function dropMessageFor(result: Exclude<DroppedPath, { kind: 'path' }>): string {
  switch (result.kind) {
    case 'files-only':
      return '浏览器不会把拖入文件的绝对路径交给页面。请从资源管理器地址栏复制或拖入路径文本，或点「选择」浏览文件。';
    case 'multiple':
      return '一次只能识别一个路径。请拖入单个文件/文件夹的路径；多个文件请拖入它们所在的文件夹。';
    case 'none':
      return '没有从拖入内容里识别到路径。请拖入路径文本，或点「选择」浏览。';
  }
}

function sourceSubtitle(media: MediaState, probing: boolean): string {
  if (probing) {
    return '探测中';
  }
  if (media.status === 'ready') {
    return media.data.cached ? '已探测 · 缓存命中' : '已探测';
  }
  if (media.status === 'batch') {
    const progress = mediaProgress(media);
    if (progress.pending > 0) {
      return `探测中 ${progress.ready + progress.failed}/${progress.total}`;
    }
    return progress.failed > 0
      ? `${progress.total} 个视频 · ${progress.failed} 个失败`
      : `${progress.total} 个视频`;
  }
  if (media.status === 'error') {
    return '探测失败';
  }
  return '等待选择';
}

function MediaFactsView({ media }: { media: ProbeData }) {
  const facts = media.facts;
  const resolution =
    facts.display_width === null || facts.display_height === null
      ? '—'
      : `${facts.display_width}×${facts.display_height}`;
  const audio =
    facts.audio.length === 0
      ? '无'
      : facts.audio.map((track) => `${track.codec ?? '?'} ${track.channels ?? '?'}ch`).join(' · ');

  return (
    <div className="space-y-3">
      <div className="stage">
        {/* biome-ignore lint/a11y/useMediaCaption: local source preview has no caption track */}
        <video
          key={media.media_id}
          className="absolute inset-0 h-full w-full object-contain"
          controls
          preload="metadata"
          poster={mediaThumbnailUrl(media.media_id)}
          src={mediaFileUrl(media.media_id)}
        />
      </div>

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[color:var(--line)] bg-[color:var(--line)] sm:grid-cols-4">
        <FactCell label="分辨率" value={resolution} />
        <FactCell label="时长" value={formatDuration(facts.duration_ms)} />
        <FactCell label="帧率" value={formatFps(facts)} />
        <FactCell
          label="码率"
          value={facts.bitrate === null ? '—' : `${Math.round(facts.bitrate / 1000)} kbps`}
        />
        <FactCell label="编码" value={facts.video_codec ?? '—'} />
        <FactCell label="像素格式" value={facts.pix_fmt ?? '—'} />
        <FactCell label="大小" value={facts.size === null ? '—' : formatBytes(facts.size)} />
        <FactCell label="音频" value={audio} title={audio} />
      </dl>

      {facts.hdr || facts.vfr || facts.rotation !== null || facts.audio.length === 0 ? (
        <div className="flex flex-wrap gap-2">
          {facts.hdr ? <Pill tone="warn">HDR 源 · V1 不转色调</Pill> : null}
          {facts.vfr ? <Pill tone="warn">VFR · 默认转 CFR</Pill> : null}
          {facts.rotation !== null ? <Pill tone="idle">旋转 {facts.rotation}°</Pill> : null}
          {facts.audio.length === 0 ? <Pill tone="idle">无音轨</Pill> : null}
        </div>
      ) : null}
    </div>
  );
}

function BatchMediaView({ media }: { media: Extract<MediaState, { status: 'batch' }> }) {
  if (media.items.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-[color:var(--line-strong)] bg-[color:var(--subtle)] px-6 py-10 text-center">
        <span className="dot dot--idle" />
        <p className="text-[14px] font-medium text-[var(--muted-2)]">这个文件夹里没有视频</p>
        <p className="max-w-[380px] text-[12.5px] leading-relaxed text-[var(--faint)]">
          只识别当前层的常见视频格式（mp4、mkv、mov、avi、webm 等），不会遍历子文件夹。
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {media.truncated ? (
        <p className="text-[12px] text-[var(--faint)]">目录项过多，只探测已列出的文件</p>
      ) : null}
      <ul className="min-h-0 flex-1 divide-y divide-[color:var(--line)] overflow-y-auto rounded-xl border border-[color:var(--line)] bg-[color:var(--surface)]">
        {media.items.map((item) => (
          <MediaRow key={item.path} item={item} />
        ))}
      </ul>
    </div>
  );
}

function MediaRow({ item }: { item: MediaItem }) {
  const probe = item.probe;
  const meta =
    probe.status === 'ready'
      ? [
          formatDuration(probe.data.facts.duration_ms),
          probe.data.facts.display_width === null || probe.data.facts.display_height === null
            ? null
            : `${probe.data.facts.display_width}×${probe.data.facts.display_height}`,
          probe.data.facts.video_codec,
        ]
          .filter((part): part is string => part !== null && part !== '—')
          .join(' · ')
      : probe.status === 'error'
        ? probe.error.message
        : '探测中…';

  return (
    <li className="flex items-start gap-3 px-3.5 py-2.5">
      <span
        className={
          probe.status === 'ready'
            ? 'dot dot--ok mt-[7px]'
            : probe.status === 'error'
              ? 'dot dot--danger mt-[7px]'
              : 'mt-[7px] h-[7px] w-[7px] shrink-0 animate-pulse rounded-full bg-[var(--faint)]'
        }
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] text-[var(--fg)]" title={item.name}>
          {item.name}
        </p>
        <p
          className={`mt-0.5 truncate font-mono text-[11.5px] ${
            probe.status === 'error' ? 'text-[var(--danger)]' : 'text-[var(--faint)]'
          }`}
          title={meta}
        >
          {meta}
        </p>
      </div>
      <span className="shrink-0 font-mono text-[11.5px] text-[var(--faint)]">
        {item.size === null ? '' : formatBytes(item.size)}
      </span>
    </li>
  );
}

function FactCell({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="min-w-0 bg-[var(--surface)] px-4 py-3">
      <dt className="text-[12px] text-[var(--faint)]">{label}</dt>
      <dd
        className="mt-1 truncate font-mono text-[13.5px] font-medium text-[var(--fg)]"
        title={title ?? value}
      >
        {value}
      </dd>
    </div>
  );
}

/**
 * Read-only picker: a file selects that one file, a folder selects every video
 * found in it so the batch can be probed and encoded with one parameter set.
 */
function SourcePickerDialog({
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
  const panelRef = useRef<HTMLDivElement | null>(null);
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  const triedLastDir = useRef(false);

  useEffect(() => {
    const previous = document.activeElement;
    panelRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && document.contains(previous)) {
        previous.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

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
    <div className="fixed inset-0 z-50 grid place-items-center p-4">
      <button
        type="button"
        aria-label="关闭选择器"
        className="fade-in absolute inset-0 cursor-default bg-[rgba(31,35,40,0.4)] backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="选择源文件或文件夹"
        tabIndex={-1}
        className="fade-in relative flex max-h-[min(640px,85vh)] w-[min(720px,100%)] flex-col overflow-hidden rounded-xl border border-[color:var(--line-strong)] bg-[var(--surface)] shadow-[0_24px_60px_-20px_rgba(31,35,40,0.4)] outline-none"
      >
        <header className="flex items-start justify-between gap-3 border-b border-[color:var(--line)] px-5 py-4">
          <div className="min-w-0">
            <p className="micro">SOURCE PICKER</p>
            <h2 className="mt-1 text-[16px] font-semibold tracking-tight">选择文件或文件夹</h2>
            <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--faint)]">
              点文件只探测它；点下方「使用此文件夹」会批量探测当前层的全部视频。支持本地磁盘、映射盘和
              UNC 共享（\\server\share），网络访问使用系统凭据。
            </p>
          </div>
          <Button variant="ghost" size="icon-sm" aria-label="关闭选择器" onClick={onClose}>
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path
                d="M3 3l8 8M11 3l-8 8"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </Button>
        </header>

        <div className="flex items-center gap-2 border-b border-[color:var(--line)] px-3 py-2">
          {data?.parent ? (
            <Button variant="ghost" size="xs" onClick={() => setDir(data.parent ?? undefined)}>
              ← 上级
            </Button>
          ) : (
            <span className="micro px-1">ROOTS</span>
          )}
          <input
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
            className="input-field h-8 min-w-0 flex-1 font-mono text-[12px]"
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
            <p className="px-2.5 py-2 text-[12px] text-[var(--faint)]">
              目录项过多，仅显示前 {FS_ENTRY_LIMIT} 项
            </p>
          ) : null}
          {error ? (
            <p className="px-2.5 py-3 text-[12.5px] text-[var(--danger)]">
              {error.message} {error.hint}
            </p>
          ) : null}
          {!error && data && data.entries.length === 0 && !loading ? (
            <p className="px-2.5 py-3 text-[12.5px] text-[var(--faint)]">
              此目录下没有子目录或视频文件。
            </p>
          ) : null}
          <ul>
            {data?.entries.map((entry) =>
              entry.kind === 'dir' ? (
                <li key={entry.path}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left text-[13px] text-[var(--muted-2)] transition-colors hover:bg-[rgba(31,35,40,0.05)] hover:text-[var(--fg)]"
                    onClick={() => setDir(entry.path)}
                  >
                    <span className="w-8 shrink-0 font-mono text-[10.5px] tracking-[0.08em] text-[var(--faint)]">
                      DIR
                    </span>
                    <span className="truncate">{entry.name}</span>
                  </button>
                </li>
              ) : (
                <li key={entry.path}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-[13px] text-[var(--fg)] transition-colors hover:bg-[rgba(31,35,40,0.05)]"
                    onClick={() => onPickFile(entry)}
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <span className="w-8 shrink-0 font-mono text-[10.5px] tracking-[0.08em] text-[var(--signal-text)]">
                        VID
                      </span>
                      <span className="truncate">{entry.name}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[11.5px] text-[var(--faint)]">
                      {entry.size === null ? '' : formatBytes(entry.size)}
                    </span>
                  </button>
                </li>
              ),
            )}
          </ul>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[color:var(--line)] bg-[color:var(--subtle)] px-4 py-3">
          <span className="text-[12px] text-[var(--faint)]">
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
        </footer>
      </div>
    </div>
  );
}

export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) {
    return '—';
  }
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) {
    return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  }
  if (bytes >= 1024 ** 2) {
    return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

function formatFps(facts: MediaFacts): string {
  if (facts.fps === null) {
    return '—';
  }
  const rounded = Math.round(facts.fps * 100) / 100;
  return `${rounded} fps`;
}
