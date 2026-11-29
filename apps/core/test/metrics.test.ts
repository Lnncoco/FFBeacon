import { describe, expect, test } from 'bun:test';
import { DEFAULT_PARAMS, taskMetricsSchema } from '@ffbeacon/contract';
import {
  buildMeasureArgv,
  measureContextFromStored,
  measureContextOf,
  metricsJsonOf,
  parseMeasurement,
} from '../src/server/service/metrics';

const CONTEXT = measureContextOf(DEFAULT_PARAMS, []);

describe('measurement context', () => {
  test('captures the comparison chain and the trim window', () => {
    expect(CONTEXT).toEqual({
      version: 1,
      sample_ranges: [{ start_ms: 0, end_ms: null }],
      reference_chain: 'format=yuv420p',
    });

    const trimmed = measureContextOf(
      {
        video: { pixel_format: 'yuv420p10le' },
        trim: { start_ms: 500, end_ms: 2_000 },
      },
      ['fps=30'],
    );
    expect(trimmed.reference_chain).toBe('fps=30,format=yuv420p10le');
    expect(trimmed.sample_ranges).toEqual([{ start_ms: 500, end_ms: 2_000 }]);
  });

  test('rebuilds the context from stored params and compile meta', () => {
    const paramsJson = JSON.stringify({
      video: { pixel_format: 'yuv420p' },
      trim: { start_ms: 250, end_ms: 1_000 },
    });
    const metaJson = JSON.stringify({ compiled: { filters: ['fps=25'] } });
    expect(measureContextFromStored(paramsJson, metaJson)).toEqual({
      version: 1,
      sample_ranges: [{ start_ms: 250, end_ms: 1_000 }],
      reference_chain: 'fps=25,format=yuv420p',
    });

    expect(measureContextFromStored('{}', metaJson)).toBeNull();
    expect(measureContextFromStored(paramsJson, '{"duration_ms":1000}')).toBeNull();
    expect(measureContextFromStored(null, null)).toBeNull();
  });
});

describe('measurement argv', () => {
  test('maps the source to the trim window and caps the comparison', () => {
    const context = measureContextOf(
      { video: { pixel_format: 'yuv420p' }, trim: { start_ms: 500, end_ms: 1_500 } },
      ['scale=640:-2'],
    );
    const argv = buildMeasureArgv({
      sourcePath: 'D:/in.mp4',
      outputPath: 'D:/out.mp4',
      context,
    });

    expect(argv.slice(0, 2)).toEqual(['-hide_banner', '-nostdin']);
    // `-ss` only seeks the reference input; `-t` then caps the output side.
    expect(argv.indexOf('-ss')).toBeLessThan(argv.indexOf('-i'));
    const secondInput = argv.indexOf('-i', argv.indexOf('-i') + 1);
    expect(argv.indexOf('-t')).toBeGreaterThan(secondInput);
    expect(argv.slice(argv.indexOf('-ss'), argv.indexOf('-ss') + 2)).toEqual(['-ss', '0.5']);
    expect(argv.slice(argv.indexOf('-t'), argv.indexOf('-t') + 2)).toEqual(['-t', '1']);

    const graph = argv[argv.indexOf('-filter_complex') + 1] as string;
    expect(graph).toContain('[0:v]scale=640:-2,format=yuv420p');
    expect(graph).toContain('[1:v]scale=640:-2,format=yuv420p');
    expect(graph).toContain('ssim');
    expect(graph).toContain('psnr');
    expect(argv.slice(-3)).toEqual(['-f', 'null', '-']);
  });

  test('leaves full-length sources untrimmed', () => {
    const argv = buildMeasureArgv({
      sourcePath: 'D:/in.mp4',
      outputPath: 'D:/out.mp4',
      context: CONTEXT,
    });
    expect(argv).not.toContain('-ss');
    expect(argv).not.toContain('-t');
  });
});

describe('measurement output', () => {
  test('parses the SSIM All and PSNR average lines', () => {
    const stderr = [
      '[Parsed_psnr_7 @ 00000193] PSNR y:51.001173 u:49.273526 v:49.110534 average:50.310640 min:47.459074 max:51.728872',
      '[Parsed_ssim_6 @ 00000193] SSIM Y:0.996799 (24.947073) U:0.997680 (26.345708) V:0.998097 (27.204751) All:0.997162 (25.470062)',
    ].join('\n');
    expect(parseMeasurement(stderr)).toEqual({ ssim: 0.997162, psnr: 50.31064 });
  });

  test('treats infinite PSNR and missing lines as null', () => {
    expect(parseMeasurement('PSNR average:inf min:inf')).toEqual({ ssim: null, psnr: null });
    expect(parseMeasurement('nothing useful')).toEqual({ ssim: null, psnr: null });
  });

  test('writes a contract-valid metrics payload with bitrate', () => {
    const metrics = taskMetricsSchema.parse(
      JSON.parse(
        metricsJsonOf({
          outputBytes: 1_000_000,
          durationMs: 10_000,
          ssim: 0.99,
          psnr: 42,
          targetHit: null,
          context: CONTEXT,
          measuredAt: '2026-11-23T00:00:00.000Z',
        }),
      ),
    );
    expect(metrics).toEqual({
      output_bytes: 1_000_000,
      bitrate_kbps: 800,
      ssim: 0.99,
      psnr: 42,
      reference: { measure_ctx: CONTEXT },
      target_hit: null,
      measured_at: '2026-11-23T00:00:00.000Z',
    });
  });

  test('records the failure reason instead of invented numbers', () => {
    const metrics = taskMetricsSchema.parse(
      JSON.parse(
        metricsJsonOf({
          outputBytes: 10,
          durationMs: 1_000,
          ssim: null,
          psnr: null,
          targetHit: null,
          context: CONTEXT,
          measuredAt: null,
          reason: 'measure_failed',
        }),
      ),
    );
    expect(metrics.ssim).toBeNull();
    expect(metrics.psnr).toBeNull();
    expect(metrics.measured_at).toBeNull();
    expect(metrics.reference).toMatchObject({ reason: 'measure_failed' });
  });
});
