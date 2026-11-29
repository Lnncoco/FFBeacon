import { describe, expect, test } from 'bun:test';
import { COMMAND_SPECS } from '../src/command';
import { MCP_TOOL_NAMES, MCP_TOOL_SPECS } from '../src/mcp';

/** MCP field names that intentionally differ from the CLI flag name. */
const FIELD_ALIAS: Record<string, Record<string, string>> = {
  suggest: { media_id: 'media' },
  trial: { media_id: 'media' },
  render: { media_id: 'media' },
  cancel: { ids: 'id' },
};

describe('MCP capability registry (docs/plan.md M5)', () => {
  test('every tool name is a CLI command', () => {
    const commands = new Set(COMMAND_SPECS.map((spec) => spec.name));
    for (const name of MCP_TOOL_NAMES) {
      expect(commands.has(name)).toBe(true);
    }
  });

  test('required fields exist on the matching CLI command', () => {
    for (const tool of MCP_TOOL_SPECS) {
      const command = COMMAND_SPECS.find((spec) => spec.name === tool.name);
      expect(command).toBeDefined();
      const argNames = new Set((command?.args ?? []).map((arg) => arg.name));
      const required = (tool.inputSchema.required as string[] | undefined) ?? [];
      for (const field of required) {
        const aliased = FIELD_ALIAS[tool.name]?.[field] ?? field;
        expect(argNames.has(aliased)).toBe(true);
      }
    }
  });

  test('human-only capabilities are absent and writers are marked', () => {
    for (const forbidden of ['confirm', 'reject', 'pin', 'settings', 'install']) {
      expect(MCP_TOOL_NAMES).not.toContain(forbidden);
    }
    const writes = new Set(MCP_TOOL_SPECS.filter((tool) => tool.writes).map((tool) => tool.name));
    expect([...writes].sort()).toEqual(['cancel', 'render', 'trial']);
  });
});
