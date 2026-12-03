import { useEffect, useState } from 'react';

export type Route =
  | { name: 'queue' }
  | { name: 'new' }
  | { name: 'task'; taskId: string }
  | { name: 'compare'; taskId: string }
  | { name: 'guide'; section: string | null };

/**
 * History-API routes keep the queue, the create form and a task's
 * detail/compare on distinct URLs without a router dependency: refresh,
 * back/forward, a pasted link and the server's SPA fallback all land on the
 * same view.
 */
function decodeId(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    // A hand-edited path like `/task/100%` must land on the queue, not crash.
    return null;
  }
}

export function parse(pathname: string): Route {
  const parts = pathname.split('/').filter((part) => part !== '');
  if (parts.length === 2 && parts[0] === 'task') {
    const taskId = decodeId(parts[1]);
    return taskId === null ? { name: 'queue' } : { name: 'task', taskId };
  }
  if (parts.length === 3 && parts[0] === 'task' && parts[2] === 'compare') {
    const taskId = decodeId(parts[1]);
    return taskId === null ? { name: 'queue' } : { name: 'compare', taskId };
  }
  if (parts.length === 1 && parts[0] === 'new') {
    return { name: 'new' };
  }
  if (parts.length === 1 && parts[0] === 'guide') {
    return { name: 'guide', section: null };
  }
  if (parts.length === 2 && parts[0] === 'guide') {
    const section = decodeId(parts[1]);
    return section === null ? { name: 'guide', section: null } : { name: 'guide', section };
  }
  return { name: 'queue' };
}

export function routeHref(route: Route): string {
  switch (route.name) {
    case 'new':
      return '/new';
    case 'task':
      return `/task/${encodeURIComponent(route.taskId)}`;
    case 'compare':
      return `/task/${encodeURIComponent(route.taskId)}/compare`;
    case 'guide':
      return route.section === null ? '/guide' : `/guide/${encodeURIComponent(route.section)}`;
    default:
      return '/';
  }
}

const NAVIGATED = 'ffbeacon:navigate';

/** True when two pathnames resolve to the same view (`/new` and `/new/` alike). */
export function isSameRoute(left: string, right: string): boolean {
  return routeHref(parse(left)) === routeHref(parse(right));
}

export function navigate(to: string): void {
  if (isSameRoute(window.location.pathname, to)) {
    return;
  }
  window.history.pushState(null, '', to);
  window.dispatchEvent(new Event(NAVIGATED));
}

export function useRoute(): Route {
  const [pathname, setPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    const sync = (): void => {
      setPathname(window.location.pathname);
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('popstate', sync);
    window.addEventListener(NAVIGATED, sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener(NAVIGATED, sync);
    };
  }, []);

  return parse(pathname);
}
