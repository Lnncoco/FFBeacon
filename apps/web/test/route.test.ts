import { describe, expect, test } from 'bun:test';
import { isSameRoute, parse, routeHref } from '../src/hooks/useRoute';

describe('parse', () => {
  test('maps known paths to routes', () => {
    expect(parse('/')).toEqual({ name: 'queue' });
    expect(parse('')).toEqual({ name: 'queue' });
    expect(parse('/new')).toEqual({ name: 'new' });
    expect(parse('/task/abc')).toEqual({ name: 'task', taskId: 'abc' });
    expect(parse('/task/abc/compare')).toEqual({ name: 'compare', taskId: 'abc' });
  });

  test('decodes percent-encoded task ids', () => {
    expect(parse('/task/a%20b')).toEqual({ name: 'task', taskId: 'a b' });
  });

  test('ignores trailing slashes', () => {
    expect(parse('/new/')).toEqual({ name: 'new' });
    expect(parse('/task/abc/')).toEqual({ name: 'task', taskId: 'abc' });
  });

  test('falls back to the queue on malformed or unknown paths', () => {
    expect(parse('/task/%')).toEqual({ name: 'queue' });
    expect(parse('/task/%E0%A4%A')).toEqual({ name: 'queue' });
    expect(parse('/task/')).toEqual({ name: 'queue' });
    expect(parse('/task/abc/compare/extra')).toEqual({ name: 'queue' });
    expect(parse('/unknown')).toEqual({ name: 'queue' });
    expect(parse('/index.html')).toEqual({ name: 'queue' });
  });
});

describe('routeHref', () => {
  test('round-trips through parse', () => {
    const routes = [
      { name: 'queue' as const },
      { name: 'new' as const },
      { name: 'task' as const, taskId: 'a b' },
      { name: 'compare' as const, taskId: 'a/b' },
    ];
    for (const route of routes) {
      expect(parse(routeHref(route))).toEqual(route);
    }
  });

  test('never produces a hash route', () => {
    expect(routeHref({ name: 'new' })).toBe('/new');
    expect(routeHref({ name: 'task', taskId: 't1' })).toBe('/task/t1');
  });
});

describe('isSameRoute', () => {
  test('treats trailing slashes as the same view', () => {
    expect(isSameRoute('/new/', '/new')).toBe(true);
    expect(isSameRoute('/task/abc/', '/task/abc')).toBe(true);
    expect(isSameRoute('/', '/')).toBe(true);
  });

  test('keeps distinct views apart', () => {
    expect(isSameRoute('/', '/new')).toBe(false);
    expect(isSameRoute('/task/abc', '/task/abc/compare')).toBe(false);
    expect(isSameRoute('/task/a', '/task/b')).toBe(false);
  });
});
