import { z } from 'zod';

/**
 * `inspect` (docs/spec.md §5.2): a read-only deep view of a file's raw
 * ffprobe fields. Unlike `probe` nothing is normalized and the `media` table
 * is never written. Sections map to ffprobe's `-show_*` switches; `hdr`
 * summarizes the color/side-data fields that decide tonemapping.
 */
export const inspectSectionSchema = z.enum(['streams', 'format', 'chapters', 'hdr']);
export type InspectSection = z.infer<typeof inspectSectionSchema>;

export const inspectRequestSchema = z
  .strictObject({
    path: z.string().min(1).max(4096),
    section: z.array(inspectSectionSchema).max(4).default([]),
    /** Re-probe even when the path/mtime cache has an entry. */
    refresh: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    if (value.path !== value.path.trim()) {
      ctx.addIssue({ code: 'custom', message: 'path must not be padded', path: ['path'] });
    }
  });
export type InspectRequest = z.infer<typeof inspectRequestSchema>;
/** What a caller may send; `section` defaults to every section. */
export type InspectRequestInput = z.input<typeof inspectRequestSchema>;

/** Raw ffprobe output: field names are ffprobe's own, not ours. */
const rawJsonSchema = z.looseObject({});

export const inspectDataSchema = z.strictObject({
  path: z.string().min(1),
  /** The sections actually present; a requested section ffprobe cannot
   * answer (e.g. no chapters) is simply missing, never an error. */
  sections: z.partialRecord(inspectSectionSchema, rawJsonSchema),
});
export type InspectData = z.infer<typeof inspectDataSchema>;
