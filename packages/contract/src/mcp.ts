import { z } from 'zod';

/**
 * The MCP tool surface (docs/plan.md M5). Names mirror CLI commands so one
 * vocabulary serves CLI, REST and MCP; schemas are coarse on purpose. Every
 * entry is read-only or creates work that still needs a human confirmation —
 * confirm/reject/pin/settings/install are deliberately absent.
 */
export const mcpToolSpecSchema = z.strictObject({
  name: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  /** JSON Schema for the tool input (draft-07 subset). */
  inputSchema: z.record(z.string(), z.unknown()),
  /** True when the call writes task rows or cancels work. */
  writes: z.boolean(),
});
export type McpToolSpec = z.infer<typeof mcpToolSpecSchema>;

const MEDIA_OR_SOURCE = {
  media_id: { type: 'string', description: 'Probed media id.' },
  source: { type: 'string', description: 'Absolute path to a video file.' },
} as const;

export const MCP_TOOL_SPECS: readonly McpToolSpec[] = z.array(mcpToolSpecSchema).parse([
  {
    name: 'probe',
    title: 'Probe a source file',
    description:
      'Read objective facts (duration, geometry, HDR, codecs) for an absolute path. Returns a media_id used by trial/suggest.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to a video file.' },
        refresh: { type: 'boolean', description: 'Ignore the cache and re-probe.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    writes: false,
  },
  {
    name: 'doctor',
    title: 'Check local ffmpeg capability',
    description:
      'Report the verified encoder/filter snapshot for the local ffmpeg. Errors as ffmpeg_missing when unavailable.',
    inputSchema: {
      type: 'object',
      properties: {
        refresh: { type: 'boolean', description: 'Re-run the single-frame verification.' },
      },
      additionalProperties: false,
    },
    writes: false,
  },
  {
    name: 'suggest',
    title: 'Suggest encoding tiers',
    description:
      'Two or three coarse candidates (quality/balanced/small) with estimated size and time. No rows are created.',
    inputSchema: {
      type: 'object',
      properties: {
        ...MEDIA_OR_SOURCE,
        target_size_mb: { type: 'number', description: 'Switch to size-driven two-pass tiers.' },
        preset: { type: 'string', description: 'Anchor the ladder on a saved preset name.' },
      },
      additionalProperties: false,
    },
    writes: false,
  },
  {
    name: 'trial',
    title: 'Create trial encodes',
    description:
      'Queue trial encodes (temporary artifacts, no human confirmation needed). Long work returns task ids; poll with status/show/wait.',
    inputSchema: {
      type: 'object',
      properties: {
        ...MEDIA_OR_SOURCE,
        params: {
          description: 'One params object, or a non-empty array for a batch.',
          anyOf: [
            { type: 'object' },
            { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object' } },
          ],
        },
        preset: { type: 'string' },
        auto: { type: 'boolean', description: 'Let suggest pick 2-3 tiers.' },
        group: { type: 'string' },
        dedupe: {
          type: 'boolean',
          description: 'Reuse an identical finished trial (default true).',
        },
        metrics: { type: 'boolean', description: 'Measure SSIM/PSNR after encoding.' },
      },
      additionalProperties: false,
    },
    writes: true,
  },
  {
    name: 'status',
    title: 'List tasks',
    description: 'Task summaries (no paths or parameters), newest page at the end.',
    inputSchema: {
      type: 'object',
      properties: {
        group: { type: 'string' },
        kind: { type: 'string', enum: ['trial', 'render'] },
        since: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 1000 },
      },
      additionalProperties: false,
    },
    writes: false,
  },
  {
    name: 'show',
    title: 'Show one task',
    description: 'Full task detail: params, compiled plan, argv, metrics, warnings, log tail.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
    writes: false,
  },
  {
    name: 'log',
    title: 'Read a task log',
    description: 'Paged task log with a cursor; `tail` returns the end of the file.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        tail: { type: 'integer', minimum: 1 },
        cursor: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    writes: false,
  },
  {
    name: 'verify',
    title: 'Verify a finished output',
    description: 'Re-probe the output and compare it with the plan and source facts.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
    writes: false,
  },
  {
    name: 'render',
    title: 'Create a render draft',
    description:
      'Create a delivery draft. It never runs: a human must confirm it in the FFBeacon UI (models cannot confirm).',
    inputSchema: {
      type: 'object',
      properties: {
        ...MEDIA_OR_SOURCE,
        from_trial: { type: 'string', description: 'Derive from a done trial id.' },
        params: { type: 'object' },
        preset: { type: 'string' },
        output: { type: 'string', description: 'Absolute output path.' },
        overwrite: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    writes: true,
  },
  {
    name: 'cancel',
    title: 'Cancel tasks',
    description: 'Cancel queued/running tasks by id (including ones another client started).',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', minItems: 1, items: { type: 'string' } },
      },
      required: ['ids'],
      additionalProperties: false,
    },
    writes: true,
  },
  {
    name: 'schema',
    title: 'Machine-readable command schema',
    description: 'Command specs shared with the CLI (`ffbeacon schema`), for discovering fields.',
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' } },
      additionalProperties: false,
    },
    writes: false,
  },
]);

export const MCP_TOOL_NAMES: readonly string[] = MCP_TOOL_SPECS.map((spec) => spec.name);
