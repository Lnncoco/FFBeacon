/**
 * Presentation order is creation order, not `seq`: every progress write
 * allocates a new `seq`, and sorting by it would make a running row jump to the
 * top once per second. `seq` still decides merge freshness in the stream hook.
 */
export function sortTaskRows<T extends { id: string; created_at: string }>(rows: T[]): T[] {
  return [...rows].sort(
    (left, right) =>
      right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id),
  );
}
