import { emptyState, type Completion, type Priority, type State, type Task, type TaskPeriod, type TaskType } from './types';
import { hashPassword, randomToken, sha256Hex, verifyPassword } from './auth';
import { applyPeriod, applyRemindAt, isValidDate, validPassword, validPriority, validTaskText, validType, validUsername, validateImport, ValidationError } from './validate';

const COOKIE_NAME = 'revo_session';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const IMPORT_LIMIT = 2 * 1024 * 1024;

export interface LoginRateLimiter {
  consume(now: number): Promise<boolean>;
  reset(now: number): Promise<void>;
}

export class StateConflictError extends Error {
  constructor() { super('State revision changed before commit'); this.name = 'StateConflictError'; }
}

export class StateCorruptionError extends Error {
  constructor(message = 'Stored Revo state is corrupt') { super(message); this.name = 'StateCorruptionError'; }
}

function cloneState(state: State): State {
  return structuredClone(state);
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders },
  });
}

function errResp(message: string, status = 400): Response {
  return json({ error: message }, status);
}

function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

function isHttps(request: Request): boolean {
  try { return new URL(request.url).protocol === 'https:'; } catch { return false; }
}

function sessionCookie(token: string, request: Request): string {
  const parts = [COOKIE_NAME + '=' + token, 'Path=/', 'Max-Age=' + Math.floor(SESSION_TTL_MS / 1000), 'HttpOnly', 'SameSite=Lax'];
  if (isHttps(request)) parts.push('Secure');
  return parts.join('; ');
}

function clearedCookie(request: Request): string {
  const parts = [COOKIE_NAME + '=', 'Path=/', 'Max-Age=0', 'HttpOnly', 'SameSite=Lax'];
  if (isHttps(request)) parts.push('Secure');
  return parts.join('; ');
}

const PRIO_WEIGHT: Record<Priority, number> = { high: 0, mid: 1, low: 2 };

// Current period window for a fixed task (固定任务), inclusive, ending today.
// All dates are 'YYYY-MM-DD' strings compared lexically (ISO safe).
export function periodWindow(period: TaskPeriod | undefined, periodDays: number | undefined, today: string): { start: string; end: string } {
  const p = period || 'daily';
  if (p === 'daily') return { start: today, end: today };
  if (p === 'custom') {
    const n = periodDays && periodDays >= 1 ? periodDays : 1;
    const endMs = Date.parse(today + 'T00:00:00Z');
    const start = new Date(endMs - (n - 1) * 86400000).toISOString().slice(0, 10);
    return { start, end: today };
  }
  const dow = new Date(today + 'T00:00:00Z').getUTCDay(); // 0=Sunday
  if (p === 'weekly') {
    const back = (dow + 6) % 7; // days since Monday
    const start = new Date(Date.parse(today + 'T00:00:00Z') - back * 86400000).toISOString().slice(0, 10);
    return { start, end: today };
  }
  if (p === 'semimonthly') {
    const start = Number(today.slice(8, 10)) <= 15 ? today.slice(0, 7) + '-01' : today.slice(0, 7) + '-16';
    return { start, end: today };
  }
  if (p === 'monthly') return { start: today.slice(0, 7) + '-01', end: today };
  // halfyearly: Jan-Jun / Jul-Dec
  const start = Number(today.slice(5, 7)) <= 6 ? today.slice(0, 4) + '-01-01' : today.slice(0, 4) + '-07-01';
  return { start, end: today };
}

function fixedDone(t: Task, completions: Completion[], today: string): { done: boolean; doneAt: number | null } {
  const w = periodWindow(t.period, t.periodDays, today);
  let best: Completion | null = null;
  for (const c of completions) {
    if (c.taskId !== t.id) continue;
    if (c.date < w.start || c.date > w.end) continue;
    if (!best || c.at > best.at) best = c;
  }
  return { done: !!best, doneAt: best ? best.at : null };
}

export class RevoService {
  private readonly state: State;

