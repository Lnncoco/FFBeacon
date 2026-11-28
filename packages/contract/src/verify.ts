import { z } from 'zod';

export const verifyCheckNameSchema = z.enum([
  'encoder',
  'pixel_format',
  'container',
  'faststart',
  'duration',
  'bytes',
  'size_ratio',
  'target_size',
]);
export type VerifyCheckName = z.infer<typeof verifyCheckNameSchema>;

/**
 * One output check (docs/spec.md §5.2 `verify`). `pass` and `fail` are
 * evidence-backed results; `warn` reports a real observation that is not a
 * broken output (size above the source, a missed size target);
 * `not_applicable` means the check had no evidence — absent evidence is never
 * turned into a pass.
 */
export const verifySeveritySchema = z.enum(['pass', 'warn', 'fail', 'not_applicable']);
export type VerifySeverity = z.infer<typeof verifySeveritySchema>;

export const verifyCheckSchema = z.strictObject({
  name: verifyCheckNameSchema,
  severity: verifySeveritySchema,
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
  /** False only when a check is `fail`; warnings never fail the verification. */
  passed: z.boolean(),
  checks: z.array(verifyCheckSchema),
});
export type VerifyData = z.infer<typeof verifyDataSchema>;
