import {
  CONTAINER_AUDIO_CODECS,
  CONTAINER_VIDEO_CODECS,
  expandParams,
  type ParamsContainer,
  QUALITY_DEFAULT,
  QUALITY_MAX,
} from '@ffbeacon/contract';
import { type CSSProperties, type ReactNode, useMemo, useState } from 'react';
import {
  AUDIO_CODEC_LABEL,
  AUDIO_MODE_LABEL,
  advancedFieldCount,
  CODEC_LABEL,
  canUseSubtitlesCopy,
  type DraftIssue,
  describeExpanded,
  draftToInput,
  fitAudioCodec,
  fitVideoCodec,
  type ParamSource,
  type ParamsDraft,
  PIXEL_FORMAT_LABEL,
  type Provenance,
  provenanceCounts,
  RESOLUTION_LABEL,
  SPEED_LABEL,
} from '../lib/paramsDraft';

const CONTAINERS: ParamsContainer[] = ['mp4', 'mkv', 'webm'];

const PROFILE_PLACEHOLDER: Record<ParamsDraft['codec'], string> = {
  h264: '如 high / main',
  hevc: '如 main / main10',
  av1: '如 main / high',
  vp9: '如 0 / 2',
};

export interface DraftPatch extends Partial<Omit<ParamsDraft, 'advanced'>> {
  advanced?: Partial<ParamsDraft['advanced']>;
}

interface ParamsEditorProps {
  draft: ParamsDraft;
  provenance: Provenance;
  issues: DraftIssue[];
  onChange: (patch: DraftPatch, keys: string[]) => void;
}

