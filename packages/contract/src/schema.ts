import { z } from 'zod';
import {
  COMMAND_SPECS,
  type CommandSpec,
  commandArgSchema,
  commandSpecSchema,
  GLOBAL_ARGS,
} from './command';
import { ENVELOPE_SCHEMA_VERSION, PARAMS_CONTRACT } from './constants';

export const schemaDataSchema = z.object({
  schema: z.literal(ENVELOPE_SCHEMA_VERSION),
  params_contract: z.number().int(),
  global_args: z.array(commandArgSchema),
  commands: z.array(commandSpecSchema),
});
export type SchemaData = z.infer<typeof schemaDataSchema>;

export function buildSchemaData(commandName?: string): SchemaData | null {
  const commands: readonly CommandSpec[] = (
    commandName ? COMMAND_SPECS.filter((spec) => spec.name === commandName) : COMMAND_SPECS
  ).map(withArgFlags);

  if (commandName && commands.length === 0) {
    return null;
  }

  return schemaDataSchema.parse({
    schema: ENVELOPE_SCHEMA_VERSION,
    params_contract: PARAMS_CONTRACT,
    global_args: GLOBAL_ARGS.map(withArgFlag),
    commands,
  });
}

/** Adds the exact CLI spelling so `name: params_file` is not mistaken for a flag. */
function withArgFlags(spec: CommandSpec): CommandSpec {
  return { ...spec, args: spec.args.map(withArgFlag) };
}

function withArgFlag(arg: CommandSpec['args'][number]): CommandSpec['args'][number] {
  if (arg.kind !== 'option') {
    return arg;
  }
  // A pinned spelling (`--argv`) wins; otherwise derive it from the identifier.
  const kebab = arg.flag ? arg.flag.slice(2) : arg.name.replace(/_/g, '-');
  return { ...arg, flag: arg.negated ? `--no-${kebab}` : `--${kebab}` };
}