  constructor(
    initialState: State,
    private readonly saveState: (state: State) => Promise<void>,
    private readonly loginLimiter: LoginRateLimiter,
  ) {
    // Each request owns a private mutable copy. Failed writes cannot poison a
    // Durable Object cache, and D1 requests never share in-memory state.
    this.state = cloneState(initialState);
  }

  async fetch(request: Request): Promise<Response> {
    return this.route(request);
  }

  private async persist(): Promise<void> {
    await this.saveState(cloneState(this.state));
  }

  private async sessionToken(request: Request): Promise<string | null> {
    const token = getCookie(request, COOKIE_NAME);
    if (!token) return null;
    const hash = await sha256Hex(token);
    const entry = this.state.sessions[hash];
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      delete this.state.sessions[hash];
      await this.persist();
      return null;
    }
    return hash;
  }

  private taskView(t: Task, today: string): Task {
    if (t.type !== 'daily') return { ...t };
    return { ...t, ...fixedDone(t, this.state.completions, today) };
  }

  private subtreeIds(rootId: string): Set<string> {
    const byParent = new Map<string, string[]>();
    for (const t of this.state.tasks) {
      if (t.parentId === null) continue;
      const list = byParent.get(t.parentId) ?? [];
      list.push(t.id);
      byParent.set(t.parentId, list);
    }
    const ids = new Set<string>();
    const stack = [rootId];
    while (stack.length) {
      const id = stack.pop() as string;
      if (ids.has(id)) continue;
      ids.add(id);
      for (const child of byParent.get(id) ?? []) stack.push(child);
    }
    return ids;
  }

  private async route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/api';
    const method = request.method;
    const state = this.state;

    const now = Date.now();
    let pruned = false;
    for (const [h, s] of Object.entries(state.sessions)) {
      if (s.expiresAt < now) { delete state.sessions[h]; pruned = true; }
    }
    if (pruned) await this.persist();

    const sessionHash = await this.sessionToken(request);
    const loggedIn = sessionHash !== null && state.account !== null;

    if (path === '/api/status' && method === 'GET') {
      return json({ registered: state.account !== null, loggedIn, username: loggedIn ? state.account!.username : null });
    }

    if (path === '/api/register' && method === 'POST') {
      if (state.account) return errResp('该实例已注册账户，注册入口已关闭', 409);
      const body = await request.json().catch(() => null);
      if (!body) return errResp('请求体不是合法 JSON');
      let username: string; let password: string;
      try { username = validUsername(body.username); password = validPassword(body.password); }
      catch (e) { return errResp(e instanceof ValidationError ? e.message : '参数不合法', 400); }
      const { salt, hash, iterations } = await hashPassword(password);
      state.account = { username, salt, hash, iterations, createdAt: Date.now() };
      const token = randomToken();
      const tokenHash = await sha256Hex(token);
      state.sessions[tokenHash] = { expiresAt: Date.now() + SESSION_TTL_MS };
      await this.persist();
      return json({ ok: true, username }, 201, { 'Set-Cookie': sessionCookie(token, request) });
    }

    if (path === '/api/login' && method === 'POST') {
      if (!state.account) return errResp('实例尚未注册账户', 409);
      const nowMs = Date.now();
      if (!(await this.loginLimiter.consume(nowMs))) return errResp('尝试过于频繁，请 15 分钟后再试', 429);
      const body = await request.json().catch(() => null);
      if (!body) return errResp('请求体不是合法 JSON');
      const username = typeof body.username === 'string' ? body.username : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const okUser = username === state.account.username;
      const okPass = await verifyPassword(password, state.account);
      if (!(okUser && okPass)) return errResp('用户名或密码错误', 401);
      await this.loginLimiter.reset(Date.now());
      const token = randomToken();
      const tokenHash = await sha256Hex(token);
      state.sessions[tokenHash] = { expiresAt: Date.now() + SESSION_TTL_MS };
      await this.persist();
      return json({ ok: true, username: state.account.username }, 200, { 'Set-Cookie': sessionCookie(token, request) });
    }

    if (path === '/api/logout' && method === 'POST') {
      if (sessionHash !== null) delete state.sessions[sessionHash];
      await this.persist();
      return json({ ok: true }, 200, { 'Set-Cookie': clearedCookie(request) });
    }

    if (!loggedIn) return errResp('未登录', 401);
    const account = state.account!;

    if (path === '/api/state' && method === 'GET') {
      const today = url.searchParams.get('today') ?? '';
      if (!isValidDate(today)) return errResp('today 参数不合法');
      const tasks = state.tasks.map(t => this.taskView(t, today));
      return json({ username: account.username, today, serverTime: Date.now(), tasks, completions: state.completions });
    }

    let m: RegExpExecArray | null;

    if (path === '/api/tasks' && method === 'POST') {
      const body = await request.json().catch(() => null);
      if (!body) return errResp('请求体不是合法 JSON');
      let type: TaskType; let text: string; let priority: Priority; let parentId: string | null;
      try {
        type = validType(body.type);
        text = validTaskText(body.text);
        priority = body.priority === undefined ? 'mid' : validPriority(body.priority);
        parentId = body.parentId == null ? null : String(body.parentId);
      } catch (e) { return errResp(e instanceof ValidationError ? e.message : '参数不合法', 400); }
      if (parentId !== null) {
        const parent = state.tasks.find(t => t.id === parentId);
        if (!parent) return errResp('父任务不存在', 404);
        if (parent.type !== 'long') return errResp('只有长期任务可以包含子任务', 400);
        if (parent.archived) return errResp('已归档任务不能添加子任务', 400);
        if (type !== 'long') return errResp('子任务必须是长期任务', 400);
      }
      const id = String(++state.seq);
      const task: Task = {
        id, type, parentId, text, priority,
        createdAt: Date.now(), order: state.seq,
        done: false, doneAt: null, archived: false,
      };
      try { applyPeriod(task, body.period, body.periodDays); applyRemindAt(task, body.remindAt); }
      catch (e) { return errResp(e instanceof ValidationError ? e.message : '参数不合法', 400); }
      state.tasks.push(task);
      await this.persist();
      return json({ task: this.taskView(task, todayOf(url)) }, 201);
    }

    if ((m = path.match(/^\/api\/tasks\/([^/]+)$/)) !== null) {
      const id = m[1];
      const task = state.tasks.find(t => t.id === id);
      if (!task) return errResp('任务不存在', 404);
      if (method === 'PATCH') {
        if (task.archived) return errResp('已归档任务不可编辑', 400);
        const body = await request.json().catch(() => null);
        if (!body) return errResp('请求体不是合法 JSON');
        try {
          if (body.text !== undefined) task.text = validTaskText(body.text);
          if (body.priority !== undefined) task.priority = validPriority(body.priority);
          if (body.period !== undefined || body.periodDays !== undefined) {
            applyPeriod(task,
              body.period !== undefined ? body.period : task.period,
              body.periodDays !== undefined ? body.periodDays : task.periodDays);
          }
          if (body.remindAt !== undefined) applyRemindAt(task, body.remindAt);
        } catch (e) { return errResp(e instanceof ValidationError ? e.message : '参数不合法', 400); }
        await this.persist();
        return json({ task: this.taskView(task, todayOf(url)) });
      }
      if (method === 'DELETE') {
        const ids = this.subtreeIds(task.id);
        state.tasks = state.tasks.filter(t => !ids.has(t.id));
        state.completions = state.completions.filter(c => !ids.has(c.taskId));
        await this.persist();
        return json({ ok: true, removed: [...ids] });
      }
    }

    if ((m = path.match(/^\/api\/tasks\/([^/]+)\/toggle$/)) !== null && method === 'POST') {
      const id = m[1];
      const task = state.tasks.find(t => t.id === id);
      if (!task) return errResp('任务不存在', 404);
      const body = await request.json().catch(() => null);
      if (!body) return errResp('请求体不是合法 JSON');
      const today = typeof body.today === 'string' ? body.today : '';
      if (!isValidDate(today)) return errResp('today 参数不合法');
      if (task.type === 'daily') {
        // 固定任务：完成 = 当前周期窗口内有一条完成记录
        const w = periodWindow(task.period, task.periodDays, today);
        const inWindow = state.completions
          .filter(c => c.taskId === task.id && c.date >= w.start && c.date <= w.end)
          .sort((a, b) => b.at - a.at);
        if (inWindow.length > 0) {
          const removeId = inWindow[0].id;
          state.completions = state.completions.filter(c => c.id !== removeId);
        } else {
          state.completions.push({ id: String(++state.seq), taskId: task.id, date: today, at: Date.now() });
        }
      } else if (!task.done) {
        task.done = true;
        task.doneAt = Date.now();
        for (const sid of this.subtreeIds(task.id)) {
          const st = state.tasks.find(t => t.id === sid);
          if (st) st.archived = true;
        }
        state.completions.push({ id: String(++state.seq), taskId: task.id, date: today, at: Date.now() });
      } else {
        task.done = false;
        task.doneAt = null;
        task.archived = false;
        for (const sid of this.subtreeIds(task.id)) {
          const st = state.tasks.find(t => t.id === sid);
          if (st) st.archived = false;
        }
        const mine = state.completions.filter(c => c.taskId === task.id).sort((a, b) => b.at - a.at);
        if (mine.length > 0) {
          const removeId = mine[0].id;
          state.completions = state.completions.filter(c => c.id !== removeId);
        }
      }
      await this.persist();
      return json({ task: this.taskView(task, today) });
    }

    if ((m = path.match(/^\/api\/tasks\/([^/]+)\/archive$/)) !== null && method === 'POST') {
      const id = m[1];
      const task = state.tasks.find(t => t.id === id);
      if (!task) return errResp('任务不存在', 404);
      const body = await request.json().catch(() => null);
      if (!body) return errResp('请求体不是合法 JSON');
      if (typeof body.archived !== 'boolean') return errResp('archived 必须为布尔值');
      if (body.archived) {
        for (const sid of this.subtreeIds(task.id)) {
          const st = state.tasks.find(t => t.id === sid);
          if (st) st.archived = true;
        }
      } else {
        task.archived = false;
        if (task.type !== 'daily' && task.done) {
          task.done = false;
          task.doneAt = null;
          const mine = state.completions.filter(c => c.taskId === task.id).sort((a, b) => b.at - a.at);
          if (mine.length > 0) {
            const removeId = mine[0].id;
            state.completions = state.completions.filter(c => c.id !== removeId);
          }
        }
      }
      await this.persist();
      return json({ ok: true });
    }

    if ((m = path.match(/^\/api\/tasks\/([^/]+)\/move$/)) !== null && method === 'POST') {
      const id = m[1];
      const task = state.tasks.find(t => t.id === id);
      if (!task) return errResp('任务不存在', 404);
      if (task.archived) return errResp('已归档任务不可移动', 400);
      const body = await request.json().catch(() => null);
      if (!body) return errResp('请求体不是合法 JSON');
      const parentId = body.parentId == null ? null : String(body.parentId);
      const index = body.index;
      if (parentId !== null) {
        if (parentId === task.id) return errResp('不能将任务移动到自己之下', 400);
        const parent = state.tasks.find(t => t.id === parentId);
        if (!parent) return errResp('父任务不存在', 404);
        if (parent.archived) return errResp('已归档任务不能包含子任务', 400);
        if (parent.type !== 'long' || task.type !== 'long') return errResp('只有长期任务可以嵌套', 400);
        if (this.subtreeIds(task.id).has(parentId)) return errResp('不能将任务移动到自己的子任务之下', 400);
      }
      if (!Number.isSafeInteger(index) || index < 0) return errResp('index 不合法', 400);
      const siblingsOf = (pid: string | null) => state.tasks
        .filter(t => t.parentId === pid && t.type === task.type && t.id !== task.id && !t.archived)
        .sort((a, b) => a.order - b.order);
      if (index > siblingsOf(parentId).length) return errResp('插入位置超出范围', 400);
      if (parentId !== null) {
        const depthOf = (t: Task): number => {
          let d = 0;
          let cur: Task | undefined = t;
          while (cur && cur.parentId !== null) {
            cur = state.tasks.find(x => x.id === cur.parentId);
            d += 1;
          }
          return d;
        };
        const heightOf = (t: Task): number => {
          let h = 0;
          for (const c of state.tasks.filter(x => x.parentId === t.id)) h = Math.max(h, 1 + heightOf(c));
          return h;
        };
        const parent = state.tasks.find(t => t.id === parentId)!;
        if (depthOf(parent) + 1 + heightOf(task) > 10) return errResp('嵌套层级超过上限', 400);
      }
      const oldParentId = task.parentId;
      task.parentId = parentId;
      const target = siblingsOf(parentId);
      target.splice(index, 0, task);
      target.forEach((t, i) => { t.order = i; });
      if (oldParentId !== parentId) siblingsOf(oldParentId).forEach((t, i) => { t.order = i; });
      await this.persist();
      return json({ ok: true });
    }

    if (path === '/api/export' && method === 'GET') {
      const today = url.searchParams.get('today') ?? new Date().toISOString().slice(0, 10);
      const fname = 'revo-export-' + (isValidDate(today) ? today : 'data') + '.json';
      const payload = {
        app: 'revo', version: 1, exportedAt: new Date().toISOString(),
        account: { username: account.username, createdAt: account.createdAt },
        tasks: state.tasks, completions: state.completions,
      };
      return new Response(JSON.stringify(payload, null, 2), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="' + fname + '"',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (path === '/api/import' && method === 'POST') {
      const len = Number(request.headers.get('Content-Length') ?? '0');
      if (len > IMPORT_LIMIT) return errResp('导入文件超过 2MB 上限', 413);
      const text = await request.text();
      if (new TextEncoder().encode(text).byteLength > IMPORT_LIMIT) return errResp('导入文件超过 2MB 上限', 413);
      let raw: unknown;
      try { raw = JSON.parse(text); } catch { return errResp('导入文件不是合法 JSON', 400); }
      let imported: { tasks: Task[]; completions: Completion[]; seq: number };
      try {
        imported = validateImport(raw) as { tasks: Task[]; completions: Completion[]; seq: number };
      } catch (e) {
        return errResp(e instanceof ValidationError ? e.message : '导入数据不合法', 400);
      }
      state.tasks = imported.tasks;
      state.completions = imported.completions;
      state.seq = Math.max(state.seq, imported.seq);
      await this.persist();
      return json({ ok: true, tasks: state.tasks.length, completions: state.completions.length });
    }

    if (path === '/api/account/username' && method === 'POST') {
      const body = await request.json().catch(() => null);
      if (!body) return errResp('请求体不是合法 JSON');
      try { account.username = validUsername(body.username); }
      catch (e) { return errResp(e instanceof ValidationError ? e.message : '参数不合法', 400); }
      await this.persist();
      return json({ ok: true, username: account.username });
    }

    if (path === '/api/account/password' && method === 'POST') {
      const body = await request.json().catch(() => null);
      if (!body) return errResp('请求体不是合法 JSON');
      const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
      let newPassword: string;
      try { newPassword = validPassword(body.newPassword); }
      catch (e) { return errResp(e instanceof ValidationError ? e.message : '参数不合法', 400); }
      if (!(await verifyPassword(currentPassword, account))) return errResp('当前密码不正确', 403);
      const { salt, hash, iterations } = await hashPassword(newPassword);
      account.salt = salt; account.hash = hash; account.iterations = iterations;
      await this.persist();
      return json({ ok: true });
    }

    if (path === '/api/clear' && method === 'POST') {
      const body = await request.json().catch(() => null);
      if (!body) return errResp('请求体不是合法 JSON');
      const username = typeof body.username === 'string' ? body.username : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (username !== account.username) return errResp('用户名或密码错误', 403);
      if (!(await verifyPassword(password, account))) return errResp('用户名或密码错误', 403);
      const cleared = emptyState();
      Object.assign(state, cleared);
      await this.persist();
      return json({ ok: true }, 200, { 'Set-Cookie': clearedCookie(request) });
    }

    return errResp('not found', 404);
  }
}

