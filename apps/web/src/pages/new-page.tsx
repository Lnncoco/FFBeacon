import { SourcePanel } from '../components/source-panel';
import { type Step, StepRail } from '../components/step-rail';
import { TrialForm } from '../components/trial-form';
import type { MediaState } from '../hooks/useMediaProbe';
import type { SourceSelection } from '../hooks/useSourceSelection';

/** The create page: three steps around one source pick and one params form. */
export function NewView({
  media,
  onProbe,
  selection,
  onCreated,
  onOpenSettings,
}: {
  media: MediaState;
  onProbe: (path: string, refresh: boolean) => void;
  selection: SourceSelection;
  onCreated: () => void;
  onOpenSettings: () => void;
}) {
  const total = media.status === 'ready' ? 1 : media.status === 'batch' ? media.items.length : 0;
  const sourceDone = selection.selectedReady > 0;
  const steps: Step[] = [
    {
      id: 'source',
      label: '选源',
      hint: total === 0 ? '未选择' : `已选 ${selection.selectedReady}/${total}`,
      state: sourceDone ? 'done' : 'active',
    },
    {
      id: 'params',
      label: '参数',
      hint: sourceDone ? '选压缩或直通' : '选源后可用',
      state: sourceDone ? 'active' : 'todo',
    },
    {
      id: 'confirm',
      label: '确认',
      hint: '预览后入队',
      state: 'todo',
    },
  ];

  return (
    <div className="page-in space-y-4">
      <div className="min-w-0">
        <h1 className="text-page font-semibold tracking-tight">新建任务</h1>
        <p className="mt-1 text-body-sm text-muted-foreground">
          选一个源文件，核对 AI 建议与最终命令，确认后加入试编码队列。
        </p>
      </div>
      <StepRail steps={steps} />
      <SourcePanel
        media={media}
        onProbe={onProbe}
        selected={selection.selected}
        onSelect={selection.setSelected}
        onSelectAll={selection.setAllSelected}
        onOpenSettings={onOpenSettings}
      />
      <TrialForm media={media} selectedPaths={selection.selected} onCreated={onCreated} />
    </div>
  );
}
