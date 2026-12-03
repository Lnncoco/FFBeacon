import type { MediaFacts, ProbeData } from '@ffbeacon/contract';
import { FolderOpen, Loader2Icon, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { type MediaItem, type MediaState, mediaProgress } from '../hooks/useMediaProbe';
import { mediaFileUrl, mediaThumbnailUrl } from '../lib/api';
import { type DropPayload, type DroppedPath, parseDroppedPath } from '../lib/droppedPath';
import { formatBytes, formatDuration } from '../lib/format';
import { assessMediaCompression, summarizeItems } from '../lib/mediaSummary';
import { readRecentSources, rememberSource } from '../lib/recentSources';
import { BeaconMark, Dot, Panel, Pill } from './layout';
import { SourcePickerDialog } from './source-picker';

interface SourcePanelProps {
  media: MediaState;
  onProbe: (path: string, refresh: boolean) => void;
  /** Paths kept in the current job (batch view only). */
  selected: ReadonlySet<string>;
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
  selected,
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
            <BatchMediaView
              media={media}
              selected={selected}
              onSelect={onSelect}
              onSelectAll={onSelectAll}
            />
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
  const [videoBroken, setVideoBroken] = useState(false);
  const resolution =
    facts.display_width === null || facts.display_height === null
      ? '—'
      : `${facts.display_width}×${facts.display_height}`;
  const audio =
    facts.audio.length === 0
      ? '无'
      : facts.audio.map((track) => `${track.codec ?? '?'} ${track.channels ?? '?'}ch`).join(' · ');
  const assessment = assessMediaCompression(facts);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset video error state when switching media
  useEffect(() => {
    setVideoBroken(false);
  }, [media.media_id]);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)] lg:items-start">
      <div className="stage max-w-[420px] lg:max-w-none">
        {videoBroken ? (
          <div className="relative h-full w-full">
            <img
              className="h-full w-full object-contain"
              src={mediaThumbnailUrl(media.media_id)}
              alt="视频首帧预览"
            />
            <span className="absolute inset-x-2 bottom-2 rounded bg-black/75 px-2 py-1 text-center text-2xs text-white/90">
              浏览器无法直接播放该格式，已切换首帧缩略图
            </span>
          </div>
        ) : (
          <>
            {/* biome-ignore lint/a11y/useMediaCaption: local source preview has no caption track */}
            <video
              key={media.media_id}
              className="absolute inset-0 h-full w-full object-contain"
              controls
              preload="metadata"
              poster={mediaThumbnailUrl(media.media_id)}
              src={mediaFileUrl(media.media_id)}
              onError={() => setVideoBroken(true)}
            />
          </>
        )}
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

        {facts.hdr ||
        facts.vfr ||
        facts.rotation !== null ||
        facts.audio.length === 0 ||
        assessment.label !== null ? (
          <div className="flex flex-wrap gap-2">
            {assessment.label !== null ? (
              <Pill
                tone={
                  assessment.advice === 'high_gain' || assessment.advice === 'legacy_format'
                    ? 'ok'
                    : assessment.advice === 'already_compact'
                      ? 'warn'
                      : 'idle'
                }
              >
                {assessment.bpp === null ? '' : `bpp ${assessment.bpp.toFixed(3)} · `}
                {assessment.label}
              </Pill>
            ) : null}
            {facts.hdr ? <Pill tone="warn">HDR 源 · 默认自动转 SDR</Pill> : null}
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
  selected,
  onSelect,
  onSelectAll,
}: {
  media: Extract<MediaState, { status: 'batch' }>;
  selected: ReadonlySet<string>;
  onSelect: (path: string, selected: boolean) => void;
  onSelectAll: (selected: boolean) => void;
}) {
  const [activePath, setActivePath] = useState<string | null>(null);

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
  const selectedCount = selectable.filter((item) => selected.has(item.path)).length;
  const allSelected = selectable.length > 0 && selectedCount === selectable.length;
  const summary = summarizeItems(media.items);
  const activeItem =
    media.items.find((item) => item.path === activePath && item.probe.status === 'ready') ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-meta text-muted-foreground">
          {progress.total} 个视频
          <span className="mx-1.5 text-border">/</span>
          已选 <b className="font-mono text-foreground">{selectedCount}</b>
          <span className="mx-1.5 text-border">/</span>
          时长{' '}
          {summary.durationMs === null
            ? '—'
            : `${summary.durationPartial ? '≥ ' : ''}${formatDuration(summary.durationMs)}`}
          <span className="mx-1.5 text-border">/</span>
          {summary.bytes === null
            ? '—'
            : `${summary.bytesPartial ? '≥ ' : ''}${formatBytes(summary.bytes)}`}
          {selectable.length > 0 ? (
            <span className="ml-2 text-2xs text-muted-foreground/80">
              · 点击任意行可预览画质事实
            </span>
          ) : null}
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
          className="min-w-[680px]"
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
              <TableHead className="w-[72px]">时长</TableHead>
              <TableHead className="w-[100px]">画面</TableHead>
              <TableHead className="w-[80px]">编码</TableHead>
              <TableHead className="w-[108px]">潜力 (bpp)</TableHead>
              <TableHead className="w-[80px] text-right">体积</TableHead>
              <TableHead className="w-[84px] pr-3 text-right">状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {media.items.map((item) => (
              <MediaRow
                key={item.path}
                item={item}
                selected={selected.has(item.path)}
                active={activeItem?.path === item.path}
                onSelect={onSelect}
                onPreview={() =>
                  setActivePath((current) => (current === item.path ? null : item.path))
                }
              />
            ))}
          </TableBody>
        </Table>
      </div>
      {activeItem !== null && activeItem.probe.status === 'ready' ? (
        <div className="rounded-lg border bg-muted/20 p-3.5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="truncate font-mono text-meta font-medium text-foreground">
              单文件预览 · {activeItem.name}
            </p>
            <Button variant="ghost" size="xs" onClick={() => setActivePath(null)}>
              收起预览
            </Button>
          </div>
          <MediaFactsView media={activeItem.probe.data} />
        </div>
      ) : null}
    </div>
  );
}

