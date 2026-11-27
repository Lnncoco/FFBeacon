import { type ErrorInfo, genericEnvelopeSchema, makeError, type Warning } from '@ffbeacon/contract';
import { AppError } from '../server/errors';
import { resolveServer } from './client';

export interface ApiSuccess {
  data: unknown;
  warnings: Warning[];
}

/**
 * One authenticated JSON call against the discovered service. Discovery,
 * transport and envelope errors all become `AppError` so the existing CLI exit
 * code mapping stays the single place that decides process status.
 */
export async function callServer(
  path: string,
  init: RequestInit = {},
  timeoutMs = 10_000,
): Promise<ApiSuccess> {
  const resolution = await resolveServer();
  if (resolution.status === 'unreachable') {
    throw new AppError(
      'server_unreachable',
      'The FFBeacon service is not reachable.',
      'Start it with `ffbeacon serve`, or point FFBEACON_SERVER at a running instance.',
      {
        ...(resolution.url === null ? {} : { url: resolution.url }),
        candidates: resolution.candidates,
      },
    );
  }
  if (resolution.status === 'unauthorized') {
    throw new AppError(
      'unauthorized',
      'No FFBeacon token matches the running service.',
      'Restart the service with `ffbeacon serve` so server.json is rewritten, then retry.',
      { url: resolution.url, source: resolution.source, data_dirs: resolution.dataDirs },
    );
  }

  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${resolution.server.token}`);
  if (init.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(`${resolution.server.url}${path}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new AppError(
      'server_unreachable',
      'The FFBeacon service stopped answering after it passed the liveness probe.',
      'Start it with `ffbeacon serve`, or point FFBEACON_SERVER at a running instance.',
      { reason: error instanceof Error ? error.message : String(error) },
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new AppError(
      'unknown',
      'The service returned a response that is not JSON.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  const envelope = genericEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    throw new AppError(
      'unknown',
      'The service returned a response that does not match the envelope contract.',
      'Upgrade FFBeacon or check the server console.',
      {},
    );
  }

  if (!envelope.data.ok) {
    throw appErrorFromEnvelope(envelope.data.error);
  }

  return { data: envelope.data.data, warnings: envelope.data.warnings };
}

function appErrorFromEnvelope(error: ErrorInfo | null): AppError {
  if (!error) {
    return new AppError(
      'unknown',
      'The service returned an error without details.',
      'Check the server console.',
      {},
    );
  }
  return new AppError(error.code, error.message, error.hint, error.details);
}

/** Kept for callers that need a plain unified error without throwing. */
export function describeError(error: unknown): ErrorInfo {
  if (error instanceof AppError) {
    return error.toErrorInfo();
  }
  return makeError(
    'unknown',
    'The command failed unexpectedly.',
    'Re-run with the same arguments; if it persists, check the server console.',
    { reason: error instanceof Error ? error.message : String(error) },
  );
}
