/* In-emulator e2e via raw CDP WebSocket (WebView Browser domain is limited). */
import { execSync } from 'node:child_process';

const ADB = 'C:\\DSED\\APPDATA\\MuMuPlayer\\nx_main\\adb.exe';
const S = '127.0.0.1:16384';
const BASE = 'http://10.0.2.2:8787';
const DEVTOOLS = 'http://127.0.0.1:9222';

function sh(cmd) { return execSync(cmd, { encoding: 'utf8', shell: true, timeout: 60000 }); }
function shot(name) {
  try { sh('"' + ADB + '" -s ' + S + ' exec-out screencap -p > "C:\\\\Users\\\\DOIN\\\\Documents\\\\DeepSeek Harness\\\\Revo\\\\shots\\\\' + name + '.png"'); console.log('  shot', name); }
  catch (e) { console.log('  shot fail', name); }
}
function adb(args) { return sh('"' + ADB + '" -s ' + S + ' ' + args); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

var passed = 0;
function ok(n) { passed++; console.log('  PASS', n); }

// reset instance if registered
var stNow = await (await fetch('http://localhost:8787/api/status')).json();
if (stNow.registered) {
  var creds = [['owner', 'revo12345'], ['demo', 'secret123']];
  for (var ci = 0; ci < creds.length; ci++) {
    var l = await fetch('http://localhost:8787/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: creds[ci][0], password: creds[ci][1] }) });
    if (l.status === 200) {
      var ck = l.headers.get('set-cookie').split(';')[0];
      await fetch('http://localhost:8787/api/clear', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: ck }, body: JSON.stringify({ username: creds[ci][0], password: creds[ci][1] }) });
      break;
    }
  }
}
console.log('instance fresh');

// forward to current app pid's devtools socket
try { adb('forward --remove tcp:9222'); } catch {}
var appPid = adb('shell pidof com.revo.app').trim();
if (appPid) adb('forward tcp:9222 localabstract:webview_devtools_remote_' + appPid);
await sleep(2000);
// find page target
var targets = await (await fetch(DEVTOOLS + '/json/list')).json();
var page = targets.find(function (t) { return t.type === 'page' && t.url.indexOf('10.0.2.2') !== -1; });
if (!page) throw new Error('no page target');
var ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(function (resolve, reject) { ws.onopen = resolve; ws.onerror = reject; });
var msgId = 0;
var pending = {};
ws.onmessage = function (ev) {
  var m = JSON.parse(ev.data);
  if (m.id && pending[m.id]) { pending[m.id](m); delete m.id; }
};
function send(method, params) {
  return new Promise(function (resolve) {
    var id = ++msgId;
    pending[id] = resolve;
    ws.send(JSON.stringify({ id: id, method: method, params: params || {} }));
  });
}
async function evalJs(expr) {
  var r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result && r.result.exceptionDetails) throw new Error('eval error: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 200));
  return r.result && r.result.result ? r.result.result.value : undefined;
}
async function waitFor(expr, timeout) {
  var t = Date.now();
  while (Date.now() - t < (timeout || 15000)) {
    try { if (await evalJs(expr)) return; } catch (e) {}
    await sleep(500);
  }
  throw new Error('waitFor timeout: ' + expr.slice(0, 60));
}

await send('Page.enable');
await send('Page.reload');
await sleep(2500);
await waitFor("!!document.querySelector('.auth-card') && document.querySelector('.auth-desc').textContent.indexOf('您已成功部署') !== -1");
ok('register page shown in emulator');
await shot('app-01-register');

// register
await evalJs("document.querySelector('#auth-user').value='owner'; document.querySelector('#auth-user').dispatchEvent(new Event('input',{bubbles:true}));");
await evalJs("document.querySelector('#auth-pass').value='revo12345'; document.querySelector('#auth-pass').dispatchEvent(new Event('input',{bubbles:true}));");
await evalJs("document.querySelector('.auth-btn').click()");
await waitFor("!!document.querySelector('.topbar')");
ok('register + auto-login in emulator');

// create tasks
async function createTask(type, text, parent) {
  await evalJs("document.querySelector('[data-act=\"new-task\"]').click()");
  await sleep(300);
  await evalJs("var t=document.querySelector('#new-type'); t.value='" + type + "'; t.dispatchEvent(new Event('change',{bubbles:true}));");
  if (parent) { await evalJs("var p=document.querySelector('#new-parent'); p.value='" + parent + "';"); }
  await evalJs("var i=document.querySelector('#new-text'); i.value='" + text + "'; i.dispatchEvent(new Event('input',{bubbles:true}));");
  await evalJs("i=document.querySelector('#new-text'); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));");
  await sleep(900);
}
await createTask('daily', '模拟器-每日任务');
await createTask('once', '模拟器-单次任务');
await createTask('long', '模拟器-长期任务');
var longId = await evalJs("document.querySelector('#col-right .task-row').getAttribute('data-id')");
await createTask('long', '模拟器-子任务', longId);
var rows = await evalJs("document.querySelectorAll('#col-left .task-row, #col-right .task-row').length");
if (rows >= 4) ok('tasks created in emulator: ' + rows); else throw new Error('rows ' + rows);
await shot('app-02-main');

// complete daily -> heatmap
await evalJs("document.querySelector('#col-left .task-row .cb').click()");
await waitFor("document.querySelector('#col-left .task-row').classList.contains('done')");
var colored = await evalJs("Array.prototype.slice.call(document.querySelectorAll('#heatmap .hm-cell')).filter(function(c){return /c[1-4]/.test(c.className);}).length");
if (colored >= 1) ok('heatmap colored: ' + colored); else throw new Error('no colored cell');
await shot('app-03-done');

