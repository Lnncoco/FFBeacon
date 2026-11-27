import { z } from 'zod';
import { ENVELOPE_SCHEMA_VERSION } from './constants';
import { type ErrorInfo, errorInfoSchema } from './error';

export const warningSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
});
export type Warning = z.infer<typeof warningSchema>;

export interface Envelope<T> {
  schema: typeof ENVELOPE_SCHEMA_VERSION;
  ok: boolean;
  data: T | null;
  warnings: Warning[];
  error: ErrorInfo | null;
}

/**
 * Envelope validator for a known data shape. Keeps the `ok` / `data` / `error`
 * invariants in one place so CLI, REST and tests cannot drift.
 */
export function envelopeSchema<T extends z.ZodType>(dataSchema: T) {
  return z
    .object({
      schema: z.literal(ENVELOPE_SCHEMA_VERSION),
      ok: z.boolean(),
      data: dataSchema.nullable(),
      warnings: z.array(warningSchema),
      error: errorInfoSchema.nullable(),
    })
    .superRefine((value, ctx) => {
      if (value.ok && value.error !== null) {
        ctx.addIssue({
          code: 'custom',
          message: 'successful envelope must not carry an error',
          path: ['error'],
        });
      }
      if (!value.ok && value.error === null) {
        ctx.addIssue({
          code: 'custom',
          message: 'failed envelope must carry an error',
          path: ['error'],
        });
      }
      const data = (value as { data?: unknown }).data;
      if (!value.ok && data !== null) {
        ctx.addIssue({
          code: 'custom',
          message: 'failed envelope must not carry data',
          path: ['data'],
        });
      }
    });
}

/** Envelope with an opaque payload; used when only the outer shape matters. */
export const genericEnvelopeSchema = envelopeSchema(z.unknown());

export function okEnvelope<T>(data: T, warnings: Warning[] = []): Envelope<T> {
  return {
    schema: ENVELOPE_SCHEMA_VERSION,
    ok: true,
    data,
    warnings,
    error: null,
  };
}

export function errorEnvelope<T = never>(error: ErrorInfo, warnings: Warning[] = []): Envelope<T> {
  return {
    schema: ENVELOPE_SCHEMA_VERSION,
    ok: false,
    data: null,
    warnings,
    error,
  };
}