export function createMemoryLoginLimiter(): LoginRateLimiter {
  let count = 0;
  let resetAt = 0;
  return {
    async consume(now: number): Promise<boolean> {
      if (now >= resetAt) { count = 0; resetAt = now + 15 * 60 * 1000; }
      count++;
      return count <= 10;
    },
    async reset(_now: number): Promise<void> { count = 0; resetAt = 0; },
  };
}

function todayOf(url: URL): string {
  const t = url.searchParams.get('today');
  return isValidDate(t ?? '') ? (t as string) : new Date().toISOString().slice(0, 10);
}

export function apiError(message: string, status: number, code?: string): Response {
  return json(code ? { error: message, code } : { error: message }, status);
}

export function isStateConflict(error: unknown): boolean {
  return error instanceof StateConflictError;
}

export function isStateCorruption(error: unknown): boolean {
  return error instanceof StateCorruptionError;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function ensureStateVersion(state: unknown): state is State {
  if (!isRecord(state)) return false;
  const s = state;
  if (s.version !== 1 || !isRecord(s.sessions) || !Array.isArray(s.tasks) || !Array.isArray(s.completions) || !Number.isSafeInteger(s.seq) || (s.seq as number) < 0) return false;

  if (s.account !== null) {
    if (!isRecord(s.account) || typeof s.account.username !== 'string' || s.account.username.length < 1 || s.account.username.length > 32 ||
      typeof s.account.salt !== 'string' || !s.account.salt || typeof s.account.hash !== 'string' || !s.account.hash ||
      !Number.isSafeInteger(s.account.iterations) || (s.account.iterations as number) <= 0 || !finiteNumber(s.account.createdAt)) return false;
  }

  for (const [tokenHash, session] of Object.entries(s.sessions)) {
    if (!/^[a-f0-9]{64}$/.test(tokenHash) || !isRecord(session) || !finiteNumber(session.expiresAt)) return false;
  }

  const taskIds = new Set<string>();
  const tasksById = new Map<string, Record<string, unknown>>();
  let largestNumericId = 0;
  for (const task of s.tasks) {
    if (!isRecord(task) || typeof task.id !== 'string' || !task.id || taskIds.has(task.id) ||
      !['daily', 'once', 'long'].includes(task.type as string) ||
      (task.parentId !== null && typeof task.parentId !== 'string') || typeof task.text !== 'string' || task.text.trim().length < 1 || task.text.length > 500 ||
      !['high', 'mid', 'low'].includes(task.priority as string) || !finiteNumber(task.createdAt) || !finiteNumber(task.order) ||
      typeof task.done !== 'boolean' || (task.doneAt !== null && !finiteNumber(task.doneAt)) || typeof task.archived !== 'boolean') return false;
    taskIds.add(task.id);
    tasksById.set(task.id, task);
    const numericId = Number(task.id);
    if (Number.isSafeInteger(numericId) && numericId > largestNumericId) largestNumericId = numericId;
  }

  for (const task of tasksById.values()) {
    if (task.parentId === null) continue;
    const parent = tasksById.get(task.parentId as string);
    if (!parent || parent.type !== 'long' || task.type !== 'long') return false;
  }
  if ((s.seq as number) < largestNumericId) return false;

  const completionIds = new Set<string>();
  for (const completion of s.completions) {
    if (!isRecord(completion) || typeof completion.id !== 'string' || !completion.id || completionIds.has(completion.id) ||
      typeof completion.taskId !== 'string' || !taskIds.has(completion.taskId) || typeof completion.date !== 'string' || !isValidDate(completion.date) ||
      !finiteNumber(completion.at)) return false;
    completionIds.add(completion.id);
  }
  return true;
}

export { PRIO_WEIGHT };
