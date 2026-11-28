import { z } from 'zod';
import { taskSummarySchema } from './tasks';

/**
 * `wait` payload (interface.md §5.3): the last snapshot of every requested
 * task. A draft ends the wait early so a human review is never mistaken for a
 * timeout; `timed_out` is what makes exit code 4 self-explanatory.
 */
export const waitDataSchema = z.strictObject({
  pending_review: z.boolean(),
  timed_out: z.boolean(),
  waited_ms: z.number().int().nonnegative(),
  tasks: z.array(taskSummarySchema),
});
export type WaitData = z.infer<typeof waitDataSchema>;
