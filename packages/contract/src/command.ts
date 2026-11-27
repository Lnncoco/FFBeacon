import { z } from 'zod';
import {
  API_INFO_PATH,
  API_PRESETS_PATH,
  API_PROBE_PATH,
  API_RENDER_PATH,
  API_TASK_CANCEL_PATH,
  API_TASK_LOG_PATH,
  API_TASK_PATH,
  API_TASKS_PATH,
  API_TRIAL_PATH,
} from './constants';

export const commandArgValueSchema = z.enum(['string', 'integer', 'boolean', 'json']);
export type CommandArgValue = z.infer<typeof commandArgValueSchema>;

/**
 * One CLI argument. The same object generates the commander flag, the help
 * text and the machine-readable `schema` entry.
 */
export const commandArgSchema = z
  .strictObject({
    name: z.string().regex(/^[a-z][a-z0-9_]*$/, 'argument names are lower_snake_case'),
    kind: z.enum(['option', 'argument', 'rest']),
    value: commandArgValueSchema,
    short: z
      .string()
      .regex(/^[a-zA-Z]$/)
      .optional(),
    description: z.string().min(1),
    required: z.boolean().default(false),
    default: z.unknown().optional(),
    placeholder: z.string().optional(),
    choices: z.array(z.string().min(1)).min(1).optional(),
    /** true renders the flag as `--no-<name>` with a default of true. */
    negated: z.boolean().default(false),
    repeatable: z.boolean().default(false),
    /**
     * Exact CLI spelling for options, e.g. `--params-file`. Snake_case names
     * are identifiers; the flag is what an agent must type.
     */
    flag: z
      .string()
      .regex(/^--[a-z][a-z0-9-]*$/)
      .optional(),
  })
  .refine((arg) => !(arg.negated && arg.value !== 'boolean'), {
    message: 'only boolean options may be negated',
    path: ['negated'],
  });
export type CommandArg = z.infer<typeof commandArgSchema>;

export const restRouteSchema = z.strictObject({
  method: z.enum(['GET', 'POST', 'PATCH', 'DELETE']),
  path: z.string().startsWith('/api/'),
  human_only: z.boolean().default(false),
  token_only: z.boolean().default(false),
});
export type RestRoute = z.infer<typeof restRouteSchema>;

/**
 * Single source for CLI parsing, help, `schema` output and the REST surface
 * (interface.md §5). Every command carries its permission metadata so agents
 * can reason about an action before calling it.
 */
export const commandSpecSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]*$/),
  summary: z.string().min(1),
  writes: z.boolean(),
  executes: z.boolean(),
  requires_confirmation: z.boolean(),
  human_only: z.boolean(),
  dangerous: z.boolean(),
  token_only: z.boolean().default(false),
  args: z.array(commandArgSchema),
  rest: z.array(restRouteSchema),
});
export type CommandSpec = z.infer<typeof commandSpecSchema>;

export const GLOBAL_ARGS: readonly CommandArg[] = [
  commandArgSchema.parse({
    name: 'json',
    kind: 'option',
    value: 'boolean',
    description: 'Force JSON output even on a TTY. Non-TTY output is JSON by default.',
    default: false,
  }),
];

/**
 * Phase 0 registry. Only commands that are actually implemented appear here;
 * the list grows one entry at a time as the service grows.
 */
