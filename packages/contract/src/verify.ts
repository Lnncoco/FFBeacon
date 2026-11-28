import { z } from 'zod';

export const verifyCheckNameSchema = z.enum([
  'encoder',
  'pixel_format',
  'container',
  'faststart',
  'duration',
  'bytes',
  'size_ratio',
]);
export type VerifyCheckName = z.infer<typeof verifyCheckNameSchema>;

/**
 * One output check. `ok` is null when the check could not be applied (unknown
 * source duration, mkv faststart): absent evidence is never turned into a pass.
 */
export const verifyCheckSchema = z.strictObject({
  name: verifyCheckNameSchema,
  ok: z.boolean().nullable(),
  expected: z.string().nullable(),
  actual: z.string().nullable(),
});
export type VerifyCheck = z.infer<typeof verifyCheckSchema>;

/** `verify` payload: read-only checks against a done task's output file. */
export const verifyDataSchema = z.strictObject({
  task_id: z.string().min(1),
  output_path: z.string().min(1),
  file_bytes: z.number().int().nonnegative().nullable(),
  source_bytes: z.number().int().nonnegative().nullable(),
  size_ratio: z.number().nullable(),
  passed: z.boolean(),
  checks: z.array(verifyCheckSchema),
});
export type VerifyData = z.infer<typeof verifyDataSchema>;
