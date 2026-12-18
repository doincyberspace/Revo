/* Revo end-to-end regression — system Chrome headless via Playwright. */
import { chromium, request } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const baseFromEnv = (process.env.REVO_BASE || '').trim();
const BASE = (baseFromEnv || 'http://localhost:8787').replace(/\/+$/, '');
const BASE_URL = new URL(BASE);
const originName = BASE_URL.host.replace(/[^a-zA-Z0-9._-]+/g, '-');
const shotsOverride = (process.env.REVO_SHOTS || '').trim();
const shots = shotsOverride ? (isAbsolute(shotsOverride) ? shotsOverride : resolve(root, shotsOverride)) : join(root, 'shots', originName);
const CHROME = (process.env.REVO_CHROME || '').trim() || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROXY = (process.env.REVO_PROXY || '').trim();
const proxyOption = PROXY ? { server: PROXY } : undefined;
const apiOptions = { timeout: 20000, ...(proxyOption ? { proxy: proxyOption } : {}) };
mkdirSync(shots, { recursive: true });

let passed = 0;
const checkNames = [];
const screenshots = [];
const healthIssues = [];
const pageErrors = [];
const reportFacts = {};
let browser = null;
let ctx = null;
let page = null;
let independentApi = null;
let replayApi = null;
let ownedAccount = null;
let cleanupAttempted = false;
let cleanupSucceeded = false;
let failure = null;
let cleanupError = null;
let offlineWindow = false;
const startedAt = Date.now();

