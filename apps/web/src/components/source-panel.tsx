import {
  FS_ENTRY_LIMIT,
  type FsData,
  type FsEntry,
  type MediaFacts,
  type ProbeData,
} from '@ffbeacon/contract';
import { FolderOpen, Loader2Icon, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { type ApiError, fetchFs, mediaFileUrl, mediaThumbnailUrl, toApiError } from '../lib/api';
import { type DropPayload, type DroppedPath, parseDroppedPath } from '../lib/droppedPath';
import {
  readLastDir,
  readRecentSources,
  rememberLastDir,
  rememberSource,
} from '../lib/recentSources';
import { type MediaItem, type MediaState, mediaProgress } from '../lib/useMediaProbe';
import { BeaconMark, Dot, Panel, Pill } from './layout';

interface SourcePanelProps {
  media: MediaState;
  onProbe: (path: string, refresh: boolean) => void;
  /** Batch only: per-file include/exclude for the current job. */
  onSelect: (path: string, selected: boolean) => void;
  onSelectAll: (selected: boolean) => void;
  /** Opens settings where the FFmpeg capability check lives. */
  onOpenSettings?: () => void;
}

/**
 * Source step: pick a file through the read-only `/api/fs` browser (or type a
 * path), probe it, then show the facts the compiler will use. A folder is
 * listed and every video inside it is probed as one batch.
 */
export function SourcePanel({
  media,
  onProbe,
  onSelect,
  onSelectAll,
  onOpenSettings,
}: SourcePanelProps) {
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
      <Panel
        id="source"
        title="① 选择源文件"
        description="视频文件、文件夹或 UNC 共享路径"
        actions={<SourceStatus media={media} />}
        bodyClassName="flex flex-col gap-3"
      >
        <div className="flex gap-2">
          <Input
            value={path}
            onChange={(event) => {
              setPath(event.target.value);
              setDropMessage(null);
            }}
            spellCheck={false}
            aria-label="源文件或文件夹路径"
            placeholder="粘贴路径，或从资源管理器拖入"
            className="h-9 min-w-0 flex-1 font-mono text-meta"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && canProbe) {
                probe();
              }
            }}
          />
          <Button
            variant="outline"
            size="sm"
            className="h-9 shrink-0 gap-1.5 px-3"
            onClick={() => setPickerOpen(true)}
          >
            <FolderOpen />
            浏览
          </Button>
          <Button
            variant={reprobing ? 'outline' : 'default'}
            size="sm"
            className="h-9 shrink-0 gap-1.5 px-3"
            disabled={!canProbe}
            onClick={probe}
          >
            {probing ? <Loader2Icon className="animate-spin" /> : <RefreshCw />}
            {probing ? '探测中…' : reprobing ? '重新探测' : '探测'}
          </Button>
        </div>

        {dropMessage ? (
          <div
            role="status"
            className="flex items-start justify-between gap-3 rounded-lg border bg-muted/50 px-3 py-2"
          >
            <p className="text-meta leading-relaxed text-muted-foreground">{dropMessage}</p>
            <button
              type="button"
              aria-label="关闭提示"
              className="shrink-0 text-body leading-none text-muted-foreground hover:text-foreground"
              onClick={() => setDropMessage(null)}
            >
              ×
            </button>
          </div>
        ) : null}

        {recent.length > 0 && (media.status === 'empty' || media.status === 'error') ? (
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 text-2xs text-muted-foreground">最近</span>
            <div className="flex min-w-0 gap-1.5 overflow-x-auto pb-0.5">
              {recent.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  title={entry}
                  className="max-w-[240px] shrink-0 truncate rounded-md border bg-muted/40 px-2 py-1 font-mono text-2xs text-muted-foreground transition-colors hover:border-brand/40 hover:text-brand"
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
          <Alert variant="destructive">
            <AlertTitle className="break-all">{media.error.message}</AlertTitle>
            <AlertDescription className="break-all">{media.error.hint}</AlertDescription>
            {onOpenSettings ? (
              <AlertAction>
                <Button
                  variant="outline"
                  size="xs"
                  title="在设置中检测本机 FFmpeg 能力"
                  onClick={onOpenSettings}
                >
                  检测 FFmpeg
                </Button>
              </AlertAction>
            ) : null}
          </Alert>
        ) : null}

        <div>
          {media.status === 'ready' ? (
            <MediaFactsView media={media.data} />
          ) : media.status === 'batch' ? (
            <BatchMediaView media={media} onSelect={onSelect} onSelectAll={onSelectAll} />
          ) : media.status === 'error' ? (
            <EmptyNote
              tone="danger"
              title="没有信号"
              hint="修正路径后重新探测。文件需存在且可读；文件夹下需要有视频；网络共享需先能通过系统凭据访问。"
            />
          ) : probing ? (
            <div className="grid min-h-[168px] place-items-center rounded-lg border border-dashed bg-muted/30 py-8">
              <BeaconMark compact label="正在读取媒体信息" hint={media.path} />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="flex min-h-[168px] w-full flex-col items-center justify-center gap-3 rounded-lg border border-dashed bg-muted/30 px-6 py-8 text-center transition-colors hover:border-brand/40 hover:bg-brand/5"
            >
              <BeaconMark compact label="还没有源文件" />
              <span className="max-w-[360px] text-body-sm leading-relaxed text-muted-foreground">
                拖入路径文本，或从「浏览」选择。选文件夹会探测当前层的全部视频。
              </span>
            </button>
          )}
        </div>
      </Panel>

      {dragActive ? (
        <div className="pointer-events-none absolute inset-0 z-30 grid place-items-center rounded-xl border-2 border-dashed border-brand bg-background/85">
          <p className="text-body font-semibold text-brand">松开以读取路径</p>
        </div>
      ) : null}
    </section>
  );
}

