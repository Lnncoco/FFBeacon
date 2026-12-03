import {
  CONTAINER_AUDIO_CODECS,
  CONTAINER_VIDEO_CODECS,
  type ParamsContainer,
  QUALITY_DEFAULT,
  QUALITY_MAX,
} from '@ffbeacon/contract';
import { ChevronDown, Minus, Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  AUDIO_CHANNELS_LABEL,
  AUDIO_CODEC_LABEL,
  AUDIO_MODE_LABEL,
  advancedFieldCount,
  CODEC_LABEL,
  canUseSubtitlesCopy,
  type DraftIssue,
  fitAudioCodec,
  fitVideoCodec,
  type ParamSource,
  type ParamsDraft,
  PIXEL_FORMAT_LABEL,
  type Provenance,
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
  /** Audio streams of the probed source; omitted for batches/unknown. */
  audioTracks?: readonly {
    codec: string | null;
    channels: number | null;
    language: string | null;
  }[];
}

export function ParamsEditor({
  draft,
  provenance,
  issues,
  onChange,
  audioTracks,
}: ParamsEditorProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [lastEncodeMode, setLastEncodeMode] = useState<'quality' | 'bitrate' | 'target'>('quality');
  const encodeMode = draft.mode === 'copy' ? lastEncodeMode : draft.mode;
  const qualityMax = draft.mode === 'quality' ? crfMax(draft) : 0;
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
    <div className="flex flex-col gap-5">
      <fieldset aria-label="视频处理策略" className="grid gap-2.5 border-0 p-0 sm:grid-cols-2">
        <button
          type="button"
          aria-pressed={draft.mode !== 'copy'}
          onClick={() => {
            if (draft.mode === 'copy') {
              onChange({ mode: encodeMode }, [
                encodeMode === 'quality'
                  ? 'video.quality'
                  : encodeMode === 'bitrate'
                    ? 'video.bitrate'
                    : 'target_size_mb',
              ]);
            }
          }}
          className={`flex flex-col items-start rounded-lg border px-4 py-3 text-left transition-colors ${
            draft.mode !== 'copy'
              ? 'border-brand bg-brand/5 ring-1 ring-brand/30'
              : 'border-border bg-card hover:bg-muted/40'
          }`}
        >
          <span className="flex w-full items-center justify-between gap-2">
            <span className="text-body-sm font-semibold text-foreground">智能压缩 · 重新编码</span>
            <span className="rounded bg-brand/15 px-1.5 py-0.5 text-2xs font-medium text-brand">
              压缩推荐
            </span>
          </span>
          <span className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            降低体积或统一编码兼容（支持 CRF 恒定画质、目标码率与目标体积）
          </span>
        </button>
        <button
          type="button"
          aria-pressed={draft.mode === 'copy'}
          onClick={() =>
            onChange({ mode: 'copy', resolution: 'source', fpsText: '', pixelFormat: 'yuv420p' }, [
              'video.mode',
              'video.resolution',
              'video.fps',
              'video.pixel_format',
            ])
          }
          className={`flex flex-col items-start rounded-lg border px-4 py-3 text-left transition-colors ${
            draft.mode === 'copy'
              ? 'border-primary bg-primary/5 ring-1 ring-primary/25'
              : 'border-border bg-card hover:bg-muted/40'
          }`}
        >
          <span className="flex w-full items-center justify-between gap-2">
            <span className="text-body-sm font-semibold text-foreground">
              无损直通 · 仅换封装或裁剪
            </span>
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
              -c:v copy
            </span>
          </span>
          <span className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            原样复制视频流、零画质损失且极快，只调整封装格式、音轨或时间裁剪
          </span>
        </button>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <FieldBlock label="封装" source={provenance.container}>
          <ToggleGroup
            type="single"
            value={draft.container}
            onValueChange={(value) => {
              if (value !== '') {
                changeContainer(value as ParamsContainer);
              }
            }}
            variant="outline"
            size="sm"
            spacing={0}
            className="w-full"
            aria-label="封装"
          >
            {CONTAINERS.map((value) => (
              <ToggleGroupItem key={value} value={value} className="flex-1 font-mono text-meta">
                {value.toUpperCase()}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldBlock>

        <FieldBlock label="视频编码" source={provenance['video.codec']}>
          <ToggleGroup
            type="single"
            value={draft.codec}
            disabled={draft.mode === 'copy'}
            onValueChange={(value) => {
              if (value !== '') {
                changeCodec(value as ParamsDraft['codec']);
              }
            }}
            variant="outline"
            size="sm"
            spacing={0}
            className="w-full"
            aria-label="视频编码"
          >
            {videoCodecsOf(draft.container).map((value) => (
              <ToggleGroupItem key={value} value={value} className="flex-1 text-meta">
                {CODEC_LABEL[value]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldBlock>

        <FieldBlock label="分辨率" source={provenance['video.resolution']}>
          <Select
            value={draft.mode === 'copy' ? 'source' : draft.resolution}
            disabled={draft.mode === 'copy'}
            onValueChange={(value) =>
              onChange({ resolution: value as ParamsDraft['resolution'] }, ['video.resolution'])
            }
          >
            <SelectTrigger aria-label="分辨率" className="w-full text-meta">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(RESOLUTION_LABEL).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldBlock>

        <FieldBlock label="编码速度" source={provenance['video.speed']}>
          <Select
            value={draft.speed}
            disabled={draft.mode === 'copy'}
            onValueChange={(value) =>
              onChange({ speed: value as ParamsDraft['speed'] }, ['video.speed'])
            }
          >
            <SelectTrigger aria-label="编码速度" className="w-full text-meta">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(SPEED_LABEL).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldBlock>
      </div>

      <section className="rounded-lg border bg-muted/30 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FieldLabel
            label="码控与细节"
            source={provenance['video.mode'] ?? provenance['video.quality']}
          />
        </div>

        {draft.mode === 'copy' ? (
          <p className="mt-2.5 text-meta leading-relaxed text-muted-foreground">
            当前处于无损直通模式：视频流原样保留，画质与原片完全一致；分辨率、编码、画质与速度已锁定，仅可继续设置下方容器、音频或起止裁剪。
          </p>
        ) : (
          <>
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-dashed pt-3">
              <span className="text-meta text-muted-foreground">码控方式</span>
              <ToggleGroup
                type="single"
                value={draft.mode}
                onValueChange={(value) => {
                  if (value === 'quality' || value === 'bitrate' || value === 'target') {
                    setLastEncodeMode(value);
                    onChange({ mode: value }, [
                      value === 'quality'
                        ? 'video.quality'
                        : value === 'bitrate'
                          ? 'video.bitrate'
                          : 'target_size_mb',
                    ]);
                  }
                }}
                variant="outline"
                size="sm"
                spacing={0}
                className="w-[264px]"
                aria-label="码控方式"
              >
                <ToggleGroupItem value="quality" className="flex-1 px-2 text-meta">
                  质量 CRF
                </ToggleGroupItem>
                <ToggleGroupItem value="bitrate" className="flex-1 px-2 text-meta">
                  目标码率
                </ToggleGroupItem>
                <ToggleGroupItem value="target" className="flex-1 px-2 text-meta">
                  目标体积
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            {draft.mode === 'quality' ? (
              <>
                <div className="mt-3 flex items-center gap-2.5">
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label="降低 CRF（更清晰）"
                    onClick={() =>
                      changeQuality(draft, -1, qualityMax, (qualityText) =>
                        onChange({ qualityText }, ['video.quality']),
                      )
                    }
                  >
                    <Minus />
                  </Button>
                  <input
                    aria-label="CRF"
                    aria-invalid={issueOf('video.quality') !== undefined}
                    inputMode="numeric"
                    value={draft.qualityText}
                    onChange={(event) =>
                      onChange({ qualityText: event.target.value }, ['video.quality'])
                    }
                    className="w-16 rounded-md border border-input bg-background px-1.5 py-1 text-center font-mono text-[26px] leading-none outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label="提高 CRF（更省空间）"
                    onClick={() =>
                      changeQuality(draft, 1, qualityMax, (qualityText) =>
                        onChange({ qualityText }, ['video.quality']),
                      )
                    }
                  >
                    <Plus />
                  </Button>
                  <span className="ml-auto font-mono text-meta text-muted-foreground">
                    0–{qualityMax}
                  </span>
                </div>
                <Slider
                  aria-label="CRF 滑杆"
                  min={0}
                  max={qualityMax}
                  step={1}
                  value={[
                    draft.qualityText.trim() === ''
                      ? crfDefault(draft.codec)
                      : Math.min(qualityMax, Math.max(0, Number(draft.qualityText) || 0)),
                  ]}
                  onValueChange={([next]) =>
                    onChange({ qualityText: String(next ?? 0) }, ['video.quality'])
                  }
                  className="mt-4"
                />
                <div className="mt-2 flex justify-between text-2xs text-muted-foreground">
                  <span>更清晰</span>
                  <span>更省空间</span>
                </div>
                {issueOf('video.quality') ? (
                  <IssueText>{issueOf('video.quality')}</IssueText>
                ) : null}
              </>
            ) : draft.mode === 'bitrate' ? (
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
                    className="w-28 rounded-md bg-transparent font-mono text-[30px] leading-none outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <span className="font-mono text-meta text-muted-foreground">kbps</span>
                </div>
                {issueOf('video.bitrate') ? (
                  <IssueText>{issueOf('video.bitrate')}</IssueText>
                ) : null}
              </div>
            ) : draft.mode === 'target' ? (
              <div className="mt-3">
                <div className="flex items-center gap-2.5">
                  <input
                    aria-label="目标体积 MB"
                    aria-invalid={issueOf('target_size_mb') !== undefined}
                    inputMode="decimal"
                    value={draft.targetSizeText}
                    onChange={(event) =>
                      onChange({ targetSizeText: event.target.value }, ['target_size_mb'])
                    }
                    className="w-24 rounded-md bg-transparent font-mono text-[30px] leading-none outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <span className="font-mono text-meta text-muted-foreground">MB</span>
                </div>
                <p className="mt-2 text-2xs text-muted-foreground">
                  两遍编码按目标体积分配码率，会先扣除音频与封装开销；需要已知时长。
                </p>
                {issueOf('target_size_mb') ? (
                  <IssueText>{issueOf('target_size_mb')}</IssueText>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </section>

      <section className="rounded-lg border bg-muted/30 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FieldLabel label="音频" source={provenance['audio.mode']} />
          <ToggleGroup
            type="single"
            value={draft.audioMode}
            onValueChange={(value) => {
              if (value !== '') {
                onChange({ audioMode: value as ParamsDraft['audioMode'] }, ['audio.mode']);
              }
            }}
            variant="outline"
            size="sm"
            spacing={0}
            className="w-[188px]"
            aria-label="音频"
          >
            {(['encode', 'copy', 'none'] as const).map((value) => (
              <ToggleGroupItem key={value} value={value} className="flex-1 px-2 text-meta">
                {AUDIO_MODE_LABEL[value]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        {draft.audioMode !== 'none' && audioTracks !== undefined && audioTracks.length > 1 ? (
          <div className="mt-3 space-y-1.5">
            <FieldLabel label="音轨" source={provenance['audio.track']} />
            <Select
              value={draft.audioTrackText === '' ? 'auto' : draft.audioTrackText}
              onValueChange={(value) =>
                onChange({ audioTrackText: value === 'auto' ? '' : value }, ['audio.track'])
              }
            >
              <SelectTrigger aria-label="音轨" className="w-full text-meta sm:w-[340px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">默认（第 1 条）</SelectItem>
                {audioTracks.map((track, index) => (
                  <SelectItem key={String(index)} value={String(index)}>
                    {`#${index + 1} ${track.codec ?? '—'}${track.channels === null ? '' : ` ${track.channels}ch`}${track.language === null ? '' : ` · ${track.language}`}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {issueOf('audio.track') ? <IssueText>{issueOf('audio.track')}</IssueText> : null}
          </div>
        ) : null}

        {draft.audioMode === 'encode' ? (
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <FieldLabel label="音频编码" source={provenance['audio.codec']} />
              <ToggleGroup
                type="single"
                value={draft.audioCodec}
                onValueChange={(value) => {
                  if (value !== '') {
                    onChange({ audioCodec: value as ParamsDraft['audioCodec'] }, ['audio.codec']);
                  }
                }}
                variant="outline"
                size="sm"
                spacing={0}
                className="w-full"
                aria-label="音频编码"
              >
                {CONTAINER_AUDIO_CODECS[draft.container].map((value) => (
                  <ToggleGroupItem key={value} value={value} className="flex-1 px-2 text-meta">
                    {AUDIO_CODEC_LABEL[value]}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
            <div className="space-y-1.5">
              <FieldLabel label="音频码率" source={provenance['audio.bitrate']} />
              <div className="flex items-center gap-2">
                <Input
                  aria-label="音频码率 kbps"
                  aria-invalid={issueOf('audio.bitrate') !== undefined}
                  inputMode="decimal"
                  value={draft.audioBitrateText}
                  placeholder="自动"
                  onChange={(event) =>
                    onChange({ audioBitrateText: event.target.value }, ['audio.bitrate'])
                  }
                  className="w-28 font-mono text-meta!"
                />
                <span className="font-mono text-meta text-muted-foreground">kbps</span>
              </div>
              {issueOf('audio.bitrate') ? <IssueText>{issueOf('audio.bitrate')}</IssueText> : null}
            </div>
            <div className="space-y-1.5">
              <FieldLabel label="声道" source={provenance['audio.channels']} />
              <ToggleGroup
                type="single"
                value={draft.audioChannels}
                onValueChange={(value) => {
                  if (value !== '') {
                    onChange({ audioChannels: value as ParamsDraft['audioChannels'] }, [
                      'audio.channels',
                    ]);
                  }
                }}
                variant="outline"
                size="sm"
                spacing={0}
                className="w-full"
                aria-label="声道"
              >
                {(['source', 'mono', 'stereo'] as const).map((value) => (
                  <ToggleGroupItem key={value} value={value} className="flex-1 px-2 text-meta">
                    {AUDIO_CHANNELS_LABEL[value]}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
            <div className="space-y-1.5">
              <FieldLabel label="采样率" source={provenance['audio.sample_rate']} />
              <div className="flex items-center gap-2">
                <Input
                  aria-label="采样率 Hz"
                  aria-invalid={issueOf('audio.sample_rate') !== undefined}
                  inputMode="numeric"
                  value={draft.audioSampleRateText}
                  placeholder="跟随源"
                  onChange={(event) =>
                    onChange({ audioSampleRateText: event.target.value }, ['audio.sample_rate'])
                  }
                  className="w-28 font-mono text-meta!"
                />
                <span className="font-mono text-meta text-muted-foreground">Hz</span>
              </div>
              {issueOf('audio.sample_rate') ? (
                <IssueText>{issueOf('audio.sample_rate')}</IssueText>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>

      <div>
        <Button
          variant="outline"
          className="w-full justify-between font-normal"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((value) => !value)}
        >
          <span className="text-body-sm font-medium">高级参数</span>
          <span className="flex items-center gap-2 text-meta text-muted-foreground">
            {advancedCount > 0 ? `${advancedCount} 项已调整` : '帧率、Profile、裁剪、字幕'}
            <ChevronDown
              className={advancedOpen ? 'size-3.5 rotate-180 transition-transform' : 'size-3.5'}
            />
          </span>
        </Button>

        {advancedOpen ? (
          <div className="mt-3 grid gap-3 rounded-lg border bg-muted/30 p-4 sm:grid-cols-2 xl:grid-cols-3">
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
                onChange({ pixelFormat: value as ParamsDraft['pixelFormat'] }, [
                  'video.pixel_format',
                ])
              }
            />
            <AdvancedText
              label="Profile"
              source={provenance['video.advanced.profile']}
              value={draft.advanced.profile}
              placeholder={PROFILE_PLACEHOLDER[draft.codec]}
              invalid={issueOf('video.advanced.profile') !== undefined}
              issue={issueOf('video.advanced.profile')}
              onChange={(profile) =>
                onChange({ advanced: { profile } }, ['video.advanced.profile'])
              }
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
            <div className="space-y-1.5">
              <FieldLabel label="字幕" source={provenance.subtitles} />
              <Select
                value={draft.subtitles}
                onValueChange={(value) =>
                  onChange({ subtitles: value as ParamsDraft['subtitles'] }, ['subtitles'])
                }
              >
                <SelectTrigger aria-label="字幕" className="w-full text-meta">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">不保留</SelectItem>
                  <SelectItem value="copy" disabled={!canUseSubtitlesCopy(draft.container)}>
                    复制（仅 MKV）
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            {draft.container === 'mp4' ? (
              <div className="flex items-center gap-2 self-end pb-1.5">
                <Switch
                  id="faststart"
                  checked={draft.faststart}
                  onCheckedChange={(checked) => onChange({ faststart: checked }, ['faststart'])}
                />
                <label
                  htmlFor="faststart"
                  className="flex items-center gap-1.5 text-meta text-muted-foreground"
                >
                  faststart（网络播放）
                  <SourceBadge source={provenance.faststart} />
                </label>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function FieldBlock({
  label,
  source,
  children,
}: {
  label: string;
  source?: ParamSource;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <FieldLabel label={label} source={source} />
      {children}
    </div>
  );
}

function FieldLabel({ label, source }: { label: string; source?: ParamSource }) {
  return (
    <span className="flex items-center gap-1.5 text-meta font-medium text-muted-foreground">
      {label}
      <SourceBadge source={source} />
    </span>
  );
}

function SourceBadge({ source }: { source?: ParamSource }) {
  if (source === 'ai') {
    return (
      <Badge
        variant="outline"
        className="border-brand/35 bg-brand/10 px-1 py-0 text-2xs font-semibold text-brand"
      >
        AI
      </Badge>
    );
  }
  if (source === 'user') {
    return <span className="text-2xs font-normal text-muted-foreground">手动</span>;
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
    <div className="space-y-1.5">
      <FieldLabel label={label} source={source} />
      <Input
        aria-label={label}
        aria-invalid={invalid}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="font-mono text-meta!"
      />
      {issue ? <IssueText>{issue}</IssueText> : null}
    </div>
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
    <div className="space-y-1.5">
      <FieldLabel label={label} source={source} />
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label} className="w-full text-meta!">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([option, text]) => (
            <SelectItem key={option} value={option}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function IssueText({ children }: { children: ReactNode }) {
  return <p className="mt-1 text-meta leading-relaxed text-destructive">{children}</p>;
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

function crfDefault(codec: ParamsDraft['codec']): number {
  return QUALITY_DEFAULT[codec];
}

function crfMax(draft: ParamsDraft): number {
  return QUALITY_MAX[draft.codec];
}

function videoCodecsOf(container: ParamsContainer): ParamsDraft['codec'][] {
  return [...CONTAINER_VIDEO_CODECS[container]];
}