// complete once -> archive
await evalJs("Array.prototype.slice.call(document.querySelectorAll('#col-left .task-row')).find(function(r){return r.textContent.indexOf('模拟器-单次任务')!==-1;}).querySelector('.cb').click()");
await sleep(1000);
await evalJs("location.hash='#/archive'");
await sleep(1500);
var archText = await evalJs("document.querySelector('#app').textContent");
if (archText.indexOf('模拟器-单次任务') !== -1) ok('archive shows task'); else throw new Error('not archived');
await shot('app-04-archive');
await evalJs("location.hash='#/'");
await sleep(1500);

// export: API returns json + attachment; anchor click must stay in webview (DownloadManager)
var ex = await evalJs("(async function(){ var r = await fetch('/api/export?today=' + new Date().toISOString().slice(0,10)); var t = await r.text(); var j = null; try { j = JSON.parse(t); } catch (e) {} return { status: r.status, cd: r.headers.get('Content-Disposition') || '', app: j && j.app, tasks: j && j.tasks ? j.tasks.length : -1 }; })()");
if (ex && ex.status === 200 && ex.cd.indexOf('attachment') !== -1 && ex.app === 'revo' && ex.tasks >= 3) ok('export API json + attachment: ' + ex.cd + ' tasks=' + ex.tasks);
else throw new Error('export api bad: ' + JSON.stringify(ex));
var urlBefore = await evalJs("location.href");
await evalJs("document.querySelector('[data-act=\"settings\"]').click()");
await sleep(400);
await evalJs("document.querySelector('[data-modal=\"export\"]').click()");
await sleep(2500);
var urlAfter = await evalJs("location.href");
var authed = await evalJs("!!(document.querySelector('.topbar') || document.querySelector('.modal-panel'))");
if (urlAfter === urlBefore && authed) ok('export click stayed in webview (DownloadManager)');
else throw new Error('export navigated: ' + urlBefore + ' -> ' + urlAfter + ' authed=' + authed);
await evalJs("var b = document.querySelector('[data-modal=\"close\"]'); if (b) b.click();");
await sleep(400);
await shot('app-04b-export');

// logout
await evalJs("document.querySelector('[data-act=\"settings\"]').click()");
await sleep(400);
await evalJs("document.querySelector('[data-modal=\"logout\"]').click()");
await waitFor("!!document.querySelector('.auth-card') && document.querySelector('.auth-card').textContent.indexOf('登录')!==-1");
ok('logout -> login page');
await shot('app-05-logout');

// login again
await evalJs("document.querySelector('#auth-user').value='owner'; document.querySelector('#auth-user').dispatchEvent(new Event('input',{bubbles:true}));");
await evalJs("document.querySelector('#auth-pass').value='revo12345'; document.querySelector('#auth-pass').dispatchEvent(new Event('input',{bubbles:true}));");
await evalJs("document.querySelector('.auth-btn').click()");
await waitFor("!!document.querySelector('.topbar')");
ok('re-login in emulator');
await sleep(4500); // allow periodic cookie flush

// kill + relaunch -> cookie persistence (fresh CDP target)
adb('shell am force-stop com.revo.app');
await sleep(2000);
adb('shell am start -n com.revo.app/.MainActivity --es url "' + BASE + '"');
await sleep(7000);
adb('forward --remove tcp:9222');
var page2 = null;
for (var attempt = 0; attempt < 10 && !page2; attempt++) {
  await sleep(4000);
  var pid2 = adb('shell pidof com.revo.app').trim();
  if (!pid2) continue;
  try { adb('forward --remove tcp:9222'); } catch {}
  adb('forward tcp:9222 localabstract:webview_devtools_remote_' + pid2);
  await sleep(1500);
  try {
    var targets2 = await (await fetch(DEVTOOLS + '/json/list')).json();
    page2 = targets2.find(function (t) { return t.type === 'page' && t.url.indexOf('10.0.2.2') !== -1; });
  } catch (e) {}
}
if (!page2) throw new Error('no page target after relaunch');
var ws2 = new WebSocket(page2.webSocketDebuggerUrl);
await new Promise(function (resolve, reject) { ws2.onopen = resolve; ws2.onerror = reject; });
var pending2 = {};
var id2 = 0;
ws2.onmessage = function (ev) { var m = JSON.parse(ev.data); if (m.id && pending2[m.id]) { pending2[m.id](m); delete m.id; } };
function send2(method, params) { return new Promise(function (resolve) { var id = ++id2; pending2[id] = resolve; ws2.send(JSON.stringify({ id: id, method: method, params: params || {} })); }); }
async function eval2(expr) {
  var r = await send2('Runtime.evaluate', { expression: expr, returnByValue: true });
  return r.result && r.result.result ? r.result.result.value : undefined;
}
var loggedIn = await eval2("!!document.querySelector('.topbar') && document.body.textContent.indexOf('模拟器-每日任务')!==-1");
if (loggedIn) ok('cookie persisted after force-stop + relaunch'); else {
  // maybe needs reload
  await send2('Page.reload');
  await sleep(3000);
  loggedIn = await eval2("!!document.querySelector('.topbar') && document.body.textContent.indexOf('模拟器-每日任务')!==-1");
  if (loggedIn) ok('cookie persisted after reload'); else throw new Error('not logged in after relaunch');
}
await shot('app-06-persisted');

console.log('ALL APP CHECKS PASSED: ' + passed);
ws.close(); ws2.close();
process.exit(0);
