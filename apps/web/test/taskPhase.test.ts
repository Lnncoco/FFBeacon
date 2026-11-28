import { describe, expect, test } from 'bun:test';
import { isFinishingPhase, phaseLabel } from '../src/lib/taskPhase';

describe('task phase labels', () => {
  test('maps every phase to readable text', () => {
    expect(phaseLabel('probing')).toBe('探测中');
    expect(phaseLabel('encoding')).toBe('编码中');
    expect(phaseLabel('muxing')).toBe('收尾：写入索引');
    expect(phaseLabel('finalizing')).toBe('收尾：校验产物');
    expect(phaseLabel('verifying')).toBe('收尾：测量画质');
    expect(phaseLabel(null)).toBeNull();
  });

  test('only late phases count as finishing', () => {
    expect(isFinishingPhase('muxing')).toBe(true);
    expect(isFinishingPhase('finalizing')).toBe(true);
    expect(isFinishingPhase('verifying')).toBe(true);
    expect(isFinishingPhase('encoding')).toBe(false);
    expect(isFinishingPhase(null)).toBe(false);
  });
});