function SourceStatus({ media }: { media: MediaState }) {
  if (media.status === 'probing') {
    return <Pill tone="live">探测中</Pill>;
  }
  if (media.status === 'ready') {
    return <Pill tone="ok">{media.data.cached ? '缓存命中' : '已探测'}</Pill>;
  }
  if (media.status === 'batch') {
    const progress = mediaProgress(media);
    if (progress.pending > 0) {
      return (
        <Pill tone="live">
          探测 {progress.ready + progress.failed}/{progress.total}
        </Pill>
      );
    }
    return progress.failed > 0 ? (
      <Pill tone="warn">{progress.failed} 个失败</Pill>
    ) : (
      <Pill tone="ok">{progress.total} 个视频</Pill>
    );
  }
  if (media.status === 'error') {
    return <Pill tone="danger">探测失败</Pill>;
  }
  return <Pill tone="idle">等待选择</Pill>;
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
      return '浏览器不会把拖入文件的绝对路径交给页面。请从资源管理器地址栏复制或拖入路径文本，或点「浏览」选择文件。';
    case 'multiple':
      return '一次只能识别一个路径。请拖入单个文件/文件夹的路径；多个文件请拖入它们所在的文件夹。';
    case 'none':
      return '没有从拖入内容里识别到路径。请拖入路径文本，或点「浏览」选择。';
  }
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
    <div className="grid gap-4 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)] lg:items-start">
      <div className="stage max-w-[420px] lg:max-w-none">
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

      <div className="flex min-w-0 flex-col gap-3">
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-4">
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
    </div>
  );
}