export function ParamsEditor({ draft, provenance, issues, onChange }: ParamsEditorProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const qualityMax = draft.mode === 'quality' ? crfMax(draft) : 0;
  const summary = useMemo(() => {
    const expanded = expandParams(draftToInput(draft));
    return expanded.ok ? describeExpanded(expanded.params) : null;
  }, [draft]);
  const counts = provenanceCounts(provenance);
  const advancedCount = advancedFieldCount(draft);

  const issueOf = (field: string): string | undefined =>
    issues.find((item) => item.field === field)?.message;

  const changeContainer = (container: ParamsContainer): void => {
    const codec = fitVideoCodec(container, draft.codec);
    const audioCodec = fitAudioCodec(container, draft.audioCodec);
    const subtitles = draft.subtitles === 'copy' && container !== 'mkv' ? 'none' : draft.subtitles;
    onChange({ container, codec, audioCodec, subtitles }, [
      'container',
      'video.codec',
      'audio.codec',
      'subtitles',
    ]);
  };

  const changeCodec = (codec: ParamsDraft['codec']): void => {
    const patch: DraftPatch = { codec };
    const keys = ['video.codec'];
    if (draft.mode === 'quality') {
      patch.qualityText = String(crfDefault(codec));
      keys.push('video.quality');
    }
    onChange(patch, keys);
  };

  return (
    <div className="flex flex-1 flex-col gap-4">
      <div className="grid grid-cols-[60px_minmax(0,1fr)] items-start gap-x-3 gap-y-3.5">
        <RowLabel label="容器">
          <SourceBadge source={provenance.container} />
        </RowLabel>
        <fieldset className="segment-group m-0 min-w-0" aria-label="容器">
          {CONTAINERS.map((value) => (
            <SegmentButton
              key={value}
              active={draft.container === value}
              onClick={() => changeContainer(value)}
            >
              {value.toUpperCase()}
            </SegmentButton>
          ))}
        </fieldset>

        <RowLabel label="编码">
          <SourceBadge source={provenance['video.codec']} />
        </RowLabel>
        <fieldset className="segment-group m-0 min-w-0" aria-label="视频编码">
          {videoCodecsOf(draft.container).map((value) => (
            <SegmentButton
              key={value}
              active={draft.codec === value}
              onClick={() => changeCodec(value)}
            >
              {CODEC_LABEL[value]}
            </SegmentButton>
          ))}
        </fieldset>

        <RowLabel label="尺寸">
          <SourceBadge source={provenance['video.resolution']} />
        </RowLabel>
        <select
          aria-label="尺寸"
          value={draft.resolution}
          onChange={(event) =>
            onChange({ resolution: event.target.value as ParamsDraft['resolution'] }, [
              'video.resolution',
            ])
          }
          className="input-field"
        >
          {Object.entries(RESOLUTION_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>

        <RowLabel label="速度">
          <SourceBadge source={provenance['video.speed']} />
        </RowLabel>
        <select
          aria-label="速度"
          value={draft.speed}
          onChange={(event) =>
            onChange({ speed: event.target.value as ParamsDraft['speed'] }, ['video.speed'])
          }
          className="input-field"
        >
          {Object.entries(SPEED_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>

        <RowLabel label="音频">
          <SourceBadge source={provenance['audio.mode']} />
        </RowLabel>
        <fieldset className="segment-group m-0 min-w-0" aria-label="音频">
          {(['encode', 'copy', 'none'] as const).map((value) => (
            <SegmentButton
              key={value}
              active={draft.audioMode === value}
              onClick={() => onChange({ audioMode: value }, ['audio.mode'])}
            >
              {AUDIO_MODE_LABEL[value]}
            </SegmentButton>
          ))}
        </fieldset>
      </div>

      {draft.audioMode === 'encode' ? (
        <div className="grid grid-cols-[60px_minmax(0,1fr)] items-start gap-x-3 gap-y-3.5 rounded-xl border border-[color:var(--line)] bg-[color:var(--subtle)] px-4 py-3">
          <RowLabel label="音频编码">
            <SourceBadge source={provenance['audio.codec']} />
          </RowLabel>
          <fieldset className="segment-group m-0 min-w-0" aria-label="音频编码">
            {CONTAINER_AUDIO_CODECS[draft.container].map((value) => (
              <SegmentButton
                key={value}
                active={draft.audioCodec === value}
                onClick={() => onChange({ audioCodec: value }, ['audio.codec'])}
              >
                {AUDIO_CODEC_LABEL[value]}
              </SegmentButton>
            ))}
          </fieldset>
          <RowLabel label="音频码率">
            <SourceBadge source={provenance['audio.bitrate']} />
          </RowLabel>
          <div>
            <div className="flex items-center gap-2">
              <input
                aria-label="音频码率 kbps"
                aria-invalid={issueOf('audio.bitrate') !== undefined}
                inputMode="decimal"
                value={draft.audioBitrateText}
                placeholder="自动"
                onChange={(event) =>
                  onChange({ audioBitrateText: event.target.value }, ['audio.bitrate'])
                }
                className="input-field w-28"
              />
              <span className="font-mono text-[12px] text-[var(--faint)]">kbps</span>
            </div>
            {issueOf('audio.bitrate') ? <IssueText>{issueOf('audio.bitrate')}</IssueText> : null}
          </div>
        </div>
      ) : null}

      <div className="rounded-xl border border-[color:var(--line)] bg-[color:var(--subtle)] px-4 py-3.5">
        <div className="flex items-center justify-between gap-3">
          <fieldset className="segment-group m-0 w-[200px] min-w-0" aria-label="压缩方式">
            <SegmentButton
              active={draft.mode === 'quality'}
              onClick={() => onChange({ mode: 'quality' }, ['video.quality'])}
            >
              质量 CRF
            </SegmentButton>
            <SegmentButton
              active={draft.mode === 'bitrate'}
              onClick={() => onChange({ mode: 'bitrate' }, ['video.bitrate'])}
            >
              目标码率
            </SegmentButton>
          </fieldset>
          <span className="flex items-center gap-2 font-mono text-[12px] text-[var(--faint)]">
            <SourceBadge
              source={
                draft.mode === 'quality' ? provenance['video.quality'] : provenance['video.bitrate']
              }
            />
            {draft.mode === 'quality' ? `0 — ${qualityMax}` : 'kbps'}
          </span>
        </div>

        {draft.mode === 'quality' ? (
          <>
            <div className="mt-3 flex items-center gap-2.5">
              <StepButton
                label="降低 CRF"
                onClick={() =>
                  changeQuality(draft, -1, qualityMax, (qualityText) =>
                    onChange({ qualityText }, ['video.quality']),
                  )
                }
              >
                −
              </StepButton>
              <input
                aria-label="CRF"
                aria-invalid={issueOf('video.quality') !== undefined}
                inputMode="numeric"
                value={draft.qualityText}
                onChange={(event) =>
                  onChange({ qualityText: event.target.value }, ['video.quality'])
                }
                className="w-16 bg-transparent text-center font-mono text-[32px] leading-none text-[var(--fg)] outline-none"
              />
              <StepButton
                label="提高 CRF"
                onClick={() =>
                  changeQuality(draft, 1, qualityMax, (qualityText) =>
                    onChange({ qualityText }, ['video.quality']),
                  )
                }
              >
                +
              </StepButton>
              <span className="ml-auto text-[12px] text-[var(--faint)]">越小越清晰</span>
            </div>
            <input
              type="range"
              aria-label="CRF 滑杆"
              min={0}
              max={qualityMax}
              step={1}
              value={Number(draft.qualityText) || 0}
              onChange={(event) => onChange({ qualityText: event.target.value }, ['video.quality'])}
              className="range mt-4"
              style={rangeStyle(draft, qualityMax)}
            />
            <div className="mt-2 flex justify-between text-[11.5px] text-[var(--faint)]">
              <span>清晰</span>
              <span>省空间</span>
            </div>
            {issueOf('video.quality') ? <IssueText>{issueOf('video.quality')}</IssueText> : null}
          </>
        ) : (
          <div className="mt-3">
            <div className="flex items-center gap-2.5">
              <input
                aria-label="目标码率 kbps"
                aria-invalid={issueOf('video.bitrate') !== undefined}
                inputMode="decimal"
                value={draft.bitrateText}
                onChange={(event) =>
                  onChange({ bitrateText: event.target.value }, ['video.bitrate'])
                }
                className="w-28 bg-transparent font-mono text-[32px] leading-none text-[var(--fg)] outline-none"
              />
              <span className="font-mono text-[12px] text-[var(--faint)]">kbps 目标码率</span>
            </div>
            {issueOf('video.bitrate') ? <IssueText>{issueOf('video.bitrate')}</IssueText> : null}
          </div>
        )}
      </div>

      <button
        type="button"
        aria-expanded={advancedOpen}
        onClick={() => setAdvancedOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-3 rounded-xl border border-[color:var(--line)] px-4 py-2.5 text-left transition-colors hover:bg-[color:var(--subtle)]"
      >
        <span className="text-[12.5px] font-medium text-[var(--muted-2)]">高级参数</span>
        <span className="flex items-center gap-2 text-[11.5px] text-[var(--faint)]">
          {advancedCount > 0 ? `${advancedCount} 项已调整` : '帧率、Profile、裁剪等'}
          <Chevron open={advancedOpen} />
        </span>
      </button>

      {advancedOpen ? (
        <div className="grid grid-cols-2 gap-x-3 gap-y-3.5 rounded-xl border border-[color:var(--line)] bg-[color:var(--subtle)] px-4 py-3.5">
          <AdvancedText
            label="帧率 fps"
            source={provenance['video.fps']}
            value={draft.fpsText}
            placeholder="保持源"
            invalid={issueOf('video.fps') !== undefined}
            issue={issueOf('video.fps')}
            onChange={(fpsText) => onChange({ fpsText }, ['video.fps'])}
          />
          <AdvancedSelect
            label="像素格式"
            source={provenance['video.pixel_format']}
            value={draft.pixelFormat}
            options={Object.entries(PIXEL_FORMAT_LABEL)}
            onChange={(value) =>
              onChange({ pixelFormat: value as ParamsDraft['pixelFormat'] }, ['video.pixel_format'])
            }
          />
          <AdvancedText
            label="Profile"
            source={provenance['video.advanced.profile']}
            value={draft.advanced.profile}
            placeholder={PROFILE_PLACEHOLDER[draft.codec]}
            invalid={issueOf('video.advanced.profile') !== undefined}
            issue={issueOf('video.advanced.profile')}
            onChange={(profile) => onChange({ advanced: { profile } }, ['video.advanced.profile'])}
          />
          <AdvancedText
            label="Level"
            source={provenance['video.advanced.level']}
            value={draft.advanced.level}
            placeholder="如 4.1"
            invalid={issueOf('video.advanced.level') !== undefined}
            issue={issueOf('video.advanced.level')}
            onChange={(level) => onChange({ advanced: { level } }, ['video.advanced.level'])}
          />
          <AdvancedText
            label="Tune"
            source={provenance['video.advanced.tune']}
            value={draft.advanced.tune}
            placeholder="如 film / animation"
            invalid={issueOf('video.advanced.tune') !== undefined}
            issue={issueOf('video.advanced.tune')}
            onChange={(tune) => onChange({ advanced: { tune } }, ['video.advanced.tune'])}
          />
          <AdvancedText
            label="GOP"
            source={provenance['video.advanced.gop']}
            value={draft.advanced.gopText}
            placeholder="自动"
            invalid={issueOf('video.advanced.gop') !== undefined}
            issue={issueOf('video.advanced.gop')}
            onChange={(gopText) => onChange({ advanced: { gopText } }, ['video.advanced.gop'])}
          />
          <AdvancedText
            label="B 帧"
            source={provenance['video.advanced.bframes']}
            value={draft.advanced.bframesText}
            placeholder="自动"
            invalid={issueOf('video.advanced.bframes') !== undefined}
            issue={issueOf('video.advanced.bframes')}
            onChange={(bframesText) =>
              onChange({ advanced: { bframesText } }, ['video.advanced.bframes'])
            }
          />
          <AdvancedText
            label="参考帧"
            source={provenance['video.advanced.refs']}
            value={draft.advanced.refsText}
            placeholder="自动"
            invalid={issueOf('video.advanced.refs') !== undefined}
            issue={issueOf('video.advanced.refs')}
            onChange={(refsText) => onChange({ advanced: { refsText } }, ['video.advanced.refs'])}
          />
          <AdvancedText
            label="开始（秒）"
            source={provenance['trim.start_ms']}
            value={draft.trimStartText}
            placeholder="0"
            invalid={issueOf('trim.start_ms') !== undefined}
            issue={issueOf('trim.start_ms')}
            onChange={(trimStartText) => onChange({ trimStartText }, ['trim.start_ms'])}
          />
          <AdvancedText
            label="结束（秒）"
            source={provenance['trim.end_ms']}
            value={draft.trimEndText}
            placeholder="结尾"
            invalid={issueOf('trim.end_ms') !== undefined}
            issue={issueOf('trim.end_ms')}
            onChange={(trimEndText) => onChange({ trimEndText }, ['trim.end_ms'])}
          />
          <label className="block">
            <span className="mb-1 flex items-center gap-1.5 text-[12px] text-[var(--muted-2)]">
              字幕 <SourceBadge source={provenance.subtitles} />
            </span>
            <select
              aria-label="字幕"
              value={draft.subtitles}
              onChange={(event) =>
                onChange({ subtitles: event.target.value as ParamsDraft['subtitles'] }, [
                  'subtitles',
                ])
              }
              className="input-field"
            >
              <option value="none">不保留</option>
              <option value="copy" disabled={!canUseSubtitlesCopy(draft.container)}>
                复制（仅 MKV）
              </option>
            </select>
          </label>
          {draft.container === 'mp4' ? (
            <label className="flex items-center gap-2 self-end pb-2 text-[12.5px] text-[var(--muted-2)]">
              <input
                type="checkbox"
                checked={draft.faststart}
                onChange={(event) => onChange({ faststart: event.target.checked }, ['faststart'])}
                className="size-3.5 accent-[var(--signal)]"
              />
              faststart（网络播放）
              <SourceBadge source={provenance.faststart} />
            </label>
          ) : null}
        </div>
      ) : null}

      <div className="rounded-xl border border-[color:var(--line)] bg-[color:var(--subtle)] px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] text-[var(--faint)]">将执行</span>
          {counts.ai + counts.user > 0 ? (
            <span className="text-[11px] text-[var(--faint)]">
              {counts.ai > 0 ? `AI 建议 ${counts.ai} 项 · ` : ''}
              {counts.user > 0 ? `你调整 ${counts.user} 项` : ''}
            </span>
          ) : null}
        </div>
        {summary ? (
          <dl className="mt-1.5 space-y-1">
            {summary.map((row) => (
              <div key={row.label} className="flex items-baseline gap-3">
                <dt className="w-9 shrink-0 text-[11.5px] text-[var(--faint)]">{row.label}</dt>
                <dd className="min-w-0 font-mono text-[12px] leading-relaxed text-[var(--muted-2)]">
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="mt-1 text-[12px] text-[var(--danger)]">参数尚不完整，请修正标红项。</p>
        )}
      </div>
    </div>
  );
}

function RowLabel({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 pt-[9px] text-[12.5px] text-[var(--muted-2)]">
      {label}
      {children}
    </span>
  );
}

function SourceBadge({ source }: { source?: ParamSource }) {
  if (source === 'ai') {
    return (
      <span className="rounded bg-[var(--signal-soft)] px-1 py-px text-[9.5px] font-semibold tracking-wide text-[var(--signal-text)]">
        AI
      </span>
    );
  }
  if (source === 'user') {
    return <span className="text-[9.5px] text-[var(--faint)]">你</span>;
  }
  return null;
}

function AdvancedText({
  label,
  source,
  value,
  placeholder,
  invalid,
  issue,
  onChange,
}: {
  label: string;
  source?: ParamSource;
  value: string;
  placeholder: string;
  invalid: boolean;
  issue?: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1 flex items-center gap-1.5 text-[12px] text-[var(--muted-2)]">
        {label}
        <SourceBadge source={source} />
      </span>
      <input
        aria-label={label}
        aria-invalid={invalid}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="input-field"
      />
      {issue ? <IssueText>{issue}</IssueText> : null}
    </label>
  );
}

function AdvancedSelect({
  label,
  source,
  value,
  options,
  onChange,
}: {
  label: string;
  source?: ParamSource;
  value: string;
  options: [string, string][];
  onChange: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1 flex items-center gap-1.5 text-[12px] text-[var(--muted-2)]">
        {label}
        <SourceBadge source={source} />
      </span>
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="input-field"
      >
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

function IssueText({ children }: { children: ReactNode }) {
  return <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--danger)]">{children}</p>;
}

function SegmentButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick} className="segment">
      {children}
    </button>
  );
}

function StepButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="grid h-8 w-8 place-items-center rounded-md border border-[color:var(--line-strong)] bg-[color:var(--surface)] text-[15px] text-[var(--muted-2)] transition-colors hover:bg-[color:var(--subtle)] hover:text-[var(--fg)]"
    >
      {children}
    </button>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      className={open ? 'rotate-180 transition-transform' : 'transition-transform'}
    >
      <path
        d="M2.5 4.5L6 8l3.5-3.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function changeQuality(
  draft: ParamsDraft,
  delta: number,
  max: number,
  apply: (qualityText: string) => void,
): void {
  const current = Number(draft.qualityText);
  const base = Number.isFinite(current) ? current : 0;
  apply(String(Math.min(max, Math.max(0, base + delta))));
}

function rangeStyle(draft: ParamsDraft, max: number): CSSProperties {
  const value = Number(draft.qualityText) || 0;
  return { '--fill': `${Math.min(100, Math.max(0, (value / max) * 100))}%` } as CSSProperties;
}

function crfDefault(codec: ParamsDraft['codec']): number {
  return QUALITY_DEFAULT[codec];
}

function crfMax(draft: ParamsDraft): number {
  return QUALITY_MAX[draft.codec];
}

function videoCodecsOf(container: ParamsContainer): ParamsDraft['codec'][] {
  return [...CONTAINER_VIDEO_CODECS[container]];
}
