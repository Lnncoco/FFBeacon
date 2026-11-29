import { describe, expect, test } from 'bun:test';
import { INITIAL_DRAFT, type ParamsDraft, validateDraft } from '../src/lib/paramsDraft';

function draft(overrides: Partial<ParamsDraft> = {}): ParamsDraft {
  return {
    ...INITIAL_DRAFT,
    mode: 'quality',
    codec: 'h264',
    qualityText: '23',
    ...overrides,
    advanced: { ...INITIAL_DRAFT.advanced, ...overrides.advanced },
  };
}

function messages(value: ParamsDraft): string[] {
  return validateDraft(value).map((issue) => issue.message);
}

describe('draft validation uses one policy source', () => {
  test('text fields report parse failures before policy', () => {
    expect(messages(draft({ qualityText: '' }))).toContain('CRF 需为整数');
    expect(messages(draft({ mode: 'bitrate', bitrateText: '' }))).toContain('请填写目标码率');
    expect(messages(draft({ mode: 'target', targetSizeText: 'abc' }))).toContain(
      '目标体积需为数字（MB）',
    );
    expect(messages(draft({ fpsText: 'x' }))).toContain('帧率需为数字');
    expect(messages(draft({ advanced: { ...INITIAL_DRAFT.advanced, gopText: '1.5' } }))).toContain(
      'GOP 需为整数',
    );
  });

  test('codec bounds come from the contract with concrete values', () => {
    const quality = messages(draft({ qualityText: '60' }));
    expect(quality.some((line) => line.includes('51') && line.includes('H.264'))).toBe(true);

    const bitrate = messages(draft({ mode: 'bitrate', bitrateText: '0.5' }));
    expect(bitrate.some((line) => line.includes('≥ 1 kbps'))).toBe(true);
  });

  test('compatibility and profile lists come from contract data', () => {
    const tune = messages(
      draft({
        codec: 'av1',
        qualityText: '30',
        advanced: { ...INITIAL_DRAFT.advanced, tune: 'film' },
      }),
    );
    expect(tune.some((line) => line.includes('Tune 仅支持 H.264 / H.265'))).toBe(true);

    const profile = messages(draft({ advanced: { ...INITIAL_DRAFT.advanced, profile: 'main10' } }));
    expect(profile.some((line) => line.includes('H.264 可用') && line.includes('high'))).toBe(true);
  });

  test('trim order is a policy rule, not a UI rule', () => {
    const issues = messages(draft({ trimStartText: '5', trimEndText: '3' }));
    expect(issues.some((line) => line.includes('结束时间需晚于开始时间'))).toBe(true);
  });

  test('copy mode ignores hidden advanced fields', () => {
    const issues = validateDraft(
      draft({
        mode: 'copy',
        advanced: { ...INITIAL_DRAFT.advanced, profile: 'main10', tune: 'film' },
      }),
    );
    expect(issues).toEqual([]);
  });
});
