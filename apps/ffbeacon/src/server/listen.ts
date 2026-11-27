import { AppError } from './errors';

export interface BoundServer {
  port: number;
}

export type Binder = (port: number) => BoundServer;

export interface PortDecision {
  port: number;
  fellBack: boolean;
}

/**
 * interface.md §4.3 port policy:
 * - explicit `--port`: a busy port is a `port_in_use` error;
 * - implicit/default port: fall back to an OS-assigned port and report it.
 *
 * The binder is injected so the policy can be tested without opening sockets.
 */
export function bindWithPortPolicy(input: {
  requestedPort: number;
  explicit: boolean;
  bind: Binder;
}): PortDecision {
  try {
    return { port: input.bind(input.requestedPort).port, fellBack: false };
  } catch (error) {
    if (!isAddressInUse(error)) {
      throw error;
    }
    if (input.explicit) {
      throw new AppError(
        'port_in_use',
        'The requested port is already in use.',
        'Choose another --port, or omit --port to let FFBeacon pick a free one.',
        { port: input.requestedPort },
      );
    }
    return { port: input.bind(0).port, fellBack: true };
  }
}

export function isAddressInUse(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidate = error as { code?: unknown; errno?: unknown; message?: unknown };
  return (
    candidate.code === 'EADDRINUSE' ||
    candidate.errno === 'EADDRINUSE' ||
    (typeof candidate.message === 'string' && candidate.message.includes('EADDRINUSE'))
  );
}
