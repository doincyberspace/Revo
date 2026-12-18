import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const base = (process.env.REVO_BASE || 'http://localhost:8797').replace(/\/$/, '');
const fixturePath = fileURLToPath(new URL('../build/restart-fixture.json', import.meta.url));
const phase = process.argv[2];
if (phase !== 'prepare' && phase !== 'verify') {
  throw new Error('Usage: node scripts/verify-restart.mjs prepare|verify');
}
if (!['http://localhost:8797', 'http://127.0.0.1:8797'].includes(base)) {
  throw new Error('Restart verification is restricted to the isolated local single-file instance on port 8797');
}

async function call(route, { method = 'GET', body, cookie, expectedStatus = 200 } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(base + '/api' + route, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json();
  assert.equal(response.status, expectedStatus, `${method} ${route}: ${JSON.stringify(data)}`);
  return { data, response };
}

if (phase === 'prepare') {
  try {
    await readFile(fixturePath);
    throw new Error('A restart fixture already exists; verify or inspect that owned test before creating another');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const status = (await call('/status')).data;
  assert.equal(status.registered, false, 'Refusing to modify a registered instance');
  const username = 'restart-check';
  const password = randomUUID();
  const { response } = await call('/register', { method: 'POST', body: { username, password }, expectedStatus: 201 });
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie?.startsWith('revo_session='), 'Registration must issue a session cookie');
  const fixture = { base, username, password, cookie, taskText: 'Revo Worker restart ' + randomUUID() };
  await mkdir(new URL('../build/', import.meta.url), { recursive: true });
  // This is a freshly-created local test account; the ignored fixture is removed after cleanup.
  await writeFile(fixturePath, JSON.stringify(fixture), { flag: 'wx' });
  await call('/tasks', {
    method: 'POST', cookie, expectedStatus: 201,
    body: { text: fixture.taskText, type: 'once', priority: 'mid', parentId: null },
  });
  const state = (await call('/state?today=' + new Date().toISOString().slice(0, 10), { cookie })).data;
  assert.ok(state.tasks.some(task => task.text === fixture.taskText));
  console.log('PREPARED: authenticated local account and task persisted. Stop the managed Worker job, restart with the same D1 directory, then run verify.');
} else {
  const fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
  assert.equal(fixture.base, base, 'Restart verification must use the same origin');
  const status = (await call('/status', { cookie: fixture.cookie })).data;
  assert.equal(status.loggedIn, true, 'The old session must survive a complete Worker restart');
  assert.equal(status.username, fixture.username);
  const state = (await call('/state?today=' + new Date().toISOString().slice(0, 10), { cookie: fixture.cookie })).data;
  assert.ok(state.tasks.some(task => task.text === fixture.taskText), 'The task must survive a complete Worker restart');
  await call('/clear', {
    method: 'POST', cookie: fixture.cookie,
    body: { username: fixture.username, password: fixture.password },
  });
  const final = (await call('/status')).data;
  assert.equal(final.registered, false, 'Only the owned restart account should have been cleared');
  await unlink(fixturePath);
  console.log('PASS: session and task survived Worker restart; owned test account cleared and local fixture removed.');
}