function endpoint(path) { return new URL(path, BASE_URL.origin).href; }
function ok(name) { passed++; checkNames.push(name); console.log('  PASS', name); }
async function shot(targetPage, name) {
  const path = join(shots, name + '.png');
  await targetPage.screenshot({ path, fullPage: true });
  screenshots.push(path);
  console.log('  shot', path);
}
function isRequiredStaticPath(pathname) {
  return pathname === '/' || pathname === '/index.html' || pathname === '/app.js' || pathname === '/style.css' ||
    pathname === '/sw.js' || pathname === '/manifest.webmanifest' || pathname.startsWith('/icons/');
}
function waitForApiResponse(pathname, method) {
  return page.waitForResponse(function (response) {
    try { return new URL(response.url()).pathname === pathname && response.request().method() === method; }
    catch (_) { return false; }
  }, { timeout: 20000 });
}
async function runUiActionAndWait(pathname, method, action) {
  const responsePromise = waitForApiResponse(pathname, method);
  try { await action(); return await responsePromise; }
  catch (error) { responsePromise.catch(function () {}); throw error; }
}
async function openSettingsUi() {
  const navSettings = page.locator('.bottom-nav a[data-bn="settings"]');
  if (await navSettings.isVisible()) await navSettings.click();
  else await page.click('[data-act="settings"]');
  await page.waitForSelector('.settings-page');
}
function waitForApiMatch(pattern, method) {
  return page.waitForResponse(function (response) {
    try { return pattern.test(new URL(response.url()).pathname) && response.request().method() === method; }
    catch (_) { return false; }
  }, { timeout: 20000 });
}
async function apiState(api, date) {
  return api.get(endpoint('/api/state?today=' + encodeURIComponent(date)), { timeout: 20000 });
}
async function assertJsonAttachment(response, label) {
  assert.equal(response.status(), 200, label + ' status');
  const headers = response.headers();
  assert.match(headers['content-type'] || '', /^application\/json(?:\s*;|$)/i, label + ' JSON Content-Type');
  assert.match(headers['content-disposition'] || '', /attachment/i, label + ' attachment disposition');
  assert.match(headers['content-disposition'] || '', /\.json(?:"|;|$)/i, label + ' JSON filename');
  return response.json();
}
async function disposeApi(api) {
  if (!api) return;
  try { await api.dispose(); }
  catch (error) { if (!cleanupError) cleanupError = 'API context dispose failed: ' + error.message; }
}

try {
  if (process.env.REVO_E2E_ALLOW_RESET !== '1') throw new Error('Refusing to run destructive fresh-instance e2e without REVO_E2E_ALLOW_RESET=1');
  const launchOptions = { executablePath: CHROME, headless: true };
  if (proxyOption) launchOptions.proxy = proxyOption;
  browser = await chromium.launch(launchOptions);
  ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  page = await ctx.newPage();
  page.on('dialog', dialog => { console.log('  DIALOG:', dialog.type(), dialog.message()); dialog.dismiss().catch(() => {}); });
  page.on('pageerror', error => pageErrors.push({ message: error.message }));
  page.on('response', response => {
    let url;
    try { url = new URL(response.url()); } catch (_) { return; }
    if (url.origin !== BASE_URL.origin) return;
    const status = response.status();
    if ((url.pathname === '/api' || url.pathname.startsWith('/api/')) && status >= 500) healthIssues.push({ type: 'api-5xx', status, path: url.pathname });
    else if (isRequiredStaticPath(url.pathname) && status >= 400) healthIssues.push({ type: 'static-http-error', status, path: url.pathname });
  });
  page.on('requestfailed', req => {
    let url;
    try { url = new URL(req.url()); } catch (_) { return; }
    if (url.origin !== BASE_URL.origin || offlineWindow || !isRequiredStaticPath(url.pathname)) return;
    const errorText = req.failure() ? req.failure().errorText : 'unknown';
    if (errorText === 'net::ERR_ABORTED') return; // Navigations intentionally cancel in-flight resources.
    healthIssues.push({ type: 'static-request-failed', path: url.pathname, error: errorText });
  });

  // 0. Refuse to touch an already registered instance.
  const initialStatusResponse = await ctx.request.get(endpoint('/api/status'), { timeout: 20000 });
  assert.equal(initialStatusResponse.status(), 200, 'initial status endpoint available');
  const initialStatus = await initialStatusResponse.json();
  assert.equal(initialStatus.registered, false, 'fresh instance unregistered');
  assert.equal(initialStatus.loggedIn, false, 'fresh instance logged out');
  console.log('0. fresh instance ok');
  independentApi = await request.newContext(apiOptions);
  const unauthState = await apiState(independentApi, new Date().toISOString().slice(0, 10));
  assert.equal(unauthState.status(), 401, 'independent no-cookie API context is unauthenticated');

  // 1. register
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.auth-card', { timeout: 15000 });
  assert.equal((await page.textContent('.auth-sub')).includes('欢迎使用 Revo'), true);
  const desc = await page.textContent('.auth-desc');
  assert.equal(desc.includes('您已成功部署您的 Revo 实例。请在本实例注册您的账户。一个实例只能注册一个账户。'), true, 'register copy exact');
  await shot(page, '01-register');
  await page.fill('#auth-user', 'demo');
  await page.fill('#auth-pass', 'secret123');
  const registerResponse = await runUiActionAndWait('/api/register', 'POST', () => page.click('.auth-btn'));
  if (registerResponse.status() === 201) ownedAccount = { username: 'demo', password: 'secret123' };
  assert.equal(registerResponse.status(), 201, 'register returns 201');
  await page.waitForSelector('.topbar', { timeout: 15000 });
  ok('register + auto-login');

  // 2. registration closed
  const re = await independentApi.post(endpoint('/api/register'), { data: { username: 'evil', password: 'secret456' }, timeout: 20000 });
  assert.equal(re.status(), 409, 'second register rejected 409');
  console.log('  PASS registration closed (409)'); passed++; checkNames.push('registration closed (409)');

  // 3. logout + wrong password + login
  const firstLogout = await ctx.request.post(endpoint('/api/logout'), { timeout: 20000 });
  assert.equal(firstLogout.status(), 200, 'initial logout succeeds');
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.auth-card', { timeout: 15000 });
  assert.equal((await page.textContent('.auth-card')).includes('忘记密码'), false, 'no forgot-password link');
  await shot(page, '02-login');
  await page.fill('#auth-user', 'demo'); await page.fill('#auth-pass', 'wrongpass'); await page.click('.auth-btn');
  await page.waitForFunction(() => document.querySelector('#auth-error').textContent.length > 0);
  assert.equal((await page.textContent('#auth-error')).includes('用户名或密码错误'), true, 'login error shown inline');
  ok('login error inline');
  await page.fill('#auth-pass', 'secret123');
  await runUiActionAndWait('/api/login', 'POST', () => page.click('.auth-btn'));
  await page.waitForSelector('.topbar', { timeout: 15000 });
  ok('login success');

  // 3.5 top nav + settings page (desktop: top bar only, bottom nav hidden)
  const topLinks = await page.$$('.topnav a');
  assert.equal(topLinks.length, 3, 'top nav has 3 links');
  assert.equal(await page.locator('.bottom-nav').isVisible(), false, 'desktop hides bottom nav');
  await page.click('.topnav a[href="#/archive"]'); await page.waitForSelector('.page-title');
  assert.equal((await page.textContent('.page-title')).includes('已被归档的任务'), true, 'top nav -> archive');
  await page.click('.topnav a[href="#/"]'); await page.waitForSelector('#heatmap');
  await page.click('.topnav a[href="#/settings"]'); await page.waitForSelector('.settings-page');
  assert.equal((await page.textContent('.settings-page')).includes('数据导入与导出'), true, 'settings page rows');
  await page.click('[data-modal="close"]'); await page.waitForSelector('#heatmap');
  ok('top nav navigation + settings page');

  // 4. create tasks
  async function createTask(type, text, parent, period) {
    await page.click('[data-act="new-task"]'); await page.waitForSelector('#newbar.open'); await page.selectOption('#new-type', type);
    if (type === 'daily' && period) await page.selectOption('#new-period', period);
    if (parent) await page.selectOption('#new-parent', parent);
    await page.fill('#new-text', text);
    const response = await runUiActionAndWait('/api/tasks', 'POST', () => page.press('#new-text', 'Enter'));
    assert.equal(response.status(), 201, 'task create returns 201: ' + text);
    await page.waitForFunction(expected => Array.from(document.querySelectorAll('.task-row .task-text')).some(el => el.textContent.includes(expected)), text);
  }
  await createTask('daily', '每日喝水'); await createTask('once', '买牛奶'); await createTask('long', '学英语');
  const longId = await page.locator('#col-right .task-row', { hasText: '学英语' }).getAttribute('data-id');
  assert.ok(longId, 'long task ID available for nesting');
  await createTask('long', '背单词', longId); await createTask('long', '读原文', longId);
  const rows = await page.$$('#col-left .task-row, #col-right .task-row');
  assert.equal(rows.length >= 5, true, '5 tasks created, got ' + rows.length);
  const subrows = await page.$$('#col-right .task-children .task-row');
  assert.equal(subrows.length, 2, 'nested subtasks rendered, got ' + subrows.length);
  await shot(page, '03-main'); ok('create tasks + nesting');

  // 4.5 section-add buttons preselect the right type
  await page.click('#col-left h2:nth-of-type(1) .section-add'); // 固定任务 ＋
  assert.equal(await page.$eval('#new-type', el => el.value), 'daily', 'section-add preselects daily');
  assert.equal(await page.$eval('#new-period', el => el.hidden), false, 'period select visible for fixed tasks');
  await page.click('#col-right .section-add');
  assert.equal(await page.$eval('#new-type', el => el.value), 'long', 'section-add preselects long');
  await page.click('[data-act="new-task"]'); // close the bar again
  ok('section-add preselect');

  // 5. inline edit
  const firstRow = page.locator('#col-left .task-row', { hasText: '每日喝水' });
  const firstTaskId = await firstRow.getAttribute('data-id');
  await firstRow.locator('.task-text').click(); await page.waitForSelector('.task-text-input'); await page.fill('.task-text-input', '每日喝水 2L');
  const editResponse = await runUiActionAndWait('/api/tasks/' + firstTaskId, 'PATCH', () => page.press('.task-text-input', 'Enter'));
  assert.equal(editResponse.status(), 200, 'inline edit API succeeds');
  await page.waitForFunction(() => document.body.textContent.indexOf('每日喝水 2L') !== -1); ok('inline edit');

  // 6. priority cycle + sort
  const prio = page.locator('#col-left .task-row', { hasText: '每日喝水 2L' }).locator('.prio');
  const before = await prio.textContent();
  const priorityResponse = await runUiActionAndWait('/api/tasks/' + firstTaskId, 'PATCH', () => prio.click());
  assert.equal(priorityResponse.status(), 200, 'priority API succeeds');
  await page.waitForFunction(({ id, previous }) => {
    const priority = Array.from(document.querySelectorAll('#col-left .task-row')).find(row => row.dataset.id === id)?.querySelector('.prio');
    return priority && priority.textContent !== previous;
  }, { id: firstTaskId, previous: before });
  const after = await page.locator('#col-left .task-row', { hasText: '每日喝水 2L' }).locator('.prio').textContent();
  assert.notEqual(before, after, 'priority cycled: ' + before + ' -> ' + after); ok('priority cycle');

  // 7. complete daily + heatmap
  const dailyToggle = await runUiActionAndWait('/api/tasks/' + firstTaskId + '/toggle', 'POST', () => page.locator('#col-left .task-row', { hasText: '每日喝水 2L' }).locator('.cb').click());
  assert.equal(dailyToggle.status(), 200, 'daily completion API succeeds');
  await page.waitForFunction(() => document.querySelector('#col-left .task-row').classList.contains('done'));
  const doneCount = await page.locator('#col-left .task-row.done').count(); assert.equal(doneCount, 1, 'daily task done');
  const colored = await page.$$eval('#heatmap .hm-cell', cells => cells.filter(c => /c[1-4]/.test(c.className)).length);
  assert.ok(colored >= 1, 'heatmap has colored cell: ' + colored); ok('daily complete + heatmap colored');

  // 7.5 fixed task with weekly period: marker + period toggle
  await createTask('daily', '每周复盘', null, 'weekly');
  const weekRow = page.locator('#col-left .task-row', { hasText: '每周复盘' });
  const weekId = await weekRow.getAttribute('data-id');
  assert.equal((await weekRow.locator('.task-text').textContent()).includes('[每周]'), true, 'period marker [每周] shown');
  const weekToggle = await runUiActionAndWait('/api/tasks/' + weekId + '/toggle', 'POST', () => weekRow.locator('.cb').click());
  assert.equal(weekToggle.status(), 200, 'fixed task toggle succeeds');
  await page.waitForFunction(id => {
    const row = Array.from(document.querySelectorAll('#col-left .task-row')).find(r => r.dataset.id === id);
    return row && row.classList.contains('done');
  }, weekId);
  await runUiActionAndWait('/api/tasks/' + weekId + '/toggle', 'POST', () => weekRow.locator('.cb').click());
  await page.waitForFunction(id => {
    const row = Array.from(document.querySelectorAll('#col-left .task-row')).find(r => r.dataset.id === id);
    return row && !row.classList.contains('done');
  }, weekId);
  ok('fixed task weekly period + marker');

  // 7.6 reminders: past remindAt -> banner + overdue row; snooze; editor set/clear; validation
  function toLocalIso(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') +
      'T' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  const pastIso = toLocalIso(new Date(Date.now() - 60 * 1000));
  const remindCreate = await ctx.request.post(endpoint('/api/tasks'), { data: { type: 'once', text: '记得回邮件', remindAt: pastIso } });
  assert.equal(remindCreate.status(), 201, 'create with remindAt returns 201');
  const remindTask = (await remindCreate.json()).task;
  assert.equal(remindTask.remindAt, pastIso, 'remindAt echoed by API');
  const badRemind = await ctx.request.post(endpoint('/api/tasks'), { data: { type: 'once', text: 'x', remindAt: 'not-a-date' } });
  assert.equal(badRemind.status(), 400, 'invalid remindAt rejected with 400');
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('#heatmap');
  await page.waitForSelector('#reminder-banner');
  assert.equal((await page.textContent('#reminder-banner')).includes('记得回邮件'), true, 'reminder banner lists due task');
  const overdueRow = page.locator('#col-left .task-row', { hasText: '记得回邮件' });
  assert.equal(await overdueRow.evaluate(el => el.classList.contains('overdue')), true, 'overdue row highlighted');
  await shot(page, '03b-reminder-banner');
  const snoozeResp = await runUiActionAndWait('/api/tasks/' + remindTask.id, 'PATCH',
    () => page.locator('#reminder-banner .remind-item', { hasText: '记得回邮件' }).locator('[data-act="banner-snooze"]').click());
  assert.equal(snoozeResp.status(), 200, 'snooze PATCH succeeds');
  await page.waitForSelector('#reminder-banner', { state: 'detached' });
  const snoozedState = await ctx.request.get(endpoint('/api/state?today=' + encodeURIComponent(new Date().toISOString().slice(0, 10))));
  const snoozedTask = (await snoozedState.json()).tasks.find(t => t.id === remindTask.id);
  assert.ok(snoozedTask.remindAt && new Date(snoozedTask.remindAt).getTime() > Date.now(), 'snooze moves remindAt to future');
  const editorRow = page.locator('#col-left .task-row', { hasText: '记得回邮件' });
  await editorRow.locator('[data-act="remind"]').click();
  await page.waitForSelector('.remind-editor');
  await page.fill('#remind-input', toLocalIso(new Date(Date.now() + 3600 * 1000)));
  const saveResp = await runUiActionAndWait('/api/tasks/' + remindTask.id, 'PATCH', () => page.click('[data-act="remind-save"]'));
  assert.equal(saveResp.status(), 200, 'remind save PATCH succeeds');
  await page.waitForFunction(() => !document.querySelector('.remind-editor'));
  assert.equal((await editorRow.locator('.task-text').textContent()).includes('⏰'), true, 'remind marker shown after save');
  await editorRow.locator('[data-act="remind"]').click();
  await page.waitForSelector('.remind-editor');
  await page.click('[data-act="remind-clear"]');
  await page.waitForFunction(() => !document.querySelector('.remind-editor'));
  assert.equal((await editorRow.locator('.task-text').textContent()).includes('⏰'), false, 'remind marker removed after clear');
  ok('reminder feature (banner, snooze, editor, marker)');

  // 8. complete once -> archive
  const onceRow = page.locator('#col-left .task-row', { hasText: '买牛奶' }); const onceId = await onceRow.getAttribute('data-id');
  const onceToggle = await runUiActionAndWait('/api/tasks/' + onceId + '/toggle', 'POST', () => onceRow.locator('.cb').click());
  assert.equal(onceToggle.status(), 200, 'once completion API succeeds');
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('#col-left .task-row')).some(r => r.textContent.includes('买牛奶')));
  await page.goto(BASE + '/#/archive', { waitUntil: 'domcontentloaded' }); await page.waitForSelector('.archive-card');
  assert.equal((await page.textContent('#app')).includes('买牛奶'), true, 'once task in archive');
  assert.equal((await page.textContent('#app')).includes('每日喝水 2L'), false, 'daily not archived');
  await shot(page, '04-archive'); ok('archive flow');

  // 9. restore from archive (via /archive endpoint)
  const restoreBtn = page.locator('.archive-row', { hasText: '买牛奶' }).locator('[data-act="restore"]');
  const restoreResponse = await runUiActionAndWait('/api/tasks/' + onceId + '/archive', 'POST', () => restoreBtn.click());
  assert.equal(restoreResponse.status(), 200, 'restore API succeeds');
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.archive-row')).some(r => r.textContent.includes('买牛奶')));
  assert.equal((await page.textContent('#app')).includes('买牛奶'), false, 'removed from archive');
  await page.goto(BASE + '/#/', { waitUntil: 'domcontentloaded' }); await page.waitForSelector('#col-left .task-row');
  assert.equal(await page.locator('#col-left .task-row', { hasText: '买牛奶' }).count(), 1, 'restored to main list'); ok('restore from archive');

  // 9.5 archive a fixed task manually and restore it
  const fixedRow = page.locator('#col-left .task-row', { hasText: '每日喝水 2L' }); const fixedId = await fixedRow.getAttribute('data-id');
  const archiveResponse = await runUiActionAndWait('/api/tasks/' + fixedId + '/archive', 'POST', () => fixedRow.locator('[data-act="archive"]').click());
  assert.equal(archiveResponse.status(), 200, 'archive API succeeds');
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('#col-left .task-row')).some(r => r.textContent.includes('每日喝水 2L')));
  await page.goto(BASE + '/#/archive', { waitUntil: 'domcontentloaded' }); await page.waitForSelector('.archive-card');
  const cards = await page.$$('.archive-card');
  assert.equal(cards.length, 3, 'archive has 3 sections (fixed/once/long)');
  assert.equal((await cards[0].textContent()).includes('每日喝水 2L'), true, 'fixed task in archive fixed section');
  await runUiActionAndWait('/api/tasks/' + fixedId + '/archive', 'POST', () => page.locator('.archive-row', { hasText: '每日喝水 2L' }).locator('[data-act="restore"]').click());
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.archive-row')).some(r => r.textContent.includes('每日喝水 2L')));
  await page.goto(BASE + '/#/', { waitUntil: 'domcontentloaded' }); await page.waitForSelector('#col-left .task-row');
  assert.equal(await page.locator('#col-left .task-row', { hasText: '每日喝水 2L' }).count(), 1, 'fixed task restored'); ok('archive fixed task + restore');

  // 10. delete subtree
  const subRow = page.locator('.task-children .task-row', { hasText: '读原文' }); const subId = await subRow.getAttribute('data-id');
  await subRow.locator('[data-act="del"]').hover();
  const deleteResponse = await runUiActionAndWait('/api/tasks/' + subId, 'DELETE', () => subRow.locator('[data-act="del"]').click());
  assert.equal(deleteResponse.status(), 200, 'subtree delete API succeeds');
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.task-row')).some(r => r.textContent.includes('读原文')));
  assert.equal(await page.locator('.task-row', { hasText: '读原文' }).count(), 0, 'subtask deleted'); ok('delete task');

  // 10.5 drag & drop: reorder within a section, then nest a long task
  await createTask('once', '顺序甲'); await createTask('once', '顺序乙');
  const dragSrc = page.locator('#col-left .task-row', { hasText: '顺序甲' }).locator('.drag-handle');
  const dragDst = page.locator('#col-left .task-row', { hasText: '顺序乙' });
  const reorderResponsePromise = waitForApiMatch(/^\/api\/tasks\/[^/]+\/move$/, 'POST');
  const sb = await dragSrc.boundingBox(); const db = await dragDst.boundingBox();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await page.mouse.down();
  await page.mouse.move(db.x + db.width / 2, db.y + db.height * 0.85, { steps: 10 });
  await page.mouse.up();
  const reorderResponse = await reorderResponsePromise;
  assert.equal(reorderResponse.status(), 200, 'drag reorder move API succeeds');
  await page.waitForFunction(() => {
    const texts = Array.from(document.querySelectorAll('#col-left .task-row .task-text')).map(el => el.textContent);
    const a = texts.findIndex(t => t.includes('顺序甲')); const b = texts.findIndex(t => t.includes('顺序乙'));
    return a !== -1 && b !== -1 && b < a;
  });
  ok('drag reorder');
  await createTask('long', '根任务A'); await createTask('long', '根任务B');
  const nestSrc = page.locator('#col-right .task-row', { hasText: '根任务A' }).locator('.drag-handle');
  const nestDst = page.locator('#col-right .task-row', { hasText: '根任务B' });
  const nestResponsePromise = waitForApiMatch(/^\/api\/tasks\/[^/]+\/move$/, 'POST');
  const nb = await nestSrc.boundingBox(); const mb = await nestDst.boundingBox();
  await page.mouse.move(nb.x + nb.width / 2, nb.y + nb.height / 2);
  await page.mouse.down();
  await page.mouse.move(mb.x + mb.width / 2, mb.y + mb.height / 2, { steps: 10 });
  await page.mouse.up();
  const nestResponse = await nestResponsePromise;
  assert.equal(nestResponse.status(), 200, 'drag nest move API succeeds');
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('#col-right .task-row'));
    const b = rows.find(r => r.textContent.includes('根任务B'));
    if (!b) return false;
    const next = b.nextElementSibling;
    return !!(next && next.classList.contains('task-children') && next.textContent.includes('根任务A'));
  });
  ok('drag nest');

  // 10.6 move index ignores archived siblings: both clients index visible rows only
  const stateJson = await (await apiState(ctx.request, new Date().toISOString().slice(0, 10))).json();
  const onceArchive = stateJson.tasks.find(t => t.text === '顺序乙' && t.type === 'once');
  const archiveResp = await ctx.request.post(endpoint('/api/tasks/' + onceArchive.id + '/archive'), { data: { archived: true } });
  assert.equal(archiveResp.status(), 200, 'archive 顺序乙 for sibling-index test');
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('#heatmap', { timeout: 15000 });
  await createTask('once', '顺序丙');
  const moveBelow = waitForApiMatch(/^\/api\/tasks\/[^/]+\/move$/, 'POST');
  const cSrc = page.locator('#col-left .task-row', { hasText: '顺序丙' }).locator('.drag-handle');
  const aDst = page.locator('#col-left .task-row', { hasText: '顺序甲' });
  const cb = await cSrc.boundingBox(); const ab = await aDst.boundingBox();
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
  await page.mouse.down();
  await page.mouse.move(ab.x + ab.width / 2, ab.y + ab.height * 0.85, { steps: 10 });
  await page.mouse.up();
  assert.equal((await moveBelow).status(), 200, 'move with archived sibling succeeds');
  await page.waitForFunction(() => {
    const texts = Array.from(document.querySelectorAll('#col-left .task-row .task-text')).map(el => el.textContent);
    const a = texts.findIndex(t => t.includes('顺序甲')); const c = texts.findIndex(t => t.includes('顺序丙'));
    return a !== -1 && c !== -1 && a < c;
  });
  ok('move index ignores archived siblings');

  // 11. export: actual file, API headers, and HTML Accept negotiation
  let downloadedFile = null;
  async function exportJson() {
    await openSettingsUi();
    const urlBefore = page.url(); const downloadPromise = page.waitForEvent('download', { timeout: 20000 });
    await page.click('[data-modal="export"]'); const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /\.json$/i, 'download suggested filename ends in .json');
    downloadedFile = join(shots, 'download-' + Date.now() + '-' + download.suggestedFilename()); await download.saveAs(downloadedFile);
    assert.equal(page.url(), urlBefore, 'export download does not navigate away');
    const content = await (await import('node:fs')).promises.readFile(downloadedFile, 'utf8');
    await page.click('[data-modal="close"]'); return JSON.parse(content);
  }
  const exported = await exportJson();
  assert.equal(exported.app, 'revo'); assert.equal(exported.version, 1, 'export version');
  assert.ok(Array.isArray(exported.tasks), 'export tasks array'); assert.ok(Array.isArray(exported.completions), 'export completions array');
  assert.ok(exported.tasks.length >= 4, 'export has tasks'); assert.ok(exported.completions.length >= 1, 'export has completions');
  const todayForExport = new Date().toISOString().slice(0, 10);
  const directExportResponse = await ctx.request.get(endpoint('/api/export?today=' + todayForExport), { timeout: 20000 });
  const directExport = await assertJsonAttachment(directExportResponse, 'direct export');
  assert.equal(directExport.app, 'revo'); assert.equal(directExport.version, 1); assert.ok(Array.isArray(directExport.tasks) && Array.isArray(directExport.completions));
  const htmlAcceptResponse = await ctx.request.get(endpoint('/api/export?today=' + todayForExport), { headers: { Accept: 'text/html' }, timeout: 20000 });
  const htmlAcceptExport = await assertJsonAttachment(htmlAcceptResponse, 'Accept text/html export');
  assert.equal(htmlAcceptExport.app, 'revo'); assert.equal(htmlAcceptExport.version, 1); assert.ok(Array.isArray(htmlAcceptExport.tasks) && Array.isArray(htmlAcceptExport.completions));
  reportFacts.downloadedFile = downloadedFile; ok('export json');

  // 12. import with confirm
  const importPayload = { tasks: [{ id: '9001', type: 'once', parentId: null, text: '导入的任务', priority: 'high', createdAt: Date.now(), order: 1, done: false, doneAt: null, archived: false }], completions: [] };
  await openSettingsUi();
  await page.setInputFiles('#import-file', { name: 'revo-import.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(importPayload)) });
  await page.waitForSelector('[data-modal="import-confirm"]'); await shot(page, '05-settings-import');
  const importResponse = await runUiActionAndWait('/api/import', 'POST', () => page.click('[data-modal="import-confirm"]'));
  assert.equal(importResponse.status(), 200, 'import API succeeds'); await page.waitForFunction(() => document.body.textContent.includes('导入成功'));
  const importedStateResponse = await apiState(ctx.request, new Date().toISOString().slice(0, 10)); assert.equal(importedStateResponse.status(), 200);
  const st2 = await importedStateResponse.json(); assert.equal(st2.tasks.length, 1, 'import replaced tasks'); assert.equal(st2.tasks[0].text, '导入的任务'); ok('import with confirm');

  // 13. change username + password; retain a separate valid session for logout checks
  await page.click('[data-modal="close"]'); await openSettingsUi(); await page.click('[data-modal="account"]');
  await page.fill('#acc-user', 'demo2');
  const usernameResponse = await runUiActionAndWait('/api/account/username', 'POST', () => page.click('[data-modal="save-user"]'));
  assert.equal(usernameResponse.status(), 200, 'username update API succeeds'); ownedAccount.username = 'demo2';
  await page.waitForFunction(() => document.body.textContent.includes('用户名已更新'));
  await page.fill('#acc-cur', 'secret123'); await page.fill('#acc-new', 'newpass456');
  const passwordResponse = await runUiActionAndWait('/api/account/password', 'POST', () => page.click('[data-modal="save-pass"]'));
  assert.equal(passwordResponse.status(), 200, 'password update API succeeds'); ownedAccount.password = 'newpass456';
  await page.waitForFunction(() => document.body.textContent.includes('密码已更新')); await page.click('[data-modal="close"]');
  const badLogin = await independentApi.post(endpoint('/api/login'), { data: { username: 'demo2', password: 'secret123' }, timeout: 20000 });
  assert.equal(badLogin.status(), 401, 'old password rejected');
  const goodLogin = await independentApi.post(endpoint('/api/login'), { data: { username: 'demo2', password: 'newpass456' }, timeout: 20000 });
  assert.equal(goodLogin.status(), 200, 'new password works in independent no-cookie context');
  const independentSessionState = await apiState(independentApi, new Date().toISOString().slice(0, 10));
  assert.equal(independentSessionState.status(), 200, 'independent API context holds a valid session'); ok('account management');

  // 14. settings page screenshot + version
  await openSettingsUi();
  const versionShown = (await page.textContent('.settings-page')).includes('v0.1.0'); assert.equal(versionShown, true, 'version in settings');
  assert.equal((await page.textContent('.settings-page')).includes('任务提醒通知'), true, 'notify permission row in settings');
  await shot(page, '05-settings'); await page.click('[data-modal="close"]');

  // 15. style assertions — exact values preserved
  const cardBg = await page.$eval('#heatmap', el => getComputedStyle(el).backgroundColor); assert.equal(cardBg, 'rgb(217, 217, 217)', 'card bg #D9D9D9');
  const cardRadius = await page.$eval('#heatmap', el => getComputedStyle(el).borderRadius); assert.ok(parseFloat(cardRadius) >= 24, 'card big radius ' + cardRadius);
  const plusColor = await page.$eval('.icon-btn .plus', el => getComputedStyle(el).color); assert.equal(plusColor, 'rgb(123, 92, 255)', 'plus purple #7B5CFF');
  const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor); assert.equal(bodyBg, 'rgb(255, 255, 255)', 'white page'); ok('style assertions');

  // 16. mobile layout
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector('.bottom-nav') && document.querySelector('.columns'));
  const colsDir = await page.$eval('.columns', el => getComputedStyle(el).gridTemplateColumns); assert.ok(!colsDir.includes(' '), 'columns stacked on mobile: ' + colsDir);
  const mobileLayout = await page.evaluate(() => {
    const nav = document.querySelector('.bottom-nav'); const nr = nav.getBoundingClientRect();
    const topbar = document.querySelector('.topbar');
    const button = document.querySelector('.section-add').getBoundingClientRect();
    return { width: innerWidth, documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth,
      navPosition: getComputedStyle(nav).position, navTop: nr.top, navBottom: nr.bottom, navHeight: nr.height,
      topbarHidden: !topbar || getComputedStyle(topbar).display === 'none',
      bodyPaddingBottom: parseFloat(getComputedStyle(document.body).paddingBottom) || 0, newTaskBottom: button.bottom };
  });
  assert.equal(mobileLayout.topbarHidden, true, 'mobile hides top bar');
  assert.ok(mobileLayout.documentWidth <= mobileLayout.width, 'no horizontal document overflow: ' + JSON.stringify(mobileLayout));
  assert.ok(mobileLayout.bodyWidth <= mobileLayout.width, 'no horizontal body overflow: ' + JSON.stringify(mobileLayout));
  assert.equal(mobileLayout.navPosition, 'fixed', 'mobile bottom navigation stays fixed');
  assert.ok(mobileLayout.navBottom >= 843 && mobileLayout.navTop < 844, 'bottom navigation is attached to viewport bottom: ' + JSON.stringify(mobileLayout));
  assert.ok(mobileLayout.bodyPaddingBottom >= mobileLayout.navHeight, 'page reserves bottom-nav space: ' + JSON.stringify(mobileLayout));
  assert.ok(mobileLayout.newTaskBottom < mobileLayout.navTop, 'main new-task control is not covered by bottom navigation');
  await page.click('.section-add');
  const newTaskInputRect = await page.locator('#new-text').evaluate(el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
  assert.ok(newTaskInputRect.bottom <= mobileLayout.navTop, 'new-task input remains above bottom navigation: ' + JSON.stringify(newTaskInputRect));
  await page.click('[data-act="newbar-close"]'); await shot(page, '06-mobile');
  await page.click('.bottom-nav .bn-item[data-bn="archive"]'); await page.waitForSelector('.page-title');
  assert.equal((await page.textContent('.page-title')).includes('已被归档的任务'), true, 'mobile bottom nav -> archive');
  await page.click('.bottom-nav .bn-item[data-bn="main"]'); await page.waitForSelector('#heatmap');
  ok('mobile stacked');

  // 17. validate every PWA icon, offline shell, and network-only API
  const manifestResponse = await ctx.request.get(endpoint('/manifest.webmanifest'), { timeout: 20000 }); assert.equal(manifestResponse.status(), 200, 'manifest loads');
  const manifest = await manifestResponse.json(); assert.equal(manifest.name, 'Revo'); assert.equal(manifest.display, 'standalone'); assert.ok(manifest.icons.length >= 2, 'manifest icons');
  for (const icon of manifest.icons) {
    assert.equal(icon.type, 'image/png', 'manifest icon declared PNG: ' + icon.src);
    const iconResponse = await ctx.request.get(new URL(icon.src, BASE_URL.origin).href, { timeout: 20000 });
    assert.equal(iconResponse.status(), 200, 'manifest icon loads: ' + icon.src);
    assert.match(iconResponse.headers()['content-type'] || '', /^image\/png(?:\s*;|$)/i, 'icon response MIME is PNG: ' + icon.src);
    const png = await iconResponse.body(); assert.ok(png.length >= 24, 'icon has PNG header and IHDR: ' + icon.src);
    assert.deepEqual(Array.from(png.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10], 'real PNG signature: ' + icon.src);
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    const sizes = String(icon.sizes || '').split(/\s+/).map(s => s.match(/^(\d+)x(\d+)$/)).filter(Boolean);
    assert.ok(sizes.some(s => Number(s[1]) === w && Number(s[2]) === h), 'PNG dimensions match manifest: ' + icon.src + ' ' + w + 'x' + h);
  }
  await page.waitForFunction(async () => { if (!navigator.serviceWorker) return false; const r = await navigator.serviceWorker.getRegistration(); return !!(r && r.active); }, null, { timeout: 20000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 20000 });
  await page.waitForSelector('.bottom-nav', { timeout: 15000 }); assert.equal(await page.evaluate(() => window.APP_VERSION), '0.1.0', 'offline shell app script loaded');
  offlineWindow = true; await ctx.setOffline(true);
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 20000 }); await page.waitForSelector('.auth-card', { timeout: 15000 });
  assert.equal((await page.textContent('.auth-card')).includes('登录'), true, 'cached static shell works while offline');
  const offlineApiResult = await page.evaluate(async () => {
    try { const r = await fetch('/api/state?today=' + new Date().toISOString().slice(0, 10)); return { ok: true, status: r.status, body: await r.text() }; }
    catch (e) { return { ok: false, name: e.name }; }
  });
  assert.equal(offlineApiResult.ok, false, 'offline API request fails instead of returning cached/private data');
  const offlineCacheHits = await page.evaluate(async () => {
    const target = new URL('/api/state?today=' + new Date().toISOString().slice(0, 10), location.origin).href; const hits = [];
    for (const key of await caches.keys()) if (await (await caches.open(key)).match(target)) hits.push(key);
    return hits;
  });
  assert.deepEqual(offlineCacheHits, [], 'no cached API state response');
  const offlineText = await page.locator('body').innerText();
  assert.equal(offlineText.includes('导入的任务') || offlineText.includes('每日喝水 2L') || offlineText.includes('背单词'), false, 'offline shell does not expose private tasks');
  reportFacts.offlineApiFailed = true;
  await ctx.setOffline(false); await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 }); await page.waitForSelector('.bottom-nav', { timeout: 15000 });
  const reconnectedState = await apiState(ctx.request, new Date().toISOString().slice(0, 10)); assert.equal(reconnectedState.status(), 200, 'API works again after reconnect');
  offlineWindow = false; ok('PWA manifest + sw');

  // 17.5 logout: revoke browser cookie but preserve the separate session
  await openSettingsUi();
  const modalText = await page.textContent('.settings-page'); assert.equal(modalText.includes('退出登录'), true, 'logout row in settings');
  const testCookie = (await ctx.cookies(BASE_URL.origin)).find(c => c.name === 'revo_session');
  assert.ok(testCookie && testCookie.value, 'capture only the test context session cookie');
  const revokedCookieValue = testCookie.value;
  await page.click('[data-modal="logout"]'); await page.waitForSelector('.auth-card', { timeout: 15000 });
  assert.equal((await page.textContent('.auth-card')).includes('登录'), true, 'back to login page');
  assert.equal((await ctx.cookies(BASE_URL.origin)).some(c => c.name === 'revo_session'), false, 'browser session cookie cleared');
  const stateAfterLogout = await apiState(ctx.request, new Date().toISOString().slice(0, 10)); assert.equal(stateAfterLogout.status(), 401, 'state 401 after logout');
  replayApi = await request.newContext({ ...apiOptions, extraHTTPHeaders: { Cookie: 'revo_session=' + revokedCookieValue } });
  const replayed = await apiState(replayApi, new Date().toISOString().slice(0, 10)); assert.equal(replayed.status(), 401, 'replayed revoked test cookie is rejected');
  const independentStillValid = await apiState(independentApi, new Date().toISOString().slice(0, 10));
  assert.equal(independentStillValid.status(), 200, 'independent unrevoked session remains valid'); ok('logout flow');

  await page.fill('#auth-user', 'demo2'); await page.fill('#auth-pass', 'newpass456');
  await runUiActionAndWait('/api/login', 'POST', () => page.click('.auth-btn')); await page.waitForSelector('#heatmap', { timeout: 15000 }); ok('re-login after logout');

  // 18. clear only the account this run created
  await openSettingsUi(); await page.click('[data-modal="clear"]');
  await page.fill('#clear-user', 'demo2'); await page.fill('#clear-pass', 'newpass456');
  const clearResponse = await runUiActionAndWait('/api/clear', 'POST', () => page.click('[data-modal="clear-confirm"]'));
  assert.equal(clearResponse.status(), 200, 'clear test account API succeeds'); ownedAccount = null;
  await page.waitForSelector('.auth-card', { timeout: 15000 });
  assert.equal((await page.textContent('.auth-desc')).includes('您已成功部署您的 Revo 实例'), true, 'back to register page');
  const statusAfterClearResponse = await ctx.request.get(endpoint('/api/status'), { timeout: 20000 }); assert.equal(statusAfterClearResponse.status(), 200);
  const statusAfterClear = await statusAfterClearResponse.json(); assert.equal(statusAfterClear.registered, false, 'instance reset to unregistered');
  await shot(page, '07-register-again'); ok('clear data -> initial state');

  assert.deepEqual(pageErrors, [], 'uncaught page errors: ' + JSON.stringify(pageErrors));
  assert.deepEqual(healthIssues, [], 'browser static/API health issues: ' + JSON.stringify(healthIssues));
  console.log('\nALL TESTS PASSED: ' + passed);
} catch (error) {
  failure = error; throw error;
} finally {
  if (ownedAccount) {
    cleanupAttempted = true; let cleanupApi = null;
    try {
      cleanupApi = await request.newContext(apiOptions);
      const statusResponse = await cleanupApi.get(endpoint('/api/status'), { timeout: 20000 });
      if (statusResponse.status() === 200 && !(await statusResponse.json()).registered) cleanupSucceeded = true;
      else {
        const loginResponse = await cleanupApi.post(endpoint('/api/login'), { data: ownedAccount, timeout: 20000 });
        if (loginResponse.status() !== 200) throw new Error('could not log into test-owned account for cleanup (HTTP ' + loginResponse.status() + ')');
        const clearResponse = await cleanupApi.post(endpoint('/api/clear'), { data: ownedAccount, timeout: 20000 });
        if (clearResponse.status() !== 200) throw new Error('could not clear test-owned account (HTTP ' + clearResponse.status() + ')');
        cleanupSucceeded = true;
      }
    } catch (error) {
      cleanupError = 'test-owned account cleanup failed: ' + error.message; console.error(cleanupError); if (!failure) process.exitCode = 1;
    } finally { await disposeApi(cleanupApi); }
  }
  await disposeApi(replayApi); await disposeApi(independentApi);
  if (browser) try { await browser.close(); } catch (error) { if (!cleanupError) cleanupError = 'browser close failed: ' + error.message; if (!failure) process.exitCode = 1; }
  const report = {
    type: 'revo-e2e-report', outcome: failure || cleanupError ? 'failed' : 'passed', base: BASE_URL.origin,
    screenshotDirectory: shots, screenshots, downloadedFile: reportFacts.downloadedFile || null,
    passed, checkCount: checkNames.length, checks: checkNames, failed: failure || cleanupError ? 1 : 0,
    error: failure ? { name: failure.name, message: failure.message } : (cleanupError ? { message: cleanupError } : null),
    pageErrors, healthIssues, cleanup: { attempted: cleanupAttempted, succeeded: cleanupSucceeded }, facts: reportFacts,
    durationMs: Date.now() - startedAt,
  };
  const reportPath = join(shots, 'e2e-report.json');
  try { writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8'); console.log('REVO_E2E_REPORT=' + JSON.stringify({ ...report, reportPath })); }
  catch (error) { console.error('REVO_E2E_REPORT_WRITE_FAILED=' + error.message); console.log('REVO_E2E_REPORT=' + JSON.stringify(report)); if (!failure) process.exitCode = 1; }
}