function BatchMediaView({
  media,
  onSelect,
  onSelectAll,
}: {
  media: Extract<MediaState, { status: 'batch' }>;
  onSelect: (path: string, selected: boolean) => void;
  onSelectAll: (selected: boolean) => void;
}) {
  if (media.items.length === 0) {
    return (
      <EmptyNote
        title="这个文件夹里没有视频"
        hint="只识别当前层的常见视频格式（mp4、mkv、mov、avi、webm 等），不会遍历子文件夹。"
      />
    );
  }

  const progress = mediaProgress(media);
  const selectable = media.items.filter((item) => item.probe.status === 'ready');
  const selectedCount = selectable.filter((item) => item.selected).length;
  const allSelected = selectable.length > 0 && selectedCount === selectable.length;
  let totalBytes = 0;
  let bytesCount = 0;
  let totalDuration = 0;
  let durationCount = 0;
  for (const item of media.items) {
    if (item.size !== null) {
      totalBytes += item.size;
      bytesCount += 1;
    }
    if (item.probe.status === 'ready' && item.probe.data.facts.duration_ms !== null) {
      totalDuration += item.probe.data.facts.duration_ms;
      durationCount += 1;
    }
  }
  const durationPartial = durationCount < media.items.length;
  const bytesPartial = bytesCount < media.items.length;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-meta text-muted-foreground">
          {progress.total} 个视频
          <span className="mx-1.5 text-border">/</span>
          已选 <b className="font-mono text-foreground">{selectedCount}</b>
          <span className="mx-1.5 text-border">/</span>
          时长{' '}
          {durationCount === 0
            ? '—'
            : `${durationPartial ? '≥ ' : ''}${formatDuration(totalDuration)}`}
          <span className="mx-1.5 text-border">/</span>
          {bytesCount === 0 ? '—' : `${bytesPartial ? '≥ ' : ''}${formatBytes(totalBytes)}`}
        </p>
        <div className="flex items-center gap-2">
          {selectable.length > 0 ? (
            <Button
              variant="ghost"
              size="xs"
              disabled={progress.pending > 0}
              onClick={() => onSelectAll(!allSelected)}
            >
              {allSelected ? '全不选' : '全选'}
            </Button>
          ) : null}
          {progress.pending > 0 ? (
            <span className="flex items-center gap-1.5 text-meta text-muted-foreground">
              <span className="size-[6px] animate-pulse rounded-full bg-brand" aria-hidden="true" />
              探测中 {progress.ready + progress.failed}/{progress.total}
            </span>
          ) : progress.failed > 0 ? (
            <span className="text-meta text-destructive">{progress.failed} 个探测失败</span>
          ) : null}
        </div>
      </div>
      {media.truncated ? (
        <p className="text-meta text-muted-foreground">目录项过多，只探测已列出的文件</p>
      ) : null}
      <div className="max-h-[360px] overflow-auto rounded-lg border bg-card">
        <Table
          aria-label="批量源文件探测结果"
          containerClassName="overflow-visible"
          className="min-w-[640px]"
        >
          <TableHeader className="sticky top-0 z-10 bg-card">
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-10 pl-3">
                <Checkbox
                  checked={allSelected}
                  disabled={selectable.length === 0}
                  onCheckedChange={(checked) => onSelectAll(checked === true)}
                  aria-label="全选已探测文件"
                />
              </TableHead>
              <TableHead>文件</TableHead>
              <TableHead className="w-[76px]">时长</TableHead>
              <TableHead className="w-[104px]">画面</TableHead>
              <TableHead className="w-[88px]">编码</TableHead>
              <TableHead className="w-[80px] text-right">体积</TableHead>
              <TableHead className="w-[92px] pr-3 text-right">状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {media.items.map((item) => (
              <MediaRow key={item.path} item={item} onSelect={onSelect} />
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function MediaRow({
  item,
  onSelect,
}: {
  item: MediaItem;
  onSelect: (path: string, selected: boolean) => void;
}) {
  const probe = item.probe;
  const facts = probe.status === 'ready' ? probe.data.facts : null;
  const resolution =
    facts === null || facts.display_width === null || facts.display_height === null
      ? '—'
      : `${facts.display_width}×${facts.display_height}`;

  return (
    <TableRow
      className={`${probe.status === 'error' ? 'bg-destructive/5 hover:bg-destructive/10' : ''} ${
        item.selected ? '' : 'opacity-60'
      }`}
    >
      <TableCell className="py-2 pl-3">
        <Checkbox
          checked={item.selected}
          disabled={probe.status !== 'ready'}
          onCheckedChange={(checked) => onSelect(item.path, checked === true)}
          aria-label={`选择 ${item.name}`}
        />
      </TableCell>
      <TableCell className="max-w-0 py-2">
        <p className="truncate text-body-sm" title={item.path}>
          {item.name}
        </p>
        {probe.status === 'error' ? (
          <p
            className="line-clamp-2 whitespace-normal text-2xs text-destructive"
            title={
              probe.error.hint === ''
                ? probe.error.message
                : `${probe.error.message}：${probe.error.hint}`
            }
          >
            {probe.error.message}
            {probe.error.hint === '' ? null : <span className="sr-only">。{probe.error.hint}</span>}
          </p>
        ) : null}
      </TableCell>
      <TableCell className="py-2 font-mono text-meta text-muted-foreground">
        {facts === null ? '—' : formatDuration(facts.duration_ms)}
      </TableCell>
      <TableCell className="py-2 font-mono text-meta text-muted-foreground">{resolution}</TableCell>
      <TableCell className="py-2 font-mono text-meta text-muted-foreground">
        {facts?.video_codec ?? '—'}
      </TableCell>
      <TableCell className="py-2 text-right font-mono text-meta text-muted-foreground">
        {item.size === null ? '—' : formatBytes(item.size)}
      </TableCell>
      <TableCell className="py-2 pr-3 text-right">
        {probe.status === 'ready' ? (
          <span className="inline-flex items-center gap-1.5 text-meta text-success">
            <Dot tone="ok" />
            完成
          </span>
        ) : probe.status === 'error' ? (
          <span
            className="inline-flex items-center gap-1.5 text-meta text-destructive"
            title={probe.error.message}
          >
            <Dot tone="danger" />
            失败
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-meta text-muted-foreground">
            <span className="size-[7px] animate-pulse rounded-full bg-muted-foreground/50" />
            探测中
          </span>
        )}
      </TableCell>
    </TableRow>
  );
}

function EmptyNote({
  title,
  hint,
  tone = 'idle',
}: {
  title: string;
  hint: string;
  tone?: 'idle' | 'danger';
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-muted/30 px-6 py-10 text-center">
      <Dot tone={tone} />
      <p className="text-body font-medium text-foreground">{title}</p>
      <p className="max-w-[340px] text-meta leading-relaxed text-muted-foreground">{hint}</p>
    </div>
  );
}

function FactCell({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="min-w-0 bg-card px-3.5 py-2.5">
      <dt className="text-meta text-muted-foreground">{label}</dt>
      <dd
        className="mt-0.5 truncate font-mono text-body-sm font-medium text-foreground"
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

        <div className="flex items-center gap-2 border-b px-3 py-2">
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
