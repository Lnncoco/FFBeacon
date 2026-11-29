import type { TmpCleanupData } from '@ffbeacon/contract';
import { Button } from '@/components/ui/button';
import type { ApiError } from '../lib/api';
import { formatBytes } from '../lib/format';
import { Dot, Panel, Pill } from './layout';

/** Shell-level messages: cleanup result, missing ffmpeg, unreachable service. */
export function CleanupNotice({
  notice,
  onDismiss,
}: {
  notice: TmpCleanupData;
  onDismiss: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border bg-card px-4 py-3">
      <div className="min-w-0">
        <p className="text-body-sm font-medium">
          {notice.removed_files === 0
            ? '没有可清理的临时产物'
            : `已删除 ${notice.removed_files} 个临时产物，释放 ${formatBytes(notice.freed_bytes)}`}
        </p>
        <p className="mt-0.5 font-mono text-meta text-muted-foreground">
          临时目录 {formatBytes(notice.used_bytes)} / {formatBytes(notice.limit_bytes)}
        </p>
      </div>
      <Button variant="ghost" size="xs" onClick={onDismiss}>
        关闭
      </Button>
    </div>
  );
}

export function MissingBanner({
  downloadUrl,
  onOpenSettings,
}: {
  downloadUrl: string | null;
  onOpenSettings: () => void;
}) {
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <Dot tone="warn" />
          FFmpeg 不可用
        </span>
      }
      actions={
        <>
          <Button size="sm" onClick={onOpenSettings}>
            一键获取
          </Button>
          {downloadUrl ? (
            <Button variant="outline" size="sm" asChild>
              <a href={downloadUrl} target="_blank" rel="noreferrer" title="在新标签页打开下载页">
                前往下载
              </a>
            </Button>
          ) : (
            <Button variant="outline" size="sm" disabled title="管理员未配置下载地址">
              前往下载
            </Button>
          )}
          <Pill tone="warn">能力受限</Pill>
        </>
      }
    >
      <p className="max-w-[860px] text-body-sm leading-relaxed text-muted-foreground">
        在设置里“一键获取”会把官方构建下载到数据目录，校验 sha256 后原子替换，无需重启即可用；
        也可以自行解压，把 ffmpeg 与 ffprobe 放进可执行文件旁的
        <code className="mx-1 rounded border bg-muted px-1.5 py-0.5 font-mono text-meta">bin/</code>
        ，或在 config.json 中填写路径。补齐前探测与试编码都不可用。
      </p>
    </Panel>
  );
}

export function ErrorPanel({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <Dot tone="danger" />
          无法读取服务状态
        </span>
      }
      actions={<Pill tone="danger">{error.code}</Pill>}
    >
      <p className="break-all text-body-sm">{error.message}</p>
      <p className="mt-1 break-all text-meta leading-relaxed text-muted-foreground">{error.hint}</p>
      <Button variant="outline" size="sm" className="mt-4" onClick={onRetry}>
        重试
      </Button>
    </Panel>
  );
}
