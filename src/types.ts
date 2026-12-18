export type TaskType = 'daily' | 'once' | 'long';
export type Priority = 'high' | 'mid' | 'low';
export type TaskPeriod = 'daily' | 'weekly' | 'semimonthly' | 'monthly' | 'halfyearly' | 'custom';

export interface Account {
  username: string;
  salt: string;
  hash: string;
  iterations: number;
  createdAt: number;
}

export interface SessionEntry {
  expiresAt: number;
}

export interface Task {
  id: string;
  type: TaskType;
  /** Only for type 'daily' (固定任务): completion cycle. Absent = 'daily'. */
  period?: TaskPeriod;
  /** Only for period 'custom': rolling window length in days (1-3650). */
  periodDays?: number;
  /** Reminder time, local datetime 'YYYY-MM-DDTHH:mm', or null/absent for none. */
  remindAt?: string | null;
  parentId: string | null;
  text: string;
  priority: Priority;
  createdAt: number;
  order: number;
  done: boolean;
  doneAt: number | null;
  archived: boolean;
}

export interface Completion {
  id: string;
  taskId: string;
  date: string; // YYYY-MM-DD (client-local)
  at: number;   // epoch ms
}

export interface State {
  version: 1;
  account: Account | null;
  sessions: Record<string, SessionEntry>;
  tasks: Task[];
  completions: Completion[];
  seq: number;
}

export function emptyState(): State {
  return { version: 1, account: null, sessions: {}, tasks: [], completions: [], seq: 0 };
}
