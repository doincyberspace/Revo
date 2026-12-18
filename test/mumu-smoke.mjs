// MuMu smoke driver for the native APK. Temporary test script - deleted after verification.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const ADB = 'C:/DSED/APPDATA/MuMuPlayer/nx_main/adb.exe';
const SER = '127.0.0.1:16384';
const URL = 'http://10.0.2.2:8797';
const USER = 'mumu-test';
const PASS = 'Test123456';
const SHOTS = 'shots';
const BASE = 'http://127.0.0.1:8797';

function adb(...args) {
  const r = spawnSync(ADB, ['-s', SER, ...args], { timeout: 30000, encoding: 'utf8', shell: false });
  if (r.error) throw r.error;
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function dump() {
  adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml');
  const r = adb('shell', 'cat', '/sdcard/ui.xml');
  return r.out;
}
function decodeEntities(s) {
  return s.replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ');
}
function parse(xml) {
  const nodes = xml.match(/<node [^>]+\/>/g) || [];
  const out = [];
  for (const n of nodes) {
    const attr = (name) => decodeEntities((n.match(new RegExp(name + '="([^"]*)"')) || [])[1] || '');
    out.push({ text: attr('text'), cls: attr('class'), bounds: attr('bounds'), rid: attr('resource-id') });
  }
  return out;
}
function center(b) {
  const m = b.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
  if (!m) return null;
  return { x: Math.round((+m[1] + +m[3]) / 2), y: Math.round((+m[2] + +m[4]) / 2) };
}
function tap(c) { adb('shell', 'input', 'tap', String(c.x), String(c.y)); }
function type(s) { adb('shell', 'input', 'text', s); }
function shot(name) {
  const r = spawnSync(ADB, ['-s', SER, 'exec-out', 'screencap', '-p'], { timeout: 30000, maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout || r.stdout.length < 1000) throw new Error('screencap failed: ' + r.stderr);
  fs.writeFileSync(`${SHOTS}/${name}`, r.stdout);
  console.log('  shot', name, r.stdout.length, 'bytes');
}
function findText(xml, needle, exact = false) {
  return parse(xml).filter((n) => (exact ? n.text === needle : n.text.includes(needle)) && n.bounds !== '[0,0][0,0]');
}
/** Find the row node for a task text: exact, then prefix, then contains - each only if unique. */
function pickRow(xml, needle) {
  const exact = findText(xml, needle, true);
  if (exact.length === 1) return exact[0];
  const prefix = findText(xml, needle).filter((n) => n.text.startsWith(needle));
  if (prefix.length === 1) return prefix[0];
  const contains = findText(xml, needle);
  if (contains.length === 1) return contains[0];
  return null;
}
/** Find a task row, scrolling up first if it scrolled off-screen. */
async function findRow(needle) {
  let row = pickRow(dump(), needle);
  if (row) return row;
  for (let i = 0; i < 5; i++) {
    adb('shell', 'input', 'swipe', '1200', '400', '1200', '900', '300'); // scroll up
    await sleep(800);
    row = pickRow(dump(), needle);
    if (row) return row;
  }
  throw new Error(`row not found for "${needle}" even after scrolling up`);
}
async function waitForText(needle, timeoutMs = 15000, exact = false) {
  const t0 = Date.now();
  let swipes = 0;
  while (Date.now() - t0 < timeoutMs) {
    const hits = findText(dump(), needle, exact);
    if (hits.length) return hits;
    if (swipes < 3 && Date.now() - t0 > 3000 * (swipes + 1)) {
      adb('shell', 'input', 'swipe', '1200', '800', '1200', '300', '300');
      swipes++;
      await sleep(700);
    }
    await sleep(600);
  }
  throw new Error('timeout waiting for text: ' + needle);
}
/** Long-press drag: DOWN, pause for long-press, MOVE steps, UP. */
async function longPressDrag(from, to, steps = 10) {
  adb('shell', 'input', 'motionevent', 'DOWN', String(from.x), String(from.y));
  await sleep(900); // long-press fires (~500ms)
  for (let i = 1; i <= steps; i++) {
    const x = Math.round(from.x + ((to.x - from.x) * i) / steps);
    const y = Math.round(from.y + ((to.y - from.y) * i) / steps);
    adb('shell', 'input', 'motionevent', 'MOVE', String(x), String(y));
    await sleep(130);
  }
  adb('shell', 'input', 'motionevent', 'UP', String(to.x), String(to.y));
  await sleep(2500);
}
async function createTask(addBtnIndex, text) {
  let addBtns = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    addBtns = parse(dump()).filter((n) => n.text === '＋' && n.bounds !== '[0,0][0,0]');
    if (addBtns.length >= 3) break;
    adb('shell', 'input', 'swipe', '1200', '900', '1200', '400', '300'); // scroll down to reveal lower sections
    await sleep(900);
  }
  if (addBtns.length < 3) throw new Error('expected 3 section add buttons, got ' + addBtns.length);
  tap(center(addBtns[addBtnIndex].bounds));
  await sleep(1200);
  const fields = parse(dump()).filter((n) => n.cls.includes('EditText'));
  const tField = fields.find((n) => !n.text.includes('周期'));
  tap(center(tField.bounds)); await sleep(400);
  type(text);
  await sleep(400);
  const dlgBtn = findText(dump(), '创建', true)[0];
  if (!dlgBtn) throw new Error('创建 button not found for ' + text);
  tap(center(dlgBtn.bounds));
  await sleep(2500);
  await waitForText(text, 10000);
}
/** Server-side state check (host -> local server). */
async function apiState() {
  const login = await fetch(BASE + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const res = await fetch(BASE + '/api/state?today=2026-12-06', { headers: { cookie } });
  return res.json();
}

let passed = 0;
function ok(msg) { passed++; console.log('  PASS', msg); }

// Reset the local instance to unregistered so every run starts fresh.
{
  const login = await fetch(BASE + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  await fetch(BASE + '/api/clear', {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  const st = await (await fetch(BASE + '/api/status')).json();
  if (st.registered !== false) throw new Error('failed to reset instance: ' + JSON.stringify(st));
  console.log('instance reset to unregistered');
}

// 0. fresh start: local instance already reset to unregistered; stale cookie on device must 401 -> login page
adb('shell', 'am', 'force-stop', 'com.revo.app');
await sleep(800);
adb('shell', 'am', 'start', '-n', 'com.revo.app/.MainActivity');
await sleep(3000);
await waitForText('服务器地址');
ok('login page shown (stale cookie cleared)');

// 1. fill + login -> 409 -> register
let xml = dump();
const urlField = parse(xml).find((n) => n.cls.includes('EditText') && n.text.includes('服务器地址'));
tap(center(urlField.bounds)); await sleep(500);
type(URL); await sleep(400);
xml = dump();
const userField = parse(xml).find((n) => n.cls.includes('EditText') && n.text.includes('用户名'));
tap(center(userField.bounds)); await sleep(500);
type(USER); await sleep(400);
xml = dump();
const passField = parse(xml).find((n) => n.cls.includes('EditText') && n.text.includes('密码'));
tap(center(passField.bounds)); await sleep(500);
type(PASS); await sleep(400);
shot('mumu-02-login-filled.png');
tap(center(findText(dump(), '登录', true)[0].bounds));
await sleep(2500);
let regHits = await waitForText('注册');
ok('register button appears after 409');
tap(center(regHits[0].bounds));
await sleep(3500);
await waitForText('固定任务', 20000);
await waitForText('主页');
shot('mumu-03-main.png');
ok('registered and landed on main page');

// 2. create fixed task
await createTask(0, '固定任务A');
shot('mumu-04-fixed-created.png');
ok('fixed task created');

// 3. create two once tasks, verify order
await createTask(1, '单次任务B');
await createTask(1, '单次任务C');
xml = dump();
const bRow = await findRow('单次任务B');
const cRow = await findRow('单次任务C');
if (center(bRow.bounds).y >= center(cRow.bounds).y) throw new Error('expected B above C before reorder');
ok('once tasks B above C (insertion order)');

// 4. long-press drag B below C -> order becomes C, B
await longPressDrag(center(bRow.bounds), { x: center(cRow.bounds).x, y: center(cRow.bounds).y + 90 });
xml = dump();
const b2 = await findRow('单次任务B');
const c2 = await findRow('单次任务C');
if (center(b2.bounds).y <= center(c2.bounds).y) throw new Error('expected C above B after reorder, got B above C');
shot('mumu-05-reordered.png');
ok('drag reorder: C above B after dragging B down');
const st1 = await apiState();
const once = st1.tasks.filter((t) => t.type === 'once' && !t.archived).sort((a, b) => a.order - b.order);
if (once.map((t) => t.text).join(',') !== '单次任务C,单次任务B') throw new Error('server order wrong: ' + JSON.stringify(once.map((t) => t.text)));
ok('server order field updated (C first)');

// 5. create long tasks X, Y; nest Y under X via drag with horizontal offset
await createTask(2, '长期任务X');
await createTask(2, '长期任务Y');
xml = dump();
const xRow = await findRow('长期任务X');
const yRow = await findRow('长期任务Y');
await longPressDrag(center(yRow.bounds), { x: center(xRow.bounds).x + 120, y: center(xRow.bounds).y + 60 });
const st2 = await apiState();
const y = st2.tasks.find((t) => t.text === '长期任务Y');
const x = st2.tasks.find((t) => t.text === '长期任务X');
if (!y || !x || y.parentId !== x.id) throw new Error('Y not nested under X: ' + JSON.stringify({ y, x }));
shot('mumu-06-nested.png');
ok('drag nesting: Y.parentId === X.id (server verified)');

// 6. archive fixed task A via 📦 button nearest its row
const aRow = await findRow('固定任务A');
const boxes = parse(dump()).filter((n) => n.text === '📦' && n.bounds !== '[0,0][0,0]');
let best = null, bestDist = Infinity;
for (const bx of boxes) {
  const dist = Math.abs(center(bx.bounds).y - center(aRow.bounds).y);
  if (dist < bestDist) { bestDist = dist; best = bx; }
}
if (!best || bestDist > 200) throw new Error('archive button not near 固定任务A (dist ' + bestDist + ')');
tap(center(best.bounds));
await sleep(2500);
if (findText(dump(), '固定任务A').length !== 0) throw new Error('固定任务A still on main after archive');
shot('mumu-07-archived.png');
ok('archive: 固定任务A disappeared from main');

// 7. archive page: 3 sections, restore
tap(center(findText(dump(), '归档', true)[0].bounds));
await sleep(2500);
await waitForText('固定任务A', 10000);
shot('mumu-08-archive-page.png');
ok('archive page lists 固定任务A');
tap(center(findText(dump(), '还原', true)[0].bounds));
await sleep(2500);
if (findText(dump(), '固定任务A').length !== 0) throw new Error('固定任务A still in archive after restore');
ok('restore removes task from archive page');

// 8. back to main, kill + relaunch -> session persists
tap(center(findText(dump(), '主页', true)[0].bounds));
await sleep(2500);
await waitForText('固定任务A', 10000);
ok('task back on main after restore');
adb('shell', 'am', 'force-stop', 'com.revo.app');
await sleep(1000);
adb('shell', 'am', 'start', '-n', 'com.revo.app/.MainActivity');
await sleep(3500);
await waitForText('固定任务A', 15000);
shot('mumu-09-session-persisted.png');
ok('kill + relaunch keeps login (session persisted)');

// 9. settings page + logout
tap(center(findText(dump(), '设置', true)[0].bounds));
await sleep(2500);
let logoutHits = findText(dump(), '退出登录', true);
for (let i = 0; i < 4 && !logoutHits.length; i++) {
  adb('shell', 'input', 'swipe', '1200', '800', '1200', '300', '300'); // scroll down
  await sleep(900);
  logoutHits = findText(dump(), '退出登录', true);
}
if (!logoutHits.length) throw new Error('logout button not found even after scrolling');
shot('mumu-10-settings.png');
ok('settings page with logout visible');
tap(center(findText(dump(), '退出登录', true)[0].bounds));
await sleep(2500);
const confirmHits = findText(dump(), '确认').length ? findText(dump(), '确认') : findText(dump(), '确定');
if (confirmHits.length) { tap(center(confirmHits[0].bounds)); await sleep(2500); }
await waitForText('服务器地址', 15000);
shot('mumu-11-logged-out.png');
ok('logout returns to login page');

console.log('MUMU SMOKE RESULT:', passed, 'passed');
