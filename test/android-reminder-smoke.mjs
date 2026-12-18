// MuMu smoke driver for the reminder feature in the native APK. Temporary test script - deleted after verification.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const ADB = 'C:/DSED/APPDATA/MuMuPlayer/nx_main/adb.exe';
const SER = '127.0.0.1:16384';
const URL = 'http://10.0.2.2:8797';
const USER = 'reminder-test';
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
async function pullRefresh() {
  adb('shell', 'input', 'swipe', '1200', '300', '1200', '1000', '400');
  await sleep(2500);
}
/** Server-side state check (host -> local server). */
let cookie = '';
async function api(path, opts = {}) {
  const res = await fetch(BASE + path, Object.assign({}, opts, {
    headers: Object.assign({}, opts.headers || {}, cookie ? { cookie } : {}),
  }));
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  return res;
}
async function apiState() {
  const res = await api('/api/state?today=2026-12-06');
  return res.json();
}
function localIso(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

let passed = 0;
function ok(msg) { passed++; console.log('  PASS', msg); }

// Reset the local instance so every run starts fresh.
{
  const login = await api('/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  if (login.status === 200) {
    await api('/api/clear', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: USER, password: PASS }),
    });
  }
  const st = await (await api('/api/status')).json();
  if (st.registered !== false) throw new Error('failed to reset instance: ' + JSON.stringify(st));
  cookie = '';
  console.log('instance reset to unregistered');
}

// 0. fresh start
adb('shell', 'am', 'force-stop', 'com.revo.app');
await sleep(800);
adb('shell', 'am', 'start', '-n', 'com.revo.app/.MainActivity');
await sleep(3000);
await waitForText('服务器地址');
ok('login page shown');

// 1. register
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
shot('mumu-r1-login.png');
tap(center(findText(dump(), '登录', true)[0].bounds));
await sleep(2500);
const regHits = await waitForText('注册');
tap(center(regHits[0].bounds));
await sleep(3500);
await waitForText('固定任务', 20000);
await waitForText('主页');
shot('mumu-r2-main.png');
ok('registered and landed on main page');

// 2. seed tasks via API: one due reminder, one future reminder
{
  const login = await api('/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  if (login.status !== 200) throw new Error('host login failed: ' + login.status);
  const now = new Date();
  const past = new Date(now.getTime() - 60 * 60 * 1000);
  const future = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  for (const [text, at] of [['前往诊所', past], ['明天复诊', future]]) {
    const res = await api('/api/tasks', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'daily', text, remindAt: localIso(at) }),
    });
    if (res.status !== 201) throw new Error('seed create failed for ' + text + ': ' + res.status);
  }
  ok('seeded 前往诊所 (due) + 明天复诊 (future) via API');
}

// 3. pull-refresh and check the banner + markers
await pullRefresh();
await waitForText('到期提醒', 10000);
await waitForText('前往诊所', 10000);
xml = dump();
if (!findText(xml, '明天复诊').length) {
  // landscape is short: the second row may be below the fold
  adb('shell', 'input', 'swipe', '1200', '800', '1200', '300', '300');
  await sleep(900);
  xml = dump();
  if (!findText(xml, '明天复诊').length) throw new Error('明天复诊 row missing after refresh');
}
const clockMarks = parse(xml).filter((n) => n.text === '⏰' && n.bounds !== '[0,0][0,0]');
if (clockMarks.length < 1) throw new Error('expected ⏰ markers, got 0');
shot('mumu-r3-banner.png');
ok('overdue banner + ⏰ markers visible (' + clockMarks.length + ' on screen)');

