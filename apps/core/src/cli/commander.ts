import { APP_VERSION, COMMAND_SPECS, type CommandArg, GLOBAL_ARGS } from '@ffbeacon/contract';
import { Command, InvalidArgumentError, Option } from 'commander';
import { AppError } from '../server/errors';
import { isJsonOutput, logError, writeJsonError } from '../stdio';
import { type CommandAction, type CommandInvocation, fail } from './actions';

/**
 * Builds the commander program from the same CommandSpec registry that feeds
 * `schema`. Adding a flag means editing the contract once.
 */
export function buildProgram(actions: Record<string, CommandAction>): Command {
  const program = new Command();
  program
    .name('ffbeacon')
    .description('Local, AI-first FFmpeg control tower.')
    .version(APP_VERSION, '-v, --version', 'Print the FFBeacon version.')
    .showHelpAfterError('(run with --help for usage)')
    .showSuggestionAfterError(true)
    // The default `serve` action suppresses commander's lazily added help
    // command, so register it explicitly: `ffbeacon help [command]` exits 0.
    .helpCommand('help [command]', 'Display help for a command.')
    // Parse failures must reach `main`, which turns them into the unified
    // error envelope instead of commander's own exit path.
    .exitOverride();

  for (const arg of GLOBAL_ARGS) {
    addArgument(program, arg);
  }

  for (const spec of COMMAND_SPECS) {
    const command = program
      .command(spec.name)
      .description(spec.summary)
      .allowExcessArguments(false);

    for (const arg of spec.args) {
      addArgument(command, arg);
    }

    command.action(async (...actionArgs: unknown[]) => {
      const positional = actionArgs.slice(0, Math.max(0, actionArgs.length - 1));
      await runAction(actions[spec.name], {
        options: command.opts(),
        args: positional,
        json: Boolean(program.opts().json),
      });
    });
  }

  return program;
}

export async function runAction(
  action: CommandAction | undefined,
  invocation: CommandInvocation,
): Promise<void> {
  if (!action) {
    process.exitCode = fail(
      {
        code: 'parameter_invalid',
        message: 'The command has no handler in this build.',
        hint: 'Run `ffbeacon schema` to see the implemented commands.',
        details: {},
      },
      isJsonOutput(invocation.json),
    );
    return;
  }

  try {
    process.exitCode = await action(invocation);
  } catch (error) {
    if (error instanceof AppError) {
      process.exitCode = fail(error.toErrorInfo(), isJsonOutput(invocation.json));
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (isJsonOutput(invocation.json)) {
      writeJsonError({
        code: 'unknown',
        message: 'The command failed unexpectedly.',
        hint: 'Check the server console or re-run with the same arguments.',
        details: { reason: message },
      });
    } else {
      logError(`error: ${message}`);
    }
    process.exitCode = 5;
  }
}

function addArgument(command: Command, arg: CommandArg): void {
  if (arg.kind === 'argument' || arg.kind === 'rest') {
    const syntax =
      arg.kind === 'rest' ? `[${arg.name}...]` : arg.required ? `<${arg.name}>` : `[${arg.name}]`;
    command.argument(syntax, arg.description, arg.default as never, parserFor(arg) as never);
    return;
  }

  const option = new Option(optionFlags(arg), arg.description);
  if (arg.default !== undefined) {
    option.default(arg.default);
  }
  const parser = parserFor(arg);
  if (parser) {
    option.argParser(parser);
  } else if (arg.repeatable && arg.value !== 'boolean') {
    // Repeatable string options accumulate; `opts()` yields string | string[].
    option.argParser((value: string, previous: unknown) => [
      ...((previous as string[] | undefined) ?? []),
      value,
    ]);
  }
  command.addOption(option);
}

/**
 * CLI flags are kebab-case even when the contract name is snake_case, so
 * `params_file` is exposed as `--params-file` (and lands in `opts()` as
 * `paramsFile`, per commander's camelCase conversion).
 */
function optionFlags(arg: CommandArg): string {
  const isBoolean = arg.value === 'boolean';
  // A spec may pin the exact spelling (`--argv`); otherwise the snake_case
  // identifier becomes the kebab-case flag.
  const kebab = arg.flag ? arg.flag.slice(2) : arg.name.replace(/_/g, '-');
  const name = arg.negated ? `--no-${kebab}` : `--${kebab}`;
  const value = isBoolean ? '' : ` <${arg.placeholder ?? arg.name}>`;
  if (arg.short) {
    return `-${arg.short}, ${name}${value}`;
  }
  return `${name}${value}`;
}

function parserFor(arg: CommandArg): ((value: string) => unknown) | undefined {
  if (arg.kind !== 'option' && arg.value === 'boolean') {
    return undefined;
  }
  if (arg.value === 'integer') {
    return (value: string) => {
      const parsed = Number(value);
      if (!Number.isInteger(parsed)) {
        throw new InvalidArgumentError('Expected an integer.');
      }
      return parsed;
    };
  }
  if (arg.value === 'json') {
    return (value: string) => {
      try {
        return JSON.parse(value);
      } catch {
        throw new InvalidArgumentError('Expected a JSON value.');
      }
    };
  }
  if (arg.choices) {
    const choices = arg.choices;
    return (value: string) => {
      if (!choices.includes(value)) {
        throw new InvalidArgumentError(`Expected one of: ${choices.join(', ')}.`);
      }
      return value;
    };
  }
  return undefined;
}
