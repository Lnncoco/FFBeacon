import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchemaData, MCP_TOOL_SPECS, type McpToolSpec, makeError } from '@ffbeacon/contract';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { ServerContext } from '../server/app';

/**
 * MCP surface (docs/plan.md M5): Streamable HTTP at `/mcp`, Bearer token from
 * server.json, coarse tools over the same REST handlers the UI and CLI use.
 * Nothing here can confirm, reject, pin, edit settings or install ffmpeg —
 * those stay human-only.
 */
const SESSION_TTL_MS = 30 * 60 * 1000;
const sessions = new Map<
  string,
  { server: Server; transport: WebStandardStreamableHTTPServerTransport; lastSeen: number }
>();

export async function handleMcpRequest(request: Request, ctx: ServerContext): Promise<Response> {
  pruneSessions();
  const sessionId = request.headers.get('mcp-session-id');
  const existing = sessionId === null ? undefined : sessions.get(sessionId);
  if (existing !== undefined) {
    existing.lastSeen = Date.now();
    return existing.transport.handleRequest(request);
  }

  const server = createServer(ctx);
  let transport: WebStandardStreamableHTTPServerTransport;
  transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    enableJsonResponse: true,
    onsessioninitialized: (id) => {
      sessions.set(id, { server, transport, lastSeen: Date.now() });
    },
  });
  transport.onclose = () => {
    for (const [id, entry] of sessions) {
      if (entry.transport === transport) {
        sessions.delete(id);
      }
    }
  };
  await server.connect(transport);
  return transport.handleRequest(request);
}

/** A client that vanished without DELETE must not pin a server forever. */
function pruneSessions(): void {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, entry] of sessions) {
    if (entry.lastSeen < cutoff) {
      sessions.delete(id);
    }
  }
}

