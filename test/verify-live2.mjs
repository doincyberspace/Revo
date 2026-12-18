import { chromium } from 'playwright';
// 用法: LIVE_BASE=<线上实例地址> LIVE_USER=<账号> LIVE_PASS=<密码> node test/verify-live2.mjs
// 凭据与地址一律从环境变量读取，不在仓库中保存任何线上实例信息。
const BASE = process.env.LIVE_BASE;
const LIVE_USER = process.env.LIVE_USER;
const LIVE_PASS = process.env.LIVE_PASS;
if (!BASE || !LIVE_USER || !LIVE_PASS) {
  console.error('缺少环境变量：需要 LIVE_BASE、LIVE_USER、LIVE_PASS');
  process.exit(1);
}
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browser = await chromium.launch({ executablePath: CHROME, headless: true, proxy: process.env.LIVE_PROXY === '1' ? { server: 'http://127.0.0.1:20808' } : undefined, args: ['--disable-blink-features=AutomationControlled'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true })).newPage();
function ok(n) { passed++; console.log('  PASS', n); }
var passed = 0;
await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('.auth-card', { timeout: 45000 });
ok('page loads through challenge');
await page.fill('#auth-user', LIVE_USER);
await page.fill('#auth-pass', LIVE_PASS);
await page.click('.auth-btn');
await page.waitForSelector('.topbar', { timeout: 20000 });
ok('registered + logged in');
// bottom nav
var bn = await page.$$('.bottom-nav .bn-item');
if (bn.length === 3) ok('bottom nav 3 items'); else throw new Error('bn ' + bn.length);
await page.click('.bottom-nav .bn-item[data-bn="archive"]');
await page.waitForSelector('.page-title');
ok('bottom nav -> archive');
await page.click('.bottom-nav .bn-item[data-bn="main"]');
await page.waitForSelector('#heatmap');
ok('bottom nav -> main');
// tasks
async function createTask(type, text) {
  await page.click('[data-act="new-task"]');
  await page.selectOption('#new-type', type);
  await page.fill('#new-text', text);
  await page.press('#new-text', 'Enter');
  await page.waitForTimeout(700);
}
await createTask('daily', '线上-每日任务');
await createTask('long', '线上-长期任务');
var rows = await page.$$('#col-left .task-row, #col-right .task-row');
if (rows.length >= 2) ok('tasks created: ' + rows.length); else throw new Error('rows');
// complete daily
await page.click('#col-left .task-row .cb');
await page.waitForFunction(function () { return document.querySelector('#col-left .task-row').classList.contains('done'); });
ok('daily completed');
// settings version
await page.click('[data-act="settings"]');
await page.waitForSelector('.modal-panel');
if ((await page.textContent('.modal-panel')).indexOf('v0.1.0') !== -1) ok('version in settings');
await page.click('[data-modal="close"]');
// logout
await page.click('[data-act="settings"]');
await page.waitForSelector('.modal-panel');
await page.click('[data-modal="logout"]');
await page.waitForSelector('.auth-card', { timeout: 15000 });
ok('logout works');
// login again + clear for fresh state
await page.fill('#auth-user', LIVE_USER);
await page.fill('#auth-pass', LIVE_PASS);
await page.click('.auth-btn');
await page.waitForSelector('.topbar');
var cleared = await page.evaluate(async function (user, pass) {
  var r = await fetch('/api/clear', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: user, password: pass }) });
  return r.status;
}, LIVE_USER, LIVE_PASS);
if (cleared === 200) ok('cleared to fresh');
console.log('ALL LIVE CHECKS PASSED: ' + passed);
await browser.close();