export const COMMAND_SPECS: readonly CommandSpec[] = z.array(commandSpecSchema).parse([
  {
    name: 'serve',
    summary: 'Start the local service (single instance, loopback only).',
    writes: false,
    executes: false,
    requires_confirmation: false,
    human_only: false,
    dangerous: false,
    token_only: false,
    args: [
      {
        name: 'port',
        kind: 'option',
        value: 'integer',
        placeholder: 'port',
        description:
          'Bind this port explicitly. Defaults to the configured port (7701); an occupied explicit port fails with port_in_use.',
        required: false,
      },
      {
        name: 'open',
        kind: 'option',
        value: 'boolean',
        description: 'Stop the service from opening the default browser after it starts listening.',
        default: true,
        negated: true,
      },
      {
        name: 'portable',
        kind: 'option',
        value: 'boolean',
        description: 'Store data in ./data next to the executable instead of LOCALAPPDATA.',
        default: false,
      },
    ],
    rest: [],
  },
  {
    name: 'info',
    summary: 'Report version, service state, ffmpeg and task counts.',
    writes: false,
    executes: false,
    requires_confirmation: false,
    human_only: false,
    dangerous: false,
    token_only: false,
    args: [],
    rest: [{ method: 'GET', path: API_INFO_PATH }],
  },
  {
    name: 'schema',
    summary: 'Print the machine-readable command contract.',
    writes: false,
    executes: false,
    requires_confirmation: false,
    human_only: false,
    dangerous: false,
    token_only: false,
    args: [
      {
        name: 'command',
        kind: 'option',
        value: 'string',
        placeholder: 'name',
        description: 'Restrict the output to one command.',
        required: false,
      },
    ],
    rest: [],
  },
  {
    name: 'probe',
    summary: 'Read media facts for a source file and cache them by fingerprint.',
    writes: true,
    executes: false,
    requires_confirmation: false,
    human_only: false,
    dangerous: false,
    token_only: false,
    args: [
      {
        name: 'path',
        kind: 'argument',
        value: 'string',
        required: true,
        placeholder: 'path',
        description: 'Absolute path to the source video.',
      },
      {
        name: 'refresh',
        kind: 'option',
        value: 'boolean',
        description:
          'Re-run ffprobe and recompute the fingerprint even when path+size+mtime match.',
        default: false,
      },
    ],
    rest: [{ method: 'POST', path: API_PROBE_PATH }],
  },
  {
    name: 'status',
    summary: 'List tasks as compact TaskSummary rows, filterable and incremental.',
    writes: false,
    executes: false,
    requires_confirmation: false,
    human_only: false,
    dangerous: false,
    token_only: false,
    args: [
      {
        name: 'group',
        kind: 'option',
        value: 'string',
        placeholder: 'group_id',
        description: 'Only rows from one comparison group.',
        required: false,
      },
      {
        name: 'ids',
        kind: 'option',
        value: 'string',
        placeholder: 'a,b',
        description: 'Only the listed task ids (comma separated).',
        required: false,
      },
      {
        name: 'kind',
        kind: 'option',
        value: 'string',
        placeholder: 'trial|render',
        description: 'Only one task kind.',
        choices: ['trial', 'render'],
        required: false,
      },
      {
        name: 'since',
        kind: 'option',
        value: 'integer',
        placeholder: 'seq',
        description: 'Only rows with seq greater than this value. Feed next_seq back in.',
        required: false,
      },
      {
        name: 'limit',
        kind: 'option',
        value: 'integer',
        placeholder: 'n',
        description: 'Page size (default 200).',
        default: 200,
        required: false,
      },
    ],
    rest: [{ method: 'GET', path: API_TASKS_PATH }],
  },
  {
    name: 'show',
    summary: 'Print the full TaskDetail for one task.',
    writes: false,
    executes: false,
    requires_confirmation: false,
    human_only: false,
    dangerous: false,
    token_only: false,
    args: [
      {
        name: 'id',
        kind: 'argument',
        value: 'string',
        required: true,
        placeholder: 'id',
        description: 'Task id from status or a create command.',
      },
    ],
    rest: [{ method: 'GET', path: API_TASK_PATH }],
  },
  {
    name: 'presets',
    summary: 'List saved presets, including the seed presets.',
    writes: false,
    executes: false,
    requires_confirmation: false,
    human_only: false,
    dangerous: false,
    token_only: false,
    args: [],
    rest: [{ method: 'GET', path: API_PRESETS_PATH }],
  },
  {
    name: 'trial',
    summary: 'Create trial encodes (batch, queued immediately, temporary output).',
    writes: true,
    executes: true,
    requires_confirmation: false,
    human_only: false,
    dangerous: false,
    token_only: false,
    args: [
      {
        name: 'media',
        kind: 'option',
        value: 'string',
        placeholder: 'id',
        description: 'Media id from a previous probe. Mutually exclusive with --source.',
        required: false,
      },
      {
        name: 'source',
        kind: 'option',
        value: 'string',
        placeholder: 'path',
        description: 'Source file; the server probes it synchronously first.',
        required: false,
      },
      {
        name: 'params',
        kind: 'option',
        value: 'json',
        placeholder: 'json',
        description: 'Inline params object or array (see schema --command trial).',
        required: false,
      },
      {
        name: 'params_file',
        kind: 'option',
        value: 'string',
        placeholder: 'path',
        description: 'Read params JSON from a file (UTF-8, BOM tolerated, max 1 MiB).',
        required: false,
      },
      {
        name: 'preset',
        kind: 'option',
        value: 'string',
        placeholder: 'name',
        description: 'Expand a saved preset into params. Mutually exclusive with --params.',
        required: false,
      },
      {
        name: 'group',
        kind: 'option',
        value: 'string',
        placeholder: 'group_id',
        description: 'Comparison group shared by the batch; generated when omitted.',
        required: false,
      },
      {
        name: 'dedupe',
        kind: 'option',
        value: 'boolean',
        description: 'Reuse an identical done trial that already has metrics.',
        default: true,
        negated: true,
      },
      {
        name: 'as',
        kind: 'option',
        value: 'string',
        placeholder: 'client',
        description: 'Audit identity recorded in created_by (user, cli or mcp:<client>).',
        required: false,
      },
    ],
    rest: [{ method: 'POST', path: API_TRIAL_PATH }],
  },
  {
    name: 'render',
    summary: 'Create a render draft for human review; nothing runs until it is confirmed.',
    writes: true,
    executes: false,
    requires_confirmation: true,
    human_only: false,
    dangerous: false,
    token_only: false,
    args: [
      {
        name: 'media',
        kind: 'option',
        value: 'string',
        placeholder: 'id',
        description: 'Media id from a previous probe. Mutually exclusive with the other sources.',
        required: false,
      },
      {
        name: 'source',
        kind: 'option',
        value: 'string',
        placeholder: 'path',
        description: 'Source file; the server probes it synchronously first.',
        required: false,
      },
      {
        name: 'from_trial',
        kind: 'option',
        value: 'string',
        placeholder: 'id',
        flag: '--from-trial',
        description:
          'Derive media, params and group from a done trial. Mutually exclusive with media, source, params, params-file and preset.',
        required: false,
      },
      {
        name: 'params',
        kind: 'option',
        value: 'json',
        placeholder: 'json',
        description: 'Inline params object (single, not an array).',
        required: false,
      },
      {
        name: 'params_file',
        kind: 'option',
        value: 'string',
        placeholder: 'path',
        description: 'Read params JSON from a file (UTF-8, BOM tolerated, max 1 MiB).',
        required: false,
      },
      {
        name: 'preset',
        kind: 'option',
        value: 'string',
        placeholder: 'name',
        description: 'Expand a saved preset into params. Mutually exclusive with --params.',
        required: false,
      },
      {
        name: 'output',
        kind: 'option',
        value: 'string',
        placeholder: 'path',
        description:
          'Absolute output path. Defaults to <stem>.ffbeacon.<ext> next to the source, with -2/-3 on collision.',
        required: false,
      },
      {
        name: 'group',
        kind: 'option',
        value: 'string',
        placeholder: 'group_id',
        description: 'Comparison group; copied from the trial with --from-trial.',
        required: false,
      },
      {
        name: 'overwrite',
        kind: 'option',
        value: 'boolean',
        description: 'Allow replacing an existing output file that is not the source.',
        default: false,
      },
      {
        name: 'as',
        kind: 'option',
        value: 'string',
        placeholder: 'client',
        description: 'Audit identity recorded in created_by (user, cli or mcp:<client>).',
        required: false,
      },
    ],
    rest: [{ method: 'POST', path: API_RENDER_PATH }],
  },
  {
    name: 'cancel',
    summary: 'Cancel queued or running tasks and remove their partial output.',
    writes: true,
    executes: false,
    requires_confirmation: false,
    human_only: false,
    dangerous: false,
    token_only: false,
    args: [
      {
        name: 'id',
        kind: 'rest',
        value: 'string',
        required: true,
        placeholder: 'id',
        description: 'One or more task ids.',
      },
    ],
    rest: [{ method: 'POST', path: API_TASK_CANCEL_PATH }],
  },
  {
    name: 'log',
    summary: 'Read the merged task log by cursor.',
    writes: false,
    executes: false,
    requires_confirmation: false,
    human_only: false,
    dangerous: false,
    token_only: false,
    args: [
      {
        name: 'id',
        kind: 'argument',
        value: 'string',
        required: true,
        placeholder: 'id',
        description: 'Task id.',
      },
      {
        name: 'tail',
        kind: 'option',
        value: 'integer',
        placeholder: 'n',
        description: 'Return the last n lines when no cursor is given (default 50).',
        default: 50,
        required: false,
      },
      {
        name: 'cursor',
        kind: 'option',
        value: 'string',
        placeholder: 'opaque',
        description: 'Resume after the position returned by a previous call.',
        required: false,
      },
    ],
    rest: [{ method: 'GET', path: API_TASK_LOG_PATH }],
  },
]);

export function getCommandSpec(name: string): CommandSpec | undefined {
  return COMMAND_SPECS.find((spec) => spec.name === name);
}