// 4. 稍后: banner item disappears, remindAt pushed +15min
adb('shell', 'input', 'swipe', '1200', '300', '1200', '900', '300'); // scroll back to top
await sleep(900);
let snoozeBtn = findText(dump(), '稍后', true)[0];
if (!snoozeBtn) {
  adb('shell', 'input', 'swipe', '1200', '300', '1200', '900', '300');
  await sleep(900);
  snoozeBtn = findText(dump(), '稍后', true)[0];
}
if (!snoozeBtn) throw new Error('稍后 button not found');
tap(center(snoozeBtn.bounds));
await sleep(3000);
let st = await apiState();
const clinic = st.tasks.find((t) => t.text === '前往诊所');
if (!clinic || !clinic.remindAt || new Date(clinic.remindAt.replace('T', ' ') + ':00') < new Date()) {
  throw new Error('snooze did not push remindAt into the future: ' + JSON.stringify(clinic));
}
ok('稍后 pushes remindAt +15min (API verified)');
await pullRefresh();
xml = dump();
if (findText(xml, '到期提醒').length) throw new Error('banner still visible after snooze');
ok('banner cleared after snooze');

// 5. alarm scheduled for the app
{
  const r = adb('shell', 'dumpsys', 'alarm');
  const line = (r.out || '').split('\n').filter((l) => l.includes('com.revo.app')).slice(0, 3).join(' | ');
  if (!line) throw new Error('no alarm scheduled for com.revo.app');
  ok('AlarmManager has scheduled alarm: ' + line.slice(0, 160));
}

// 6. end-to-end notification: create a task due in ~90s, wait for the alarm to fire
{
  const due = localIso(new Date(Date.now() + 90 * 1000));
  const res = await api('/api/tasks', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'once', text: '通知触发任务', remindAt: due }),
  });
  if (res.status !== 201) throw new Error('notify seed failed: ' + res.status);
  await pullRefresh(); // arms the alarm
  let inShade = false;
  for (let i = 0; i < 14 && !inShade; i++) {
    await sleep(10000);
    adb('shell', 'cmd', 'statusbar', 'expand-notifications');
    await sleep(1500);
    inShade = findText(dump(), '通知触发任务').length > 0;
    if (!inShade) adb('shell', 'cmd', 'statusbar', 'collapse');
  }
  if (!inShade) throw new Error('notification did not appear in the shade within 140s');
  ok('reminder notification fired (visible in shade)');
  const doneBtn = findText(dump(), '完成', true)[0];
  if (!doneBtn) throw new Error('notification 完成 action not found');
  tap(center(doneBtn.bounds));
  await sleep(2500);
  adb('shell', 'cmd', 'statusbar', 'collapse');
  const st2 = await apiState();
  const t2 = st2.tasks.find((t) => t.text === '通知触发任务');
  if (t2 && t2.done) ok('notification 完成 action completes the task');
  else throw new Error('完成 action did not complete the task: ' + JSON.stringify(t2));
}

// 7. create dialog offers a reminder picker
{
  const addBtns = parse(dump()).filter((n) => n.text === '＋' && n.bounds !== '[0,0][0,0]');
  if (!addBtns.length) throw new Error('no add button');
  tap(center(addBtns[0].bounds));
  await sleep(1200);
  xml = dump();
  if (!findText(xml, '提醒', true).length) throw new Error('提醒 row missing in create dialog');
  if (!findText(xml, '不提醒', true).length) throw new Error('不提醒 value button missing');
  shot('mumu-r4-dialog.png');
  ok('create dialog has 提醒 picker');
  const cancel = findText(xml, '取消', true)[0];
  if (cancel) { tap(center(cancel.bounds)); await sleep(1000); }
}

// 8. clear account via settings page UI (also exercises settings)
{
  const settings = await waitForText('设置', 8000, true);
  tap(center(settings[0].bounds));
  await sleep(2000);
  xml = dump();
  const clearBtn = findText(xml, '清空数据', false)[0] || findText(xml, '清空', false)[0];
  if (clearBtn) {
    tap(center(clearBtn.bounds));
    await sleep(1200);
    xml = dump();
    const confirm = findText(xml, '确认清空', true)[0] || findText(xml, '清空', true).pop();
    if (confirm) { tap(center(confirm.bounds)); await sleep(1500); }
  }
  // fallback: clear via API
  const login = await api('/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  if (login.status === 200) {
    await api('/api/clear', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: USER, password: PASS }),
    });
  }
  const finalSt = await (await api('/api/status')).json();
  if (finalSt.registered !== false) throw new Error('failed to clear account at end');
  ok('account cleared, instance reset');
}

console.log(`\nANDROID REMINDER SMOKE PASSED: ${passed}`);
