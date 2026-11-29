import { z } from 'zod';
import { expandedParamsSchema } from './params';

/**
 * `suggest` (docs/spec.md §5.2). Candidates come from the §4.7 source-feature
 * table plus the doctor encoder matrix — no AI, no task rows. `SUGGEST_VERSION`
 * rides along in `compile_meta` so `trial --auto` dedupe only reuses rows
 * built by the same estimator revision.
 */
export const SUGGEST_VERSION = 2;

export const suggestTierNameSchema = z.enum(['quality', 'balanced', 'small']);
export type SuggestTierName = z.infer<typeof suggestTierNameSchema>;

/**
 * Controlled reason vocabulary (docs/spec.md §5.2): the UI maps these to
 * Chinese, while `reason` keeps the English sentence for AI and debugging.
 * Adding or changing a code requires a `SUGGEST_VERSION` bump.
 */
export const suggestReasonCodeSchema = z.enum([
  'crf_quality',
  'balanced_default',
  'size_tradeoff',
  'target_size',
]);
export type SuggestReasonCode = z.infer<typeof suggestReasonCodeSchema>;

export const suggestTierSchema = z.strictObject({
  tier: suggestTierNameSchema,
  /** Complete expanded params, ready for trial/render as-is. */
  params: expandedParamsSchema,
  /** Estimated output size in MB; null when the source duration is unknown. */
  estimated_output_mb: z.number().nullable(),
  /** Estimated encode seconds; null when no speed model applies. */
  estimated_seconds: z.number().nullable(),
  reason_code: suggestReasonCodeSchema,
  reason: z.string().min(1),
});
export type SuggestTier = z.infer<typeof suggestTierSchema>;

export const suggestRequestSchema = z
  .strictObject({
    media_id: z.string().min(1).max(64).optional(),
    source: z.string().min(1).max(4096).optional(),
    /** Switches the tiers to size-driven two-pass candidates (§4.5). */
    target_size_mb: z.number().min(1).max(102_400).nullable().optional(),
    /** Anchors the quality ladder on an existing preset instead of defaults. */
    preset: z.string().min(1).max(128).optional(),
  })
  .superRefine((value, ctx) => {
    const sources = [value.media_id, value.source].filter((item) => item !== undefined);
    if (sources.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'exactly one of media_id or source is required',
        path: ['media_id'],
      });
    }
  });
export type SuggestRequest = z.infer<typeof suggestRequestSchema>;
/** What a caller may send; `target_size_mb` and `preset` are optional. */
export type SuggestRequestInput = z.input<typeof suggestRequestSchema>;

export const suggestDataSchema = z.strictObject({
  media_id: z.string().min(1),
  /** Every size and time figure is an approximation, always. */
  estimated: z.literal(true),
  suggest_version: z.number().int(),
  target_size_mb: z.number().nullable(),
  tiers: z.array(suggestTierSchema).min(2).max(3),
});
export type SuggestData = z.infer<typeof suggestDataSchema>;
