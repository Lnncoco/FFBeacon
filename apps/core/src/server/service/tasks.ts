import type { Database } from 'bun:sqlite';
import {
  DEFAULT_TASK_LIMIT,
  MAX_TASK_LIMIT,
  type TaskDetail,
  type TaskListData,
  taskDetailSchema,
  taskKindSchema,
  taskListDataSchema,
  taskSummarySchema,
} from '@ffbeacon/contract';
import { AppError } from '../../infra/errors';
import { getMediaById } from '../repo/media';
import {
  getTaskById,
  listTasks,
  type TaskListFilter,
  toTaskDetail,
  toTaskSummary,
} from '../repo/tasks';
import { readLogTail } from './log';

export interface TaskQuery {
  group?: string;
  ids?: string;
  kind?: string;
  since?: string;
  limit?: string;
}

/**
 * Validates `status` query parameters once, so CLI and REST reject the same
 * inputs with the same `details.fields`.
 */
export function parseTaskQuery(query: TaskQuery): TaskListFilter {
  const fields: Array<{ field: string; reason: string }> = [];
  const filter: TaskListFilter = { limit: DEFAULT_TASK_LIMIT };

  if (query.group !== undefined) {
    const group = query.group.trim();
    if (group === '') {
      fields.push({ field: 'group', reason: 'empty' });
    } else {
      filter.group = group;
    }
  }

  if (query.ids !== undefined) {
    const parts = query.ids.split(',').map((part) => part.trim());
    if (parts.length === 0 || parts.some((part) => part === '')) {
      fields.push({ field: 'ids', reason: 'empty_id' });
    } else {
      filter.ids = [...new Set(parts)];
    }
  }

  if (query.kind !== undefined) {
    const kind = taskKindSchema.safeParse(query.kind);
    if (kind.success) {
      filter.kind = kind.data;
    } else {
      fields.push({ field: 'kind', reason: 'not trial|render' });
    }
  }

  if (query.since !== undefined) {
    const since = parseInteger(query.since);
    if (since === null || since < 0) {
      fields.push({ field: 'since', reason: 'not a non-negative integer' });
    } else {
      filter.since = since;
    }
  }

  if (query.limit !== undefined) {
    const limit = parseInteger(query.limit);
    if (limit === null || limit < 1 || limit > MAX_TASK_LIMIT) {
      fields.push({ field: 'limit', reason: `not 1..${MAX_TASK_LIMIT}` });
    } else {
      filter.limit = limit;
    }
  }

  if (fields.length > 0) {
    throw new AppError(
      'parameter_invalid',
      'One or more task filters are not valid.',
      'Use group=<id>, ids=a,b, kind=trial|render, since=<seq>, limit=1..1000.',
      { fields },
    );
  }

  return filter;
}

/** Read model behind `status` and `GET /api/tasks`. */
export function listTaskSummaries(db: Database, filter: TaskListFilter): TaskListData {
  const result = listTasks(db, filter);
  const data: TaskListData = {
    next_seq: result.nextSeq,
    has_more: result.hasMore,
    tasks: result.rows.map((row) => taskSummarySchema.parse(toTaskSummary(row))),
  };
  return taskListDataSchema.parse(data);
}

/** Read model behind `show` and `GET /api/tasks/:id`. */
export function readTaskDetail(db: Database, id: string): TaskDetail {
  const row = getTaskById(db, id);
  if (!row) {
    throw new AppError(
      'not_found',
      'The requested task does not exist.',
      'Check the id, or run `ffbeacon status` to list current tasks.',
      { reason: 'task_not_found' },
    );
  }
  const media = row.media_id ? getMediaById(db, row.media_id) : null;
  const outputMedia = row.output_media_id ? getMediaById(db, row.output_media_id) : null;
  const detail = toTaskDetail(row, media, outputMedia);
  // `show` carries a short log tail so a failed trial is diagnosable without a
  // second call (interface.md §5.3 `show`).
  detail.log_tail = readLogTail(row.log_path, 20);
  return taskDetailSchema.parse(detail);
}

function parseInteger(raw: string): number | null {
  if (!/^-?\d+$/.test(raw.trim())) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}
