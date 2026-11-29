import { describe, expect, test } from 'bun:test';
import { AppError } from '../src/server/errors';
import { bindWithPortPolicy, isAddressInUse } from '../src/server/listen';

function addrInUse(): Error {
  const error = new Error('Failed to listen: EADDRINUSE') as Error & { code: string };
  error.code = 'EADDRINUSE';
  return error;
}

describe('port policy', () => {
  test('uses the requested port when it is free', () => {
    const calls: number[] = [];
    const decision = bindWithPortPolicy({
      requestedPort: 7701,
      explicit: false,
      bind: (port) => {
        calls.push(port);
        return { port };
      },
    });
    expect(decision).toEqual({ port: 7701, fellBack: false });
    expect(calls).toEqual([7701]);
  });

  test('falls back to an OS-assigned port when the default is busy', () => {
    const calls: number[] = [];
    const decision = bindWithPortPolicy({
      requestedPort: 7701,
      explicit: false,
      bind: (port) => {
        calls.push(port);
        if (port !== 0) {
          throw addrInUse();
        }
        return { port: 54321 };
      },
    });
    expect(decision).toEqual({ port: 54321, fellBack: true });
    expect(calls).toEqual([7701, 0]);
  });

  test('an explicit busy port fails with port_in_use instead of falling back', () => {
    let calls = 0;
    expect(() =>
      bindWithPortPolicy({
        requestedPort: 7701,
        explicit: true,
        bind: (port) => {
          calls += 1;
          if (port !== 0) {
            throw addrInUse();
          }
          return { port };
        },
      }),
    ).toThrow(AppError);

    expect(calls).toBe(1);
    try {
      bindWithPortPolicy({
        requestedPort: 7701,
        explicit: true,
        bind: () => {
          throw addrInUse();
        },
      });
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('port_in_use');
      expect((error as AppError).status).toBe(409);
      expect((error as AppError).details.port).toBe(7701);
    }
  });

  test('non-address errors propagate unchanged', () => {
    const boom = new Error('permission denied');
    expect(() =>
      bindWithPortPolicy({
        requestedPort: 7701,
        explicit: false,
        bind: () => {
          throw boom;
        },
      }),
    ).toThrow(boom);
  });

  test('isAddressInUse recognises code and message variants', () => {
    expect(isAddressInUse(addrInUse())).toBe(true);
    expect(isAddressInUse(new Error('listen EADDRINUSE'))).toBe(true);
    expect(isAddressInUse(new Error('other'))).toBe(false);
    expect(isAddressInUse(null)).toBe(false);
  });
});
