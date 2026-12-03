import type { Context } from 'hono';
import { AppError } from '../infra/errors';

/** Structural view of a Zod error; the app package does not depend on zod. */
export interface IssueLike {
  path: Array<string | number | symbol>;
  code: string;
}

/** The one JSON response shape used by every non-streaming endpoint. */
export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new AppError(
      'parameter_invalid',
      'The request body is not valid JSON.',
      'Send a JSON object that matches the `schema` command.',
      { fields: [{ field: 'body', reason: 'invalid_json' }] },
    );
  }
}

/**
 * Maps Zod issues to `details.fields` without echoing caller-supplied values:
 * only the field path and the issue kind leave the process.
 */
export function zodFields(error: { issues: readonly IssueLike[] }): Array<{
  field: string;
  reason: string;
}> {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.map(String).join('.') : 'body',
    reason: issue.code,
  }));
}