function createServer(ctx: ServerContext): Server {
  const server = new Server(
    { name: 'ffbeacon', version: ctx.version },
    {
      capabilities: { tools: {} },
      instructions:
        'Local FFmpeg control tower. Long work returns task ids; poll with status/show. Render tools only create drafts; a human confirms them in the UI.',
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOL_SPECS.map((spec) => ({
      name: spec.name,
      title: spec.title,
      description: spec.description,
      inputSchema: spec.inputSchema,
      annotations: {
        readOnlyHint: !spec.writes,
        destructiveHint: spec.name === 'cancel',
        title: spec.title,
      },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const spec = MCP_TOOL_SPECS.find((item) => item.name === request.params.name);
    if (spec === undefined) {
      return errorResult(
        makeError(
          'not_found',
          `Unknown tool: ${request.params.name}`,
          'Call tools/list for the MCP surface.',
        ),
      );
    }
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    const client = clientSlug(server.getClientVersion()?.name);
    const { result, audit } = await dispatchTool(ctx, spec, args, client);
    writeAudit(ctx, spec.name, client, audit);
    return result;
  });

  return server;
}

interface RawResult {
  body: unknown;
  isError: boolean;
  code: string | null;
}

async function dispatchTool(
  ctx: ServerContext,
  spec: McpToolSpec,
  args: Record<string, unknown>,
  client: string,
): Promise<{ result: CallToolResult; audit: AuditEntry }> {
  const base = `http://127.0.0.1:${ctx.port}`;
  const headers = {
    Authorization: `Bearer ${ctx.token}`,
    'content-type': 'application/json',
  };
  const get = async (path: string): Promise<RawResult> => {
    try {
      const response = await fetch(`${base}${path}`, { headers });
      return { body: await response.json(), isError: !response.ok, code: null };
    } catch (error) {
      return {
        body: makeError('server_unreachable', 'The local API could not be reached.', String(error)),
        isError: true,
        code: 'server_unreachable',
      };
    }
  };
  const post = async (path: string, body: unknown): Promise<RawResult> => {
    try {
      const response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      return { body: await response.json(), isError: !response.ok, code: null };
    } catch (error) {
      return {
        body: makeError('server_unreachable', 'The local API could not be reached.', String(error)),
        isError: true,
        code: 'server_unreachable',
      };
    }
  };
  const createdBy = `mcp:${client}`;

  let raw: RawResult;
  switch (spec.name) {
    case 'probe':
      raw = await post('/api/probe', { path: args.path, refresh: args.refresh ?? false });
      break;
    case 'doctor':
      raw = await get(args.refresh === true ? '/api/doctor?refresh=1' : '/api/doctor');
      break;
    case 'suggest':
      raw = await post(
        '/api/suggest',
        pick(args, ['media_id', 'source', 'preset', 'target_size_mb']),
      );
      break;
    case 'trial':
      raw = await post('/api/trial', {
        ...pick(args, [
          'media_id',
          'source',
          'params',
          'preset',
          'auto',
          'group',
          'dedupe',
          'metrics',
        ]),
        created_by: createdBy,
      });
      break;
    case 'status': {
      const query = new URLSearchParams();
      for (const key of ['group', 'kind', 'since', 'limit'] as const) {
        const value = args[key];
        if (value !== undefined && value !== null && value !== '') {
          query.set(key, String(value));
        }
      }
      const suffix = query.size === 0 ? '' : `?${query.toString()}`;
      raw = await get(`/api/tasks${suffix}`);
      break;
    }
    case 'show':
      raw = await get(`/api/tasks/${encodeURIComponent(String(args.id))}`);
      break;
    case 'log': {
      const query = new URLSearchParams();
      if (args.tail !== undefined) query.set('tail', String(args.tail));
      if (args.cursor !== undefined) query.set('cursor', String(args.cursor));
      const suffix = query.size === 0 ? '' : `?${query.toString()}`;
      raw = await get(`/api/tasks/${encodeURIComponent(String(args.id))}/log${suffix}`);
      break;
    }
    case 'verify':
      raw = await get(`/api/tasks/${encodeURIComponent(String(args.id))}/verify`);
      break;
    case 'render':
      raw = await post('/api/render', {
        ...pick(args, [
          'media_id',
          'source',
          'from_trial',
          'params',
          'preset',
          'output',
          'overwrite',
        ]),
        created_by: createdBy,
      });
      break;
    case 'cancel': {
      const ids = Array.isArray(args.ids) ? args.ids.map(String) : [];
      const results: RawResult[] = [];
      for (const id of ids) {
        results.push(await post(`/api/tasks/${encodeURIComponent(id)}/cancel`, {}));
      }
      const failed = results.filter((item) => item.isError);
      raw = {
        body: {
          results: results.map((item) => item.body),
          failed: failed.length,
        },
        isError: ids.length > 0 && failed.length === ids.length,
        code: failed.length === 0 ? null : 'partial_failure',
      };
      break;
    }
    case 'schema': {
      const data = buildSchemaData(typeof args.command === 'string' ? args.command : undefined);
      raw =
        data === null
          ? {
              body: makeError(
                'parameter_invalid',
                'Unknown command name.',
                'Omit `command` to list every command.',
              ),
              isError: true,
              code: 'parameter_invalid',
            }
          : { body: data, isError: false, code: null };
      break;
    }
    default:
      raw = {
        body: makeError('not_found', 'This tool has no handler.', 'Call tools/list.'),
        isError: true,
        code: 'not_found',
      };
  }

  const body = raw.body;
  const code =
    typeof body === 'object' && body !== null && 'error' in body
      ? ((body as { error: { code?: string } | null }).error?.code ?? null)
      : null;
  return {
    result: {
      content: [{ type: 'text', text: JSON.stringify(body, null, 2) }],
      structuredContent:
        typeof body === 'object' && body !== null
          ? (body as Record<string, unknown>)
          : { value: body },
      isError: raw.isError,
    },
    audit: { isError: raw.isError, code },
  };
}

interface AuditEntry {
  isError: boolean;
  code: string | null;
}

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) {
      result[key] = source[key];
    }
  }
  return result;
}

function clientSlug(name: string | undefined): string {
  const cleaned = (name ?? 'client').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 40);
  return cleaned === '' ? 'client' : cleaned;
}

/** One JSON line per call; contains no source paths or parameters. */
function writeAudit(ctx: ServerContext, tool: string, client: string, audit: AuditEntry): void {
  try {
    const dir = join(ctx.dataDir, 'logs');
    mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      at: new Date().toISOString(),
      tool,
      client,
      ok: !audit.isError,
      code: audit.code,
    });
    appendFileSync(join(dir, 'mcp-audit.log'), `${line}\n`);
  } catch {
    // Audit must never break a tool call.
  }
}

function errorResult(error: ReturnType<typeof makeError>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error }, null, 2) }],
    isError: true,
  };
}
