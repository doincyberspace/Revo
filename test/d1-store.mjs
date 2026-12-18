import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const temp = await mkdtemp(join(tmpdir(), 'revo-d1-test-'));
const TWO_MIB = 2 * 1024 * 1024;
let miniflare;

try {
  const built = await build({
    entryPoints: [join(root, 'src/d1.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    write: false,
  });
  const bundle = built.outputFiles[0].text;
  const bundleUrl = 'data:text/javascript;base64,' + Buffer.from(bundle).toString('base64');
  const { handleD1Request } = await import(bundleUrl);
  assert.equal(typeof handleD1Request, 'function', 'bundled d1 API exports handleD1Request');

  miniflare = new Miniflare({
    workers: [{
      config: {
        name: 'revo',
        compatibilityDate: '2026-01-01',
        env: { REVO_DB: { type: 'd1', id: 'revo-d1-test-db' } },
        manifest: {
          mainModule: 'index.js',
          modules: {
            'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ready"); } };' },
          },
        },
      },
    }],
    resourcePersistencePath: join(temp, 'persist'),
    logRequests: false,
  });
  await miniflare.ready;
  const db = await miniflare.getD1Database('REVO_DB');

  function makeRequest(path, { method = 'GET', body, cookie, origin } = {}) {
    const headers = new Headers();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    if (origin) headers.set('Origin', origin);
    return new Request('https://revo.test' + path, {
      method,
      headers,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  const api = (path, options = {}, binding = db) => handleD1Request(makeRequest(path, options), { REVO_DB: binding });
  const readRows = async (sql, ...params) => {
    const statement = db.prepare(sql);
    const result = await (params.length ? statement.bind(...params) : statement).all();
    assert.notEqual(result.success, false, result.error || 'D1 test query failed');
    return result.results ?? [];
  };

  const missingBinding = await handleD1Request(makeRequest('/api/status'), {});
  assert.equal(missingBinding.status, 503);
  assert.deepEqual(await missingBinding.json(), { error: 'REVO_DB D1 binding is not configured', code: 'CONFIGURATION_ERROR' });
  const crossOrigin = await api('/api/status', { origin: 'https://attacker.test' });
  assert.equal(crossOrigin.status, 403, 'cross-origin API requests are rejected before touching D1');

  // Simulate two cold requests that both observe the database before either
  // request can initialize application state.
  const [initA, initB] = await Promise.all([api('/api/status'), api('/api/status')]);
  assert.equal(initA.status, 200);
  assert.equal(initB.status, 200);
  assert.deepEqual(await initA.json(), { registered: false, loggedIn: false, username: null });
  assert.equal((await api('/api/status/')).status, 200, 'API path normalization preserves trailing-slash routes');
  const initCounts = await readRows('SELECT (SELECT COUNT(*) FROM revo_meta) AS meta_count, (SELECT COUNT(*) FROM revo_chunks) AS chunk_count');
  assert.equal(initCounts[0].meta_count, 1, 'parallel initialization creates one metadata row');
  assert.equal(initCounts[0].chunk_count, 1, 'parallel initialization creates one empty state chunk');
  console.log('PASS: cold D1 initialization and missing-binding/origin responses');
  function readBarrier(database, expectedReaders) {
    let readers = 0;
    let release;
    const gate = new Promise(resolveGate => { release = resolveGate; });
    function wrap(statement, sql) {
      return {
        bind(...values) { return wrap(statement.bind(...values), sql); },
        async all(...args) {
          const result = await statement.all(...args);
          if (sql.includes('LEFT JOIN revo_chunks AS c')) {
            readers++;
            if (readers === expectedReaders) release();
            await gate;
          }
          return result;
        },
      };
    }
    return {
      prepare(sql) {
        const statement = database.prepare(sql);
        return sql.includes('LEFT JOIN revo_chunks AS c') ? wrap(statement, sql) : statement;
      },
      batch(statements) { return database.batch(statements); },
    };
  }

  // Both register requests read revision 0 before either CAS can proceed.
  const barrierDb = readBarrier(db, 2);
  const registrations = await Promise.all([
    api('/api/register', { method: 'POST', body: { username: 'd1owner', password: 'd1pass123' } }, barrierDb),
    api('/api/register', { method: 'POST', body: { username: 'd1owner', password: 'd1pass123' } }, barrierDb),
  ]);
  assert.equal(registrations.filter(response => response.status === 201).length, 1, 'exactly one concurrent registration commits');
  const registrationLoser = registrations.find(response => response.status !== 201);
  assert.equal(registrationLoser.status, 409);
  assert.deepEqual(await registrationLoser.json(), { error: '状态已被其他请求更新，请刷新后重试', code: 'STATE_CONFLICT' });
  const winner = registrations.find(response => response.status === 201);
  const cookie = winner.headers.get('Set-Cookie').split(';', 1)[0];
  const [metaAfterRegister] = await readRows('SELECT revision, chunk_count FROM revo_meta WHERE id = 1');
  assert.equal(metaAfterRegister.revision, 1);
  const regChunks = await readRows('SELECT part, payload FROM revo_chunks ORDER BY part');
  assert.equal(regChunks.length, metaAfterRegister.chunk_count, 'failed CAS did not delete or append committed chunks');
  assert.deepEqual(regChunks.map(row => row.part), [0]);
  console.log('PASS: concurrent registration uses CAS and preserves chunks on conflict');

  // Every API invocation constructs a fresh service. The count must still be
  // shared atomically by D1, including simultaneous attempts.
  const wrongAttempts = await Promise.all(Array.from({ length: 12 }, () => api('/api/login', {
    method: 'POST', body: { username: 'd1owner', password: 'incorrect123' },
  })));
  assert.equal(wrongAttempts.filter(response => response.status === 401).length, 10, 'the first ten parallel attempts are accepted for password checking');
  assert.equal(wrongAttempts.filter(response => response.status === 429).length, 2, 'attempts above ten are throttled atomically');
  const [rateAfterBurst] = await readRows('SELECT attempts FROM revo_login_rate WHERE id = 1');
  assert.equal(rateAfterBurst.attempts, 12, 'attempt counter persisted across request instances');
  await db.prepare('UPDATE revo_login_rate SET reset_at = 0 WHERE id = 1').all();
  const successfulLogin = await api('/api/login', { method: 'POST', body: { username: 'd1owner', password: 'd1pass123' } });
  assert.equal(successfulLogin.status, 200, 'valid login remains possible after a throttled burst');
  const [rateAfterSuccess] = await readRows('SELECT attempts FROM revo_login_rate WHERE id = 1');
  assert.equal(rateAfterSuccess.attempts, 0, 'successful login resets persisted attempt counter');
  const badAfterReset = await Promise.all(Array.from({ length: 11 }, () => api('/api/login', {
    method: 'POST', body: { username: 'd1owner', password: 'incorrect123' },
  })));
  assert.equal(badAfterReset.filter(response => response.status === 401).length, 10);
  assert.equal(badAfterReset.filter(response => response.status === 429).length, 1);
  console.log('PASS: D1 login throttling is persistent, atomic, and resets after success');

  function makeTasks(count, repeat) {
    const text = '中😀x'.repeat(repeat);
    return Array.from({ length: count }, (_, index) => ({
      id: String(index + 1), type: 'once', parentId: null, text, priority: 'mid',
      createdAt: 1700000000000 + index, order: index + 1, done: false, doneAt: null, archived: false,
    }));
  }

  let nearPayload;
  let nearText;
  let nearBytes = 0;
  let lowerRepeat = 0;
  let upperRepeat = 100;
  const targetBytes = Math.floor(TWO_MIB * 0.96);
  while (lowerRepeat <= upperRepeat) {
    const repeat = Math.floor((lowerRepeat + upperRepeat) / 2);
    const candidate = { tasks: makeTasks(2700, repeat), completions: [] };
    const candidateText = JSON.stringify(candidate);
    const candidateBytes = Buffer.byteLength(candidateText, 'utf8');
    if (candidateBytes <= targetBytes) {
      nearPayload = candidate;
      nearText = candidateText;
      nearBytes = candidateBytes;
      lowerRepeat = repeat + 1;
    } else {
      upperRepeat = repeat - 1;
    }
  }
  if (nearBytes > TWO_MIB) {
    throw new Error(`near-limit fixture unexpectedly exceeds 2 MiB: ${nearBytes}`);
  }
  assert.ok(nearBytes >= Math.floor(TWO_MIB * 0.94), `valid fixture is near 2 MiB (${nearBytes} UTF-8 bytes)`);
  const importedNearLimit = await api('/api/import', { method: 'POST', body: nearText, cookie });
  assert.equal(importedNearLimit.status, 200, `legal import near 2 MiB accepted (${nearBytes} bytes)`);
  const [afterLargeMeta] = await readRows('SELECT chunk_count, byte_length, revision FROM revo_meta WHERE id = 1');
  assert.ok(afterLargeMeta.chunk_count > 1, 'large imported state spans 256 KiB chunks');
  const stateResponse = await api('/api/state?today=2026-01-01', { cookie });
  assert.equal(stateResponse.status, 200);
  const persistedState = await stateResponse.json();
  assert.equal(persistedState.tasks.length, nearPayload.tasks.length);
  assert.equal(persistedState.tasks[0].text, nearPayload.tasks[0].text, 'Chinese and emoji survive a UTF-8 chunk boundary round-trip');
  assert.equal(persistedState.tasks.at(-1).text, nearPayload.tasks.at(-1).text);
  console.log(`PASS: ${nearBytes} UTF-8 byte import round-trips Chinese/emoji over ${afterLargeMeta.chunk_count} chunks`);

  const beforeOversizeRevision = afterLargeMeta.revision;
  const overLimitText = nearText + ' '.repeat(TWO_MIB + 1 - nearBytes);
  assert.equal(Buffer.byteLength(overLimitText, 'utf8'), TWO_MIB + 1);
  const oversize = await api('/api/import', { method: 'POST', body: overLimitText, cookie });
  assert.equal(oversize.status, 413, 'UTF-8 payload above 2 MiB is rejected');
  const [afterOversizeMeta] = await readRows('SELECT revision FROM revo_meta WHERE id = 1');
  assert.equal(afterOversizeMeta.revision, beforeOversizeRevision, 'oversize import does not commit or overwrite state');
  const afterOversizeState = await (await api('/api/state?today=2026-01-01', { cookie })).json();
  assert.equal(afterOversizeState.tasks.length, nearPayload.tasks.length, 'oversize import leaves previously imported tasks intact');
  console.log('PASS: UTF-8 over-limit import is rejected without overwriting data');

  const [beforeFailureMeta] = await readRows('SELECT revision, chunk_count FROM revo_meta WHERE id = 1');
  const beforeFailureChunks = await readRows('SELECT part, payload FROM revo_chunks ORDER BY part');
  await db.prepare(`CREATE TRIGGER fail_revo_chunk_part_one BEFORE INSERT ON revo_chunks
    WHEN NEW.part = 1 BEGIN SELECT RAISE(ABORT, 'injected chunk write failure'); END`).all();
  const failingPayload = { tasks: makeTasks(700, 40), completions: [] };
  const failedBatch = await api('/api/import', { method: 'POST', body: failingPayload, cookie });
  assert.equal(failedBatch.status, 500, 'a failed D1 chunk write returns storage error');
  assert.deepEqual(await failedBatch.json(), { error: 'Revo 持久化暂时不可用，请稍后重试', code: 'STORAGE_ERROR' });
  const [afterFailureMeta] = await readRows('SELECT revision, chunk_count FROM revo_meta WHERE id = 1');
  const afterFailureChunks = await readRows('SELECT part, payload FROM revo_chunks ORDER BY part');
  assert.deepEqual(afterFailureMeta, beforeFailureMeta, 'failed D1 batch rolls metadata update back');
  assert.deepEqual(afterFailureChunks, beforeFailureChunks, 'failed D1 batch rolls chunk delete/inserts back');
  await db.prepare('DROP TRIGGER fail_revo_chunk_part_one').all();
  console.log('PASS: batch chunk-write failure rolls metadata and chunks back atomically');

  const [beforeLogoutFailure] = await readRows('SELECT revision FROM revo_meta WHERE id = 1');
  await db.prepare(`CREATE TRIGGER fail_revo_chunk_delete BEFORE DELETE ON revo_chunks
    BEGIN SELECT RAISE(ABORT, 'injected chunk delete failure'); END`).all();
  const failedLogout = await api('/api/logout', { method: 'POST', cookie });
  assert.equal(failedLogout.status, 500, 'logout does not report success when D1 commit fails');
  assert.equal(failedLogout.headers.get('Set-Cookie'), null, 'failed logout never returns a cleared-cookie response');
  assert.deepEqual(await failedLogout.json(), { error: 'Revo 持久化暂时不可用，请稍后重试', code: 'STORAGE_ERROR' });
  assert.deepEqual(await readRows('SELECT revision FROM revo_meta WHERE id = 1'), [beforeLogoutFailure]);
  assert.equal((await api('/api/state?today=2026-01-01', { cookie })).status, 200, 'failed logout leaves prior session usable');
  await db.prepare('DROP TRIGGER fail_revo_chunk_delete').all();
  const logout = await api('/api/logout', { method: 'POST', cookie });
  assert.equal(logout.status, 200);
  assert.equal((await logout.json()).ok, true);
  assert.match(logout.headers.get('Set-Cookie') ?? '', /^revo_session=;.*Max-Age=0/);
  assert.equal((await api('/api/state?today=2026-01-01', { cookie })).status, 401, 'successful logout commits session deletion before replying');
  console.log('PASS: logout returns cookies only after D1 commit and revokes the session');

  // Remove an interior chunk to simulate corruption. A read must report the
  // gap and preserve every remaining byte rather than resetting the state.
  const [corruptMetaBefore] = await readRows('SELECT revision, chunk_count FROM revo_meta WHERE id = 1');
  await db.prepare('DELETE FROM revo_chunks WHERE part = 1').all();
  const chunksBeforeCorruptionRead = await readRows('SELECT part, payload FROM revo_chunks ORDER BY part');
  const corruptRead = await api('/api/status');
  assert.equal(corruptRead.status, 500);
  assert.deepEqual(await corruptRead.json(), { error: 'Revo 持久化状态损坏，未修改现有数据；请检查 D1 数据完整性', code: 'STATE_CORRUPT' });
  const [metaAfterCorruptionRead] = await readRows('SELECT revision, chunk_count FROM revo_meta WHERE id = 1');
  const chunksAfterCorruptionRead = await readRows('SELECT part, payload FROM revo_chunks ORDER BY part');
  assert.deepEqual(metaAfterCorruptionRead, corruptMetaBefore);
  assert.deepEqual(chunksAfterCorruptionRead, chunksBeforeCorruptionRead, 'corrupt read does not clear or repair stored chunks');
  console.log('PASS: missing chunk is reported without clearing persisted data');

  const stateFixture = {
    version: 1,
    account: { username: 'd1owner', salt: 'fixture-salt', hash: 'fixture-hash', iterations: 100000, createdAt: 1 },
    sessions: {}, tasks: [], completions: [], seq: 0,
  };
  const malformedStates = [
    { ...stateFixture, sessions: [] },
    { ...stateFixture, sessions: { ['a'.repeat(64)]: { expiresAt: 'never' } } },
    { ...stateFixture, tasks: [null] },
  ];
  for (const [index, malformedState] of malformedStates.entries()) {
    const payload = Buffer.from(JSON.stringify(malformedState), 'utf8');
    await db.batch([
      db.prepare('DELETE FROM revo_chunks'),
      db.prepare(`UPDATE revo_meta SET revision = revision + 1, writer_token = ?, chunk_count = 1, byte_length = ? WHERE id = 1`)
        .bind(`test-corruption-${index}`, payload.byteLength),
      db.prepare('INSERT INTO revo_chunks (part, payload) VALUES (0, ?)').bind(payload),
    ]);
    const metaBeforeShapeRead = await readRows('SELECT revision, writer_token, chunk_count, byte_length FROM revo_meta WHERE id = 1');
    const chunksBeforeShapeRead = await readRows('SELECT part, payload FROM revo_chunks ORDER BY part');
    const malformedShapeRead = await api('/api/status');
    assert.equal(malformedShapeRead.status, 500, `invalid complete JSON fixture ${index} is rejected`);
    assert.deepEqual(await malformedShapeRead.json(), { error: 'Revo 持久化状态损坏，未修改现有数据；请检查 D1 数据完整性', code: 'STATE_CORRUPT' });
    assert.deepEqual(await readRows('SELECT revision, writer_token, chunk_count, byte_length FROM revo_meta WHERE id = 1'), metaBeforeShapeRead);
    assert.deepEqual(await readRows('SELECT part, payload FROM revo_chunks ORDER BY part'), chunksBeforeShapeRead, 'invalid state is preserved for recovery and never auto-reset');
  }
  console.log('PASS: malformed sessions/task JSON is rejected without resetting complete chunks');

  console.log('ALL D1 STORE TESTS PASSED');
} finally {
  if (miniflare) await miniflare.dispose();
  await rm(temp, { recursive: true, force: true });
}
