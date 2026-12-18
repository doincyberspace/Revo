import type { Completion, Priority, Task, TaskPeriod, TaskType } from './types';

export class ValidationError extends Error {}

function isObj(v: any): v is Record<string, any> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function reqStr(v: any, name: string): string {
  if (typeof v !== 'string') throw new ValidationError(name + ' must be a string');
  return v;
}

const TASK_TYPES: TaskType[] = ['daily', 'once', 'long'];
const PRIORITIES: Priority[] = ['high', 'mid', 'low'];
const TASK_PERIODS: TaskPeriod[] = ['daily', 'weekly', 'semimonthly', 'monthly', 'halfyearly', 'custom'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REMIND_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** Validate a reminder time: null/undefined/'' = none, else local 'YYYY-MM-DDTHH:mm'. */
export function validRemindAt(v: any): string | null {
  if (v === undefined || v === null || v === '') return null;
  const s = reqStr(v, 'remindAt');
  if (!REMIND_RE.test(s)) throw new ValidationError('提醒时间格式需为 YYYY-MM-DDTHH:mm');
  if (!isValidDate(s.slice(0, 10))) throw new ValidationError('提醒日期不合法');
  const hh = Number(s.slice(11, 13));
  const mm = Number(s.slice(14, 16));
  if (hh > 23 || mm > 59) throw new ValidationError('提醒时间不合法');
  return s;
}

/** Normalize remindAt onto a task (removed when cleared). */
export function applyRemindAt(task: Task, raw: any): void {
  const v = validRemindAt(raw);
  if (v === null) delete task.remindAt;
  else task.remindAt = v;
}

export function isValidDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function validUsername(v: any): string {
  const s = reqStr(v, 'username').trim();
  if (s.length < 1 || s.length > 32) throw new ValidationError('用户名需为 1-32 个字符');
  return s;
}

export function validPassword(v: any): string {
  const s = reqStr(v, 'password');
  if (s.length < 6 || s.length > 128) throw new ValidationError('密码需为 6-128 个字符');
  return s;
}

export function validTaskText(v: any): string {
  const s = reqStr(v, 'text').trim();
  if (s.length < 1 || s.length > 500) throw new ValidationError('任务内容需为 1-500 个字符');
  return s;
}

export function validType(v: any): TaskType {
  const s = reqStr(v, 'type');
  if (!TASK_TYPES.includes(s as TaskType)) throw new ValidationError('任务类型不合法');
  return s as TaskType;
}

export function validPriority(v: any): Priority {
  const s = reqStr(v, 'priority');
  if (!PRIORITIES.includes(s as Priority)) throw new ValidationError('优先级不合法');
  return s as Priority;
}

export function validPeriod(v: any): TaskPeriod | null {
  if (v === undefined || v === null) return null;
  const s = reqStr(v, 'period');
  if (!TASK_PERIODS.includes(s as TaskPeriod)) throw new ValidationError('完成周期不合法');
  return s as TaskPeriod;
}

export function validPeriodDays(v: any): number | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || v > 3650) {
    throw new ValidationError('自定义周期天数需为 1-3650 的整数');
  }
  return v;
}

/** Normalize period/periodDays onto a task; only fixed (daily) tasks carry them. */
export function applyPeriod(task: Task, rawPeriod: any, rawDays: any): void {
  if (task.type !== 'daily') return; // 单次/长期任务没有周期
  const period = validPeriod(rawPeriod) || 'daily';
  task.period = period;
  if (period === 'custom') {
    const days = validPeriodDays(rawDays);
    task.periodDays = days === null ? 1 : days;
  } else { delete task.periodDays; }
}

export interface ImportPayload {
  tasks: Task[];
  completions: Completion[];
}

// Strict validation of an import payload. Throws ValidationError with a
// human-readable message; returns normalized tasks + completions.
export function validateImport(raw: any): ImportPayload {
  if (!isObj(raw)) throw new ValidationError('导入文件格式不正确');
  const body = isObj(raw.data) ? raw.data : raw;
  if (!Array.isArray(body.tasks) || !Array.isArray(body.completions)) {
    throw new ValidationError('导入文件缺少 tasks 或 completions');
  }
  if (body.tasks.length > 20000 || body.completions.length > 200000) {
    throw new ValidationError('导入数据过大');
  }
  const seenIds = new Set<string>();
  const tasks: Task[] = [];
  for (const t of body.tasks) {
    if (!isObj(t)) throw new ValidationError('tasks 中存在非法项');
    const id = reqStr(t.id, 'task.id');
    if (seenIds.has(id)) throw new ValidationError('任务 id 重复: ' + id);
    seenIds.add(id);
    const type = validType(t.type);
    const parentId = t.parentId === null || t.parentId === undefined ? null : reqStr(t.parentId, 'task.parentId');
    if (parentId !== null && type !== 'long') throw new ValidationError('只有长期任务可以有父任务');
    const task: Task = {
      id,
      type,
      parentId,
      text: validTaskText(t.text),
      priority: t.priority === undefined ? 'mid' : validPriority(t.priority),
      createdAt: typeof t.createdAt === 'number' && isFinite(t.createdAt) ? t.createdAt : Date.now(),
      order: typeof t.order === 'number' && isFinite(t.order) ? t.order : 0,
      done: type !== 'daily' && t.done === true,
      doneAt: typeof t.doneAt === 'number' && isFinite(t.doneAt) ? t.doneAt : null,
      archived: t.archived === true,
    };
    if (task.done && task.doneAt === null) task.doneAt = Date.now();
    applyPeriod(task, t.period, t.periodDays);
    applyRemindAt(task, t.remindAt);
    tasks.push(task);
  }
  for (const t of tasks) {
    if (t.parentId !== null && !seenIds.has(t.parentId)) {
      throw new ValidationError('父任务不存在: ' + t.parentId);
    }
  }
  const completions: Completion[] = [];
  const seenC = new Set<string>();
  let ci = 0;
  for (const c of body.completions) {
    if (!isObj(c)) throw new ValidationError('completions 中存在非法项');
    const id = typeof c.id === 'string' && c.id.length > 0 ? c.id : 'c' + (++ci);
    if (seenC.has(id)) throw new ValidationError('完成记录 id 重复: ' + id);
    seenC.add(id);
    const taskId = reqStr(c.taskId, 'completion.taskId');
    if (!seenIds.has(taskId)) throw new ValidationError('完成记录引用了不存在的任务: ' + taskId);
    const date = reqStr(c.date, 'completion.date');
    if (!isValidDate(date)) throw new ValidationError('完成记录日期不合法: ' + date);
    completions.push({
      id,
      taskId,
      date,
      at: typeof c.at === 'number' && isFinite(c.at) ? c.at : Date.now(),
    });
  }
  let maxId = 0;
  for (const t of tasks) {
    const n = Number(t.id);
    if (Number.isInteger(n) && n > maxId) maxId = n;
  }
  return { tasks, completions, seq: maxId + 1 } as any;
}
