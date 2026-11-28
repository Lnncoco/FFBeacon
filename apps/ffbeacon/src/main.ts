#!/usr/bin/env bun
import {
  COMMAND_SPECS,
  type CommandArg,
  type ErrorInfo,
  GLOBAL_ARGS,
  makeError,
} from '@ffbeacon/contract';
import { CommanderError } from 'commander';
import {
  cancelAction,
  configAction,
  doctorAction,
  fail,
  guideAction,
  infoAction,
  inspectAction,
  logAction,
  presetsAction,
  probeAction,
  rawAction,
  renderAction,
  schemaAction,
  serveAction,
  showAction,
  statusAction,
  suggestAction,
  trialAction,
  verifyAction,
  waitAction,
} from './cli/actions';
import { buildProgram, runAction } from './cli/commander';
import { isJsonOutput } from './stdio';

const USAGE_HINT = 'Run `ffbeacon --help` to list commands, or `ffbeacon schema` for the contract.';

const actions = {
  cancel: cancelAction,
  config: configAction,
  doctor: doctorAction,
  guide: guideAction,
  info: infoAction,
  inspect: inspectAction,
  log: logAction,
  presets: presetsAction,
  probe: probeAction,
  raw: rawAction,
  render: renderAction,
  schema: schemaAction,
  serve: serveAction,
  show: showAction,
  status: statusAction,
  suggest: suggestAction,
  trial: trialAction,
  verify: verifyAction,
  wait: waitAction,
};

const program = buildProgram(actions);

// No subcommand = `serve` (ADR-009 §4): double-click behaviour, with browser
// opening controlled by the default option.
program.action(async () => {
  await runAction(serveAction, {
    options: { open: true, portable: false },
    args: [],
    json: isJsonOutput(Boolean(program.opts().json)),
  });
});

// The default action makes commander report an unknown subcommand as
// `commander.excessArguments`, so the subcommand is validated up front and
// reported with the precise `parameter_invalid` envelope.
if (hasUnknownCommand(process.argv)) {
  process.exitCode = fail(
    makeError('parameter_invalid', 'The command is not implemented.', USAGE_HINT, {
      reason: 'unknown_command',
    }),
    isJsonOutput(wantsJson()),
  );
} else {
  try {
    await program.parseAsync(process.argv);
  } catch (error) {
    // Parse failures (unknown option, bad value, excess arguments) are usage
    // errors: one envelope on stdout, exit code 1. Help and version are also
    // routed through exitOverride but already printed, so they exit 0.
    process.exitCode = reportUsageError(error);
  }
}

/**
 * Commander owns `help` and `--help`; every other subcommand must appear in the
 * registry. Options never name a subcommand, but an unknown option may consume
 * the following token as its value (`--port 48102 serve`), so that value is
 * skipped instead of being reported as an unknown command - commander then
 * reports the unknown option itself.
 */
function hasUnknownCommand(argv: string[]): boolean {
  const knownCommands = new Set([...COMMAND_SPECS.map((spec) => spec.name), 'help']);
  const tokens = argv.slice(2);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as string;
    if (!token.startsWith('-')) {
      return !knownCommands.has(token);
    }
    if (token.includes('=') || !mayTakeValue(token)) {
      continue;
    }
    index += 1;
  }
  return false;
}

/** Boolean flags are the only options known before commander parses the argv. */
function mayTakeValue(token: string): boolean {
  if (token === '--') {
    return false;
  }
  const name = token.replace(/^-+/, '');
  if (name === 'help' || name === 'version') {
    return false;
  }
  const known = GLOBAL_ARGS.find((arg) => optionNameMatches(arg, token));
  if (known) {
    return known.value !== 'boolean';
  }
  // Commander reports the unknown option itself; its value must not be read as
  // a subcommand, so an unknown option is assumed to consume the next token.
  return true;
}

function optionNameMatches(arg: CommandArg, token: string): boolean {
  const long = arg.negated ? `--no-${arg.name}` : `--${arg.name}`;
  return long === token || (arg.short !== undefined && token === `-${arg.short}`);
}

function reportUsageError(error: unknown): number {
  const json = isJsonOutput(wantsJson());
  if (error instanceof CommanderError) {
    if (error.exitCode === 0) {
      return 0;
    }
    return fail(usageError(error.code), json);
  }
  const reason = error instanceof Error ? error.message : String(error);
  return fail(
    makeError(
      'unknown',
      'The command failed unexpectedly.',
      'Re-run with the same arguments; if it persists, check the console.',
      { reason },
    ),
    json,
  );
}

/** `--json` may follow the offending token, so check raw argv as well. */
function wantsJson(): boolean {
  return process.argv.includes('--json') || Boolean(program.opts().json);
}

function usageError(code: string): ErrorInfo {
  const hint = USAGE_HINT;
  switch (code) {
    case 'commander.unknownOption':
      return makeError('parameter_invalid', 'An unknown option was supplied.', hint, {
        reason: code,
      });
    case 'commander.missingArgument':
      return makeError('parameter_invalid', 'A required argument is missing.', hint, {
        reason: code,
      });
    case 'commander.optionMissingArgument':
    case 'commander.missingMandatoryOptionValue':
      return makeError('parameter_invalid', 'An option is missing its value.', hint, {
        reason: code,
      });
    case 'commander.invalidArgument':
      return makeError('parameter_invalid', 'An option value is not valid.', hint, {
        reason: code,
      });
    default:
      return makeError('parameter_invalid', 'The command line could not be parsed.', hint, {
        reason: code,
      });
  }
}