function MediaRow({
  item,
  selected,
  active,
  onSelect,
  onPreview,
}: {
  item: MediaItem;
  selected: boolean;
  active: boolean;
  onSelect: (path: string, selected: boolean) => void;
  onPreview: () => void;
}) {
  const probe = item.probe;
  const facts = probe.status === 'ready' ? probe.data.facts : null;
  const assessment = facts === null ? null : assessMediaCompression(facts);
  const resolution =
    facts === null || facts.display_width === null || facts.display_height === null
      ? '—'
      : `${facts.display_width}×${facts.display_height}`;

  return (
    <TableRow
      className={`${probe.status === 'error' ? 'bg-destructive/5 hover:bg-destructive/10' : ''} ${
        active ? 'bg-accent/70' : selected ? '' : 'opacity-60'
      }`}
    >
      <TableCell className="py-2 pl-3">
        <Checkbox
          checked={selected}
          disabled={probe.status !== 'ready'}
          onCheckedChange={(checked) => onSelect(item.path, checked === true)}
          aria-label={`选择 ${item.name}`}
        />
      </TableCell>
      <TableCell className="max-w-0 py-2">
        {probe.status === 'ready' ? (
          <button
            type="button"
            className="w-full truncate text-left text-body-sm font-medium text-foreground underline-offset-2 hover:underline"
            title={`${item.path}（点击预览事实与画面）`}
            onClick={onPreview}
          >
            {item.name}
          </button>
        ) : (
          <p className="truncate text-body-sm" title={item.path}>
            {item.name}
          </p>
        )}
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
      <TableCell className="py-2 text-2xs">
        {assessment?.label ? (
          <span
            className={
              assessment.advice === 'high_gain' || assessment.advice === 'legacy_format'
                ? 'font-medium text-success'
                : assessment.advice === 'already_compact'
                  ? 'text-warning'
                  : 'text-muted-foreground'
            }
            title={assessment.bpp === null ? undefined : `bpp ${assessment.bpp.toFixed(4)}`}
          >
            {assessment.label}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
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
function formatFps(facts: MediaFacts): string {
  if (facts.fps === null) {
    return '—';
  }
  const rounded = Math.round(facts.fps * 100) / 100;
  return `${rounded} fps`;
}
