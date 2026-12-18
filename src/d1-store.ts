import { emptyState, type State } from './types';
import { randomToken } from './auth';
import { ensureStateVersion, StateConflictError, StateCorruptionError, type LoginRateLimiter } from './revo-service';

const CHUNK_SIZE = 256 * 1024;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export interface D1Result<T = Record<string, unknown>> {
  results?: T[];
  success?: boolean;
  error?: string;
  meta?: { changes?: number; [key: string]: unknown };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export interface LoadedD1State {
  state: State;
  revision: number;
}

interface MetaRow {
  meta_id: number | null;
  schema_version: number | null;
  revision: number | null;
  writer_token: string | null;
  chunk_count: number | null;
  byte_length: number | null;
  chunk_part: number | null;
  chunk_payload: Uint8Array | ArrayBuffer | number[] | null;
}

function dbStatement(db: D1Database, sql: string, ...values: unknown[]): D1PreparedStatement {
  const statement = db.prepare(sql);
  return values.length ? statement.bind(...values) : statement;
}

function resultRows<T>(result: D1Result<T>, description: string): T[] {
  if (result.success === false) throw new Error(result.error || description);
  return result.results ?? [];
}

function jsonBytes(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

function chunkBytes(bytes: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
    chunks.push(bytes.slice(offset, Math.min(offset + CHUNK_SIZE, bytes.byteLength)));
  }
  return chunks.length ? chunks : [new Uint8Array(0)];
}

function blobBytes(value: MetaRow['chunk_payload']): Uint8Array {
  if (value instanceof Uint8Array) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (Array.isArray(value)) return Uint8Array.from(value);
  throw new StateCorruptionError('A persisted state chunk is not a binary value');
}

async function ensureSchema(db: D1Database): Promise<void> {
  try {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS revo_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        schema_version INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        writer_token TEXT NOT NULL,
        chunk_count INTEGER NOT NULL,
        byte_length INTEGER NOT NULL
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS revo_chunks (
        part INTEGER PRIMARY KEY,
        payload BLOB NOT NULL
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS revo_login_rate (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        attempts INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
      )`),
      db.prepare('INSERT OR IGNORE INTO revo_login_rate (id, attempts, reset_at) VALUES (1, 0, 0)'),
    ]);
  } catch {
    throw new StateCorruptionError('D1 schema is missing or incompatible');
  }
}

async function readStateRows(db: D1Database): Promise<MetaRow[]> {
  try {
    const result = await dbStatement(db, `
      SELECT
        m.id AS meta_id,
        m.schema_version AS schema_version,
        m.revision AS revision,
        m.writer_token AS writer_token,
        m.chunk_count AS chunk_count,
        m.byte_length AS byte_length,
        c.part AS chunk_part,
        c.payload AS chunk_payload
      FROM (SELECT 1 AS id) AS seed
      LEFT JOIN revo_meta AS m ON m.id = seed.id
      LEFT JOIN revo_chunks AS c ON 1 = 1
      ORDER BY c.part
    `).all<MetaRow>();
    return resultRows(result, 'D1 state read failed');
  } catch (error) {
    if (error instanceof StateCorruptionError) throw error;
    throw new StateCorruptionError('无法读取 D1 状态元数据或分块');
  }
}

function decodeState(rows: MetaRow[]): LoadedD1State | null {
  if (!rows.length) throw new StateCorruptionError('D1 state query returned no metadata row');
  const first = rows[0];
  if (first.meta_id === null) {
    if (rows.some(row => row.chunk_part !== null)) {
      throw new StateCorruptionError('发现没有元数据的遗留状态分块，未清理数据');
    }
    return null;
  }
  if (first.schema_version !== 1) throw new StateCorruptionError('D1 state schema version is unsupported');
  const revision = first.revision;
  const chunkCount = first.chunk_count;
  const byteLength = first.byte_length;
  if (!Number.isSafeInteger(revision) || (revision as number) < 0 || !first.writer_token || !Number.isSafeInteger(chunkCount) || (chunkCount as number) < 1 || !Number.isSafeInteger(byteLength) || (byteLength as number) < 1) {
    throw new StateCorruptionError('D1 state metadata is incomplete or invalid');
  }
  const chunks = rows.filter(row => row.chunk_part !== null);
  if (chunks.length !== chunkCount) throw new StateCorruptionError(`Expected ${chunkCount} state chunks but found ${chunks.length}`);
  const parts: Uint8Array[] = [];
  let total = 0;
  for (let index = 0; index < chunks.length; index++) {
    const row = chunks[index];
    if (row.chunk_part !== index) throw new StateCorruptionError(`State chunk sequence is broken at part ${index}`);
    const bytes = blobBytes(row.chunk_payload);
    parts.push(bytes);
    total += bytes.byteLength;
  }
  if (total !== byteLength) throw new StateCorruptionError(`State byte length mismatch: expected ${byteLength}, found ${total}`);
  const all = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { all.set(part, offset); offset += part.byteLength; }
  let decoded: string;
  try { decoded = decoder.decode(all); }
  catch { throw new StateCorruptionError('Stored Revo state is not valid UTF-8'); }
  let parsed: unknown;
  try { parsed = JSON.parse(decoded); }
  catch { throw new StateCorruptionError('Stored Revo state is not valid JSON'); }
  if (!ensureStateVersion(parsed)) throw new StateCorruptionError('Stored Revo state has an unsupported or invalid version');
  return { state: parsed, revision: revision as number };
}

async function initializeEmptyState(db: D1Database): Promise<void> {
  const bytes = jsonBytes(emptyState());
  const chunks = chunkBytes(bytes);
  const batch = [
    dbStatement(db, `INSERT OR IGNORE INTO revo_meta
      (id, schema_version, revision, writer_token, chunk_count, byte_length)
      VALUES (1, 1, 0, 'bootstrap', ?, ?)`, chunks.length, bytes.byteLength),
    dbStatement(db, `INSERT OR IGNORE INTO revo_chunks (part, payload)
      SELECT 0, ?
      WHERE EXISTS (
        SELECT 1 FROM revo_meta
        WHERE id = 1 AND schema_version = 1 AND revision = 0
          AND writer_token = 'bootstrap' AND chunk_count = 1 AND byte_length = ?
      )`, chunks[0], bytes.byteLength),
  ];
  try { await db.batch(batch); }
  catch { throw new Error('D1 state initialization failed'); }
}

async function loadState(db: D1Database): Promise<LoadedD1State> {
  let decoded = decodeState(await readStateRows(db));
  if (decoded) return decoded;
  await initializeEmptyState(db);
  decoded = decodeState(await readStateRows(db));
  if (!decoded) throw new StateCorruptionError('D1 state metadata was not created');
  return decoded;
}

async function saveState(db: D1Database, snapshot: LoadedD1State, state: State): Promise<void> {
  const bytes = jsonBytes(state);
  const chunks = chunkBytes(bytes);
  const nextRevision = snapshot.revision + 1;
  if (!Number.isSafeInteger(nextRevision)) throw new Error('D1 state revision is exhausted');
  const token = randomToken();
  const statements: D1PreparedStatement[] = [
    dbStatement(db, `UPDATE revo_meta
      SET revision = ?, writer_token = ?, chunk_count = ?, byte_length = ?
      WHERE id = 1 AND schema_version = 1 AND revision = ?
      RETURNING revision`, nextRevision, token, chunks.length, bytes.byteLength, snapshot.revision),
    dbStatement(db, `DELETE FROM revo_chunks
      WHERE EXISTS (SELECT 1 FROM revo_meta WHERE id = 1 AND writer_token = ?)`, token),
  ];
  for (let part = 0; part < chunks.length; part++) {
    statements.push(dbStatement(db, `INSERT INTO revo_chunks (part, payload)
      SELECT ?, ?
      WHERE EXISTS (SELECT 1 FROM revo_meta WHERE id = 1 AND writer_token = ?)`, part, chunks[part], token));
  }
  const results = await db.batch(statements);
  const committed = results[0] ? resultRows(results[0], 'D1 state compare-and-swap failed') : [];
  if (committed.length !== 1) throw new StateConflictError();
  snapshot.revision = nextRevision;
}

function createLoginLimiter(db: D1Database): LoginRateLimiter {
  return {
    async consume(now: number): Promise<boolean> {
      const result = await dbStatement(db, `
        INSERT INTO revo_login_rate (id, attempts, reset_at)
        VALUES (1, 1, ?)
        ON CONFLICT(id) DO UPDATE SET
          attempts = CASE WHEN revo_login_rate.reset_at <= ? THEN 1 ELSE revo_login_rate.attempts + 1 END,
          reset_at = CASE WHEN revo_login_rate.reset_at <= ? THEN ? ELSE revo_login_rate.reset_at END
        RETURNING attempts
      `, now + LOGIN_WINDOW_MS, now, now, now + LOGIN_WINDOW_MS).all<{ attempts: number }>();
      const rows = resultRows(result, 'D1 login rate counter update failed');
      if (rows.length !== 1 || !Number.isSafeInteger(rows[0].attempts)) throw new Error('D1 login rate counter did not return an attempt count');
      return rows[0].attempts <= LOGIN_MAX_ATTEMPTS;
    },
    async reset(_now: number): Promise<void> {
      const result = await dbStatement(db, 'UPDATE revo_login_rate SET attempts = 0 WHERE id = 1').all();
      if (result.success === false) throw new Error(result.error || 'D1 login rate reset failed');
    },
  };
}

export class D1StateStore {
  constructor(private readonly db: D1Database) {}

  async load(): Promise<LoadedD1State> {
    await ensureSchema(this.db);
    return loadState(this.db);
  }

  async save(snapshot: LoadedD1State, state: State): Promise<void> {
    return saveState(this.db, snapshot, state);
  }

  loginLimiter(): LoginRateLimiter {
    return createLoginLimiter(this.db);
  }
}
