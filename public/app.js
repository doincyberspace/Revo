'use strict';
/* Revo SPA — vanilla JS, no build step. Version shown in settings + footer. */
var APP_VERSION = '0.1.0';

var S = {
  authed: false,
  registered: false,
  username: null,
  tasks: [],
  completions: [],
  today: localToday(),
  heatMode: 'year',
  search: '',
  searchOpen: false,
  settingsReturn: '#/',
  lastRoute: null,
  editRemind: null
};

var PRIO_LABEL = { high: '高', mid: '中', low: '低' };
var PRIO_NEXT = { high: 'mid', mid: 'low', low: 'high' };
var WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/* ---------- utils ---------- */
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function localToday() {
  var d = new Date();
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function addDays(dateStr, n) {
  var d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function dowMon(dateStr) {
  var d = new Date(dateStr + 'T00:00:00');
  return (d.getDay() + 6) % 7;
}
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function $(sel, root) { return (root || document).querySelector(sel); }
function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

function api(path, opts) {
  opts = opts || {};
  var headers = opts.headers || {};
  var body = opts.body;
  if (body && typeof body !== 'string') {
    body = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  opts.body = body;
  opts.headers = headers;
  opts.credentials = 'same-origin';
  return fetch('/api' + path, opts).then(function (res) {
    return res.text().then(function (text) {
      var data = null;
      if (text) { try { data = JSON.parse(text); } catch (e) { data = null; } }
      if (!res.ok) {
        if (res.status === 401 && S.authed) {
          S.authed = false;
          showAuth('login');
        }
        var err = new Error((data && data.error) || ('请求失败 (' + res.status + ')'));
        err.status = res.status;
        err.code = data && data.code;
        if (err.code === 'STATE_CONFLICT' && S.authed) {
          err.message = '数据已在另一个窗口或设备中更新，已重新加载。请确认后再操作。';
          // Read the latest state, but never replay a write such as toggle or import.
          return refresh().catch(function () {}).then(function () { throw err; });
        }
        throw err;
      }
      return data;
    });
  });
}

/* ---------- data ---------- */
function refresh() {
  return api('/state?today=' + S.today).then(function (data) {
    S.username = data.username;
    S.tasks = data.tasks || [];
    S.completions = data.completions || [];
    S.authed = true;
    render();
  });
}

function completionCounts() {
  var counts = {};
  for (var i = 0; i < S.completions.length; i++) {
    var d = S.completions[i].date;
    counts[d] = (counts[d] || 0) + 1;
  }
  return counts;
}

function taskDepth(t) {
  var depth = 0;
  var byId = taskIndex();
  var cur = t;
  while (cur.parentId && byId[cur.parentId] && depth < 10) {
    cur = byId[cur.parentId];
    depth++;
  }
  return depth;
}
var _idx = null;
function taskIndex() {
  if (!_idx) {
    _idx = {};
    for (var i = 0; i < S.tasks.length; i++) _idx[S.tasks[i].id] = S.tasks[i];
  }
  return _idx;
}
function invalidateIndex() { _idx = null; }

/* Manual order (drag & drop) decides sequence; priority is a badge only. */
function sortTasks(list) {
  return list.slice().sort(function (a, b) { return a.order - b.order; });
}

/* ---------- router ---------- */
function currentRoute() {
  var h = location.hash || '#/';
  if (h.indexOf('#/archive') === 0) return 'archive';
  if (h.indexOf('#/settings') === 0) return 'settings';
  if (h.indexOf('#/auth') === 0) return 'auth';
  return 'main';
}

function render() {
  invalidateIndex();
  var route = currentRoute();
  if (route === 'settings' && S.lastRoute && S.lastRoute !== 'settings') {
    S.settingsReturn = S.lastRoute === 'archive' ? '#/archive' : '#/';
  }
  S.lastRoute = route;
  var app = $('#app');
  $('#page-footer').hidden = !S.authed;
  if (route === 'auth' && S.authed) {
    // A valid session visiting the auth route lands in the app (e.g. reload after going offline).
    route = 'main';
    history.replaceState(null, '', location.pathname + location.search);
  }
  if (route === 'auth' || !S.authed) { renderAuth(app); return; }
  if (route === 'archive') { renderArchive(app); return; }
  if (route === 'settings') { renderSettings(app); return; }
  renderMain(app);
}

window.addEventListener('hashchange', render);

/* ---------- auth views ---------- */
var lastAuthMode = null;
function showAuth(mode) {
  S.authed = false;
  lastAuthMode = mode;
  if (location.hash !== '#/auth') location.hash = '#/auth';
  renderAuth($('#app'), mode);
}

function renderAuth(app, mode) {
  document.body.classList.remove('has-bottomnav');
  if (!mode) mode = lastAuthMode || (S.registered ? 'login' : 'register');
  var isReg = mode === 'register';
  var title = isReg ? '注册账户' : '登录';
  var btn = isReg ? '注册' : '登录';
  var desc = isReg
    ? '<p class="auth-desc">您已成功部署您的 Revo 实例。请在本实例注册您的账户。一个实例只能注册一个账户。</p>'
    : '<p class="auth-desc">输入用户名与密码登录本实例。</p>';
  app.innerHTML =
    '<div class="auth-wrap"><div class="auth-card">' +
    '<div class="brand"><img src="/icons/logo-96.png" alt="Revo logo">Revo</div>' +
    '<p class="auth-sub">欢迎使用 Revo</p>' + desc +
    '<form class="auth-form" id="auth-form" data-mode="' + mode + '">' +
    '<div class="auth-row"><label for="auth-user">用户名</label><input id="auth-user" name="username" placeholder="username" autocomplete="username" required></div>' +
    '<div class="auth-row"><label for="auth-pass">密码</label><input id="auth-pass" name="password" type="password" placeholder="password" autocomplete="' + (isReg ? 'new-password' : 'current-password') + '" required></div>' +
    '<p class="auth-error" id="auth-error"></p>' +
    '<button class="auth-btn" type="submit">' + btn + '</button>' +
    '</form>' +
    '<p class="auth-note">' + (isReg ? '注册后本实例将关闭注册入口，请牢记用户名与密码。' : 'Revo v' + APP_VERSION) + '</p>' +
    '</div></div>';
  $('#auth-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var username = $('#auth-user').value.trim();
    var password = $('#auth-pass').value;
    var errEl = $('#auth-error');
    errEl.textContent = '';
    api('/' + mode, { method: 'POST', body: { username: username, password: password } })
      .then(function () {
        S.registered = true;
        S.authed = true;
        location.hash = '#/';
        return refresh();
      })
      .catch(function (err) {
        errEl.textContent = err.message || '操作失败';
      });
  });
}

/* ---------- header ---------- */
function headerHtml(route) {
  return '<header class="topbar">' +
    '<div class="brand"><img src="/icons/logo-96.png" alt="Revo logo">Revo</div>' +
    '<nav class="topnav">' +
    '<a href="#/" class="' + (route === 'main' ? 'active' : '') + '">主页</a>' +
    '<a href="#/archive" class="' + (route === 'archive' ? 'active' : '') + '">归档</a>' +
    '<a href="#/settings" class="' + (route === 'settings' ? 'active' : '') + '">设置</a>' +
    '</nav>' +
    '<span class="spacer"></span>' +
    '<span class="search">' +
    '<input id="search-input" type="text" placeholder="搜索…" value="' + esc(S.search) + '">' +
    '</span>' +
    '<button class="icon-btn" data-act="new-task" aria-label="新建任务" title="新建任务"><span class="plus">＋</span></button>' +
    '<button class="icon-btn" data-act="settings" aria-label="设置" title="设置"><span class="gear">⚙</span></button>' +
    '</header>';
}

function bottomNavHtml(route) {
  var icon = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>',
    archive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>'
  };
  function item(routeName, label, iconSvg, target) {
    var active = route === routeName ? ' active' : '';
    return '<a href="' + target + '" class="bn-item' + active + '" data-bn="' + routeName + '">' + iconSvg + '<span>' + label + '</span></a>';
  }
  return '<nav class="bottom-nav">' +
    item('main', '主页', icon.home, '#/') +
    item('archive', '归档', icon.archive, '#/archive') +
    item('settings', '设置', icon.settings, '#/settings') +
    '</nav>';
}

function newbarHtml() {
  var longTasks = sortTasks(S.tasks.filter(function (t) { return t.type === 'long' && !t.archived; }));
  var opts = '<option value="">无（顶级任务）</option>';
  for (var i = 0; i < longTasks.length; i++) {
    var t = longTasks[i];
    opts += '<option value="' + esc(t.id) + '">' + '　'.repeat(taskDepth(t)) + esc(t.text) + '</option>';
  }
  return '<div class="newbar" id="newbar">' +
    '<button class="newbar-close" data-act="newbar-close" aria-label="关闭">×</button>' +
    '<select id="new-type">' +
    '<option value="daily">固定任务</option>' +
    '<option value="once">单次任务</option>' +
    '<option value="long">长期任务</option>' +
    '</select>' +
    '<select id="new-period" title="完成周期">' +
    '<option value="daily">每日</option>' +
    '<option value="weekly">每周</option>' +
    '<option value="semimonthly">每半月</option>' +
    '<option value="monthly">每月</option>' +
    '<option value="halfyearly">每半年</option>' +
    '<option value="custom">自定义</option>' +
    '</select>' +
    '<input id="new-period-days" type="number" min="1" max="3650" placeholder="天数" hidden>' +
    '<select id="new-parent" hidden>' + opts + '</select>' +
    '<input id="new-text" type="text" placeholder="输入任务内容，回车创建…" maxlength="500">' +
    '<input id="new-remind" type="datetime-local" title="提醒时间（可选）">' +
    '<p class="hint">回车创建；固定任务可选完成周期，长期任务可选择父任务形成嵌套；可设置提醒时间。</p>' +
    '</div>';
}

/* ---------- heatmap ---------- */
function levelClass(n) {
  if (!n || n <= 0) return 'c0';
  if (n <= 2) return 'c1';
  if (n <= 4) return 'c2';
  if (n <= 7) return 'c3';
  return 'c4';
}

function cellHtml(date, counts, blank) {
  if (blank) return '<span class="hm-cell blank"></span>';
  var n = counts[date] || 0;
  return '<span class="hm-cell ' + levelClass(n) + '" title="' + date + ' · ' + n + ' 个任务完成"></span>';
}

function heatmapHtml() {
  var counts = completionCounts();
  var html = '';
  if (S.heatMode === 'year') {
    var end = addDays(S.today, 6 - dowMon(S.today));
    var start = addDays(end, -53 * 7 + 1);
    var months = '';
    var cells = '';
    var prevMonth = -1;
    for (var w = 0; w < 53; w++) {
      var colStart = addDays(start, w * 7);
      var m = Number(colStart.slice(5, 7));
      months += '<span>' + (m !== prevMonth ? m + '月' : '') + '</span>';
      prevMonth = m;
      for (var d = 0; d < 7; d++) {
        cells += cellHtml(addDays(colStart, d), counts, false);
      }
    }
    html = '<div class="hm-months" style="grid-template-columns:repeat(53,13px)">' + months + '</div>' +
      '<div class="hm-grid" style="grid-template-rows:repeat(7,13px)">' + cells + '</div>';
  } else if (S.heatMode === 'month') {
    var ym = S.today.slice(0, 7);
    var first = ym + '-01';
    var daysInMonth = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
    var lead = dowMon(first);
    var cols = Math.ceil((lead + daysInMonth) / 7);
    var months2 = '';
    for (var w2 = 0; w2 < cols; w2++) months2 += '<span></span>';
    var cells2 = '';
    for (var w3 = 0; w3 < cols; w3++) {
      for (var d3 = 0; d3 < 7; d3++) {
        var idx = w3 * 7 + d3;
        var dayNum = idx - lead + 1;
        if (dayNum < 1 || dayNum > daysInMonth) cells2 += cellHtml('', counts, true);
        else cells2 += cellHtml(ym + '-' + pad2(dayNum), counts, false);
      }
    }
    html = '<div class="hm-months" style="grid-template-columns:repeat(' + cols + ',13px)">' + months2 + '</div>' +
      '<div class="hm-grid" style="grid-template-rows:repeat(7,13px)">' + cells2 + '</div>';
  } else {
    var cells3 = '';
    var labels = '';
    for (var i = 6; i >= 0; i--) {
      var date = addDays(S.today, -i);
      labels += '<span>' + WEEKDAYS[dowMon(date)] + '</span>';
    }
    html = '<div class="hm-with-weekdays"><div class="hm-weekdays">' + WEEKDAYS.map(function (w) { return '<span>' + w + '</span>'; }).join('') + '</div>' +
      '<div class="hm-grid" style="grid-template-rows:repeat(7,13px)">';
    for (var j = 6; j >= 0; j--) {
      var date2 = addDays(S.today, -j);
      for (var r = 0; r < 7; r++) {
        if (r === dowMon(date2)) html += cellHtml(date2, counts, false);
        else html += cellHtml('', counts, true);
      }
    }
    html += '</div></div>';
  }
  return '<section class="card" id="heatmap">' +
    '<div class="heat-head"><h2>热力图</h2>' +
    '<span class="heat-modes">' +
    '<button data-heat="year" class="' + (S.heatMode === 'year' ? 'active' : '') + '">按年</button>' +
    '<button data-heat="month" class="' + (S.heatMode === 'month' ? 'active' : '') + '">按月</button>' +
    '<button data-heat="week" class="' + (S.heatMode === 'week' ? 'active' : '') + '">按周</button>' +
    '</span></div>' +
    '<div class="heat-scroll">' + html + '</div>' +
    '</section>';
}

/* ---------- task rendering ---------- */
var PERIOD_LABEL = { daily: '每日', weekly: '每周', semimonthly: '每半月', monthly: '每月', halfyearly: '每半年' };

function periodMarker(t) {
  if (t.type !== 'daily') return '';
  if (t.period === 'custom') return '<span class="task-period">[每' + (t.periodDays || 1) + '天]</span>';
  return '<span class="task-period">[' + (PERIOD_LABEL[t.period] || '每日') + ']</span>';
}

function searchKeepSet() {
  if (!S.search) return null;
  var q = S.search.toLowerCase();
  var idx = taskIndex();
  var keep = {};
  for (var i = 0; i < S.tasks.length; i++) {
    var t = S.tasks[i];
    if (t.text.toLowerCase().indexOf(q) !== -1) {
      keep[t.id] = true;
      var cur = t;
      while (cur.parentId && idx[cur.parentId]) {
        cur = idx[cur.parentId];
        keep[cur.id] = true;
      }
    }
  }
  return keep;
}

/* ---------- reminders ---------- */
function remindTs(v) { return v ? new Date(v).getTime() : 0; }
function remindPending(t) { return !!t.remindAt && !t.done && !t.archived; }
function isOverdue(t) { return remindPending(t) && remindTs(t.remindAt) <= Date.now(); }
function remindLabel(v) {
  var today = localToday();
  var day = v.slice(0, 10);
  var time = v.slice(11, 16);
  var label = day === today ? '今天' : (day === addDays(today, 1) ? '明天' : day);
  return label + ' ' + time;
}
function toLocalIso(d) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function reminderBannerHtml() {
  var due = sortTasks(S.tasks.filter(isOverdue));
  if (!due.length) return '';
  var items = '';
  for (var i = 0; i < due.length; i++) {
    var t = due[i];
    items += '<div class="remind-item" data-id="' + esc(t.id) + '">' +
      '<span class="remind-item-text">⏰ ' + esc(t.text) +
      ' <span class="remind-item-time">' + esc(remindLabel(t.remindAt)) + '</span></span>' +
      '<span class="set-actions">' +
      '<button class="btn-white" data-act="banner-done">完成</button>' +
      '<button class="btn-white" data-act="banner-snooze">稍后</button>' +
      '</span></div>';
  }
  return '<div class="reminder-banner" id="reminder-banner">' +
    '<div class="reminder-banner-head">待办提醒</div>' + items + '</div>';
}

function taskRowHtml(t) {
  var done = !!t.done;
  var overdue = isOverdue(t);
  return '<div class="task-row' + (done ? ' done' : '') + (overdue ? ' overdue' : '') + '" data-id="' + esc(t.id) + '">' +
    '<span class="drag-handle" data-drag="handle" title="拖动排序 / 嵌套">≡</span>' +
    '<button class="cb" data-act="toggle" aria-label="勾选完成" title="勾选完成">✓</button>' +
    '<span class="task-text" data-act="edit" title="点击编辑">' + periodMarker(t) +
    (t.remindAt ? '<span class="task-remind" title="提醒时间">⏰ ' + esc(remindLabel(t.remindAt)) + '</span>' : '') +
    esc(t.text) + '</span>' +
    '<span class="prio p-' + t.priority + '" data-act="prio" title="点击调整优先级">' + PRIO_LABEL[t.priority] + '</span>' +
    '<span class="row-acts">' +
    '<button data-act="remind" aria-label="提醒" title="设置提醒">⏰</button>' +
    '<button data-act="archive" aria-label="归档" title="归档">📦</button>' +
    '<button data-act="edit" aria-label="编辑" title="编辑">✏️</button>' +
    '<button data-act="del" aria-label="删除" title="删除">🗑</button>' +
    '</span>' +
    '</div>' +
    (S.editRemind === t.id ? remindEditorHtml(t) : '');
}

function remindEditorHtml(t) {
  return '<div class="remind-editor" data-id="' + esc(t.id) + '">' +
    '<span class="remind-editor-label">提醒时间</span>' +
    '<input type="datetime-local" id="remind-input" value="' + esc(t.remindAt || '') + '">' +
    '<button class="btn-white" data-act="remind-save">保存</button>' +
    '<button class="btn-white" data-act="remind-clear">清除</button>' +
    '<button class="btn-white" data-act="remind-cancel">取消</button>' +
    '</div>';
}

function treeHtml(nodes, keep) {
  var html = '';
  for (var i = 0; i < nodes.length; i++) {
    var t = nodes[i];
    if (keep && !keep[t.id]) continue;
    html += taskRowHtml(t);
    var children = sortTasks(S.tasks.filter(function (x) { return x.parentId === t.id && !x.archived; }));
    if (children.length) html += '<div class="task-children">' + treeHtml(children, keep) + '</div>';
  }
  return html;
}

function renderTaskSections() {
  var keep = searchKeepSet();
  var active = S.tasks.filter(function (t) { return !t.archived; });
  var daily = sortTasks(active.filter(function (t) { return t.type === 'daily'; }));
  var once = sortTasks(active.filter(function (t) { return t.type === 'once'; }));
  var longRoots = sortTasks(active.filter(function (t) { return t.type === 'long' && t.parentId === null; }));
  function section(title, inner, count, type) {
    return '<h2>' + title + '<span class="count">' + count + '</span>' +
      '<button class="section-add" data-act="section-add" data-type="' + type + '" aria-label="添加' + title + '" title="添加' + title + '">＋</button></h2>' +
      (inner || '<p class="tasks-empty">暂无任务</p>');
  }
  var dailyList = keep ? daily.filter(function (t) { return keep[t.id]; }) : daily;
  var onceList = keep ? once.filter(function (t) { return keep[t.id]; }) : once;
  $('#col-left').innerHTML =
    section('固定任务', dailyList.map(taskRowHtml).join(''), dailyList.length, 'daily') +
    section('单次任务', onceList.map(taskRowHtml).join(''), onceList.length, 'once');
  $('#col-right').innerHTML =
    section('长期任务', treeHtml(longRoots, keep), longRoots.length, 'long');
}

/* ---------- main view ---------- */
function renderMain(app) {
  var prevBar = $('#newbar');
  var barOpen = !!(prevBar && prevBar.classList.contains('open'));
  var keep = null;
  if (prevBar) {
    function gv(id) { var el = $('#' + id); return el ? el.value : ''; }
    keep = { type: gv('new-type'), period: gv('new-period'), days: gv('new-period-days'), parent: gv('new-parent'), text: gv('new-text'), remind: gv('new-remind') };
  }
  app.innerHTML = headerHtml('main') + newbarHtml() +
    '<main class="page">' +
    '<div class="mobile-search"><input id="mobile-search" type="text" placeholder="搜索任务…" value="' + esc(S.search) + '"></div>' +
    reminderBannerHtml() +
    heatmapHtml() +
    '<div class="columns">' +
    '<div class="col" id="col-left"></div>' +
    '<div class="col" id="col-right"></div>' +
    '</div>' +
    '</main>' +
    bottomNavHtml('main');
  renderTaskSections();
  bindMainEvents();
  if (barOpen && keep) {
    var bar = $('#newbar');
    if (bar) {
      bar.classList.add('open');
      var nt = $('#new-text'); if (nt) nt.value = keep.text;
      var nr = $('#new-remind'); if (nr) nr.value = keep.remind;
      var npd = $('#new-period-days'); if (npd) npd.value = keep.days;
      var npr = $('#new-period'); if (npr) npr.value = keep.period;
      var nty = $('#new-type');
      if (nty) { nty.value = keep.type; nty.dispatchEvent(new Event('change')); }
      var npa = $('#new-parent'); if (npa) npa.value = keep.parent;
    }
  }
  document.body.classList.add('has-bottomnav');
}

/* ---------- archive view ---------- */
function renderArchive(app) {
  var archived = S.tasks.filter(function (t) { return t.archived; });
  var daily = sortTasks(archived.filter(function (t) { return t.type === 'daily'; }));
  var once = sortTasks(archived.filter(function (t) { return t.type === 'once'; }));
  var long = sortTasks(archived.filter(function (t) { return t.type === 'long'; }));
  function rowHtml(t) {
    var done = !!t.done;
    return '<div class="archive-row' + (done ? ' done' : '') + '" data-id="' + esc(t.id) + '">' +
      '<span class="cb" title="' + (done ? '已完成' : '未完成') + '">✓</span>' +
      '<span class="task-text" style="padding-left:' + (taskDepth(t) * 18) + 'px">' + periodMarker(t) + esc(t.text) + '</span>' +
      '<button class="link-btn" data-act="restore">还原</button>' +
      '<button class="link-btn danger" data-act="del">删除</button>' +
      '</div>';
  }
  function card(title, list) {
    return '<section class="card archive-card"><h2>' + title + '<span class="count">' + list.length + '</span></h2>' +
      (list.length ? list.map(rowHtml).join('') : '<p class="tasks-empty">暂无已归档任务</p>') + '</section>';
  }
  app.innerHTML = headerHtml('archive') +
    '<main class="page">' +
    '<h1 class="page-title">已被归档的任务</h1>' +
    '<p class="archive-note">三种任务类型都可以归档：归档的任务会从主页隐藏并集中在这里，可随时还原或删除。</p>' +
    '<div class="columns">' +
    '<div class="col">' + card('固定任务', daily) + card('单次任务', once) + '</div>' +
    '<div class="col">' + card('长期任务', long) + '</div>' +
    '</div>' +
    '</main>' +
    bottomNavHtml('archive');
  bindMainEvents();
  document.body.classList.add('has-bottomnav');
}

/* ---------- events ---------- */
function bindMainEvents() {
  var searchInput = $('#search-input');
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      S.search = searchInput.value.trim().toLowerCase();
      if (currentRoute() === 'main') renderTaskSections();
    });
  }
  var mobileSearch = $('#mobile-search');
  if (mobileSearch) {
    mobileSearch.addEventListener('input', function () {
      S.search = mobileSearch.value.trim().toLowerCase();
      if (currentRoute() === 'main') renderTaskSections();
    });
  }
  var newType = $('#new-type');
  var newParent = $('#new-parent');
  var newPeriod = $('#new-period');
  var newPeriodDays = $('#new-period-days');
  if (newType && newParent) {
    function syncNewbar() {
      newParent.hidden = newType.value !== 'long';
      newPeriod.hidden = newType.value !== 'daily';
      newPeriodDays.hidden = newType.value !== 'daily' || newPeriod.value !== 'custom';
    }
    newType.addEventListener('change', syncNewbar);
    newPeriod.addEventListener('change', syncNewbar);
    syncNewbar();
    var newText = $('#new-text');
    var newRemind = $('#new-remind');
    newText.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      var text = newText.value.trim();
      if (!text) return;
      var type = newType.value;
      var parentId = (type === 'long' && newParent.value) ? newParent.value : null;
      var body = { type: type, text: text, parentId: parentId };
      if (type === 'daily') {
        body.period = newPeriod.value;
        if (newPeriod.value === 'custom') {
          var days = parseInt(newPeriodDays.value, 10);
          if (!days || days < 1) { alert('自定义周期请输入有效天数（≥1）'); return; }
          body.periodDays = days;
        }
      }
      if (newRemind && newRemind.value) body.remindAt = newRemind.value;
      api('/tasks', { method: 'POST', body: body })
        .then(function () {
          newText.value = ''; if (newRemind) newRemind.value = '';
          var bar = $('#newbar'); if (bar) bar.classList.remove('open');
          return refresh();
        })
        .catch(function (err) { alert(err.message); });
    });
  }
}

function startInlineEdit(row) {
  if (row.querySelector('.task-text-input')) return;
  var id = row.getAttribute('data-id');
  var t = taskIndex()[id];
  if (!t || t.archived) return;
  var span = row.querySelector('.task-text');
  if (!span) return;
  var input = document.createElement('input');
  input.className = 'task-text-input';
  input.value = t.text;
  input.maxLength = 500;
  span.replaceWith(input);
  input.focus();
  input.select();
  var finished = false;
  function finish(save) {
    if (finished) return;
    finished = true;
    if (save) {
      var text = input.value.trim();
      if (text && text !== t.text) {
        api('/tasks/' + id, { method: 'PATCH', body: { text: text } })
          .then(refresh)
          .catch(function (err) { alert(err.message); refresh(); });
        return;
      }
    }
    refresh();
  }
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', function () { finish(true); });
}

document.addEventListener('click', function (e) {
  var heatBtn = e.target.closest('[data-heat]');
  if (heatBtn) {
    S.heatMode = heatBtn.getAttribute('data-heat');
    render();
    return;
  }
  var actEl = e.target.closest('[data-act]');
  if (!actEl) return;
  var act = actEl.getAttribute('data-act');
  var row = actEl.closest('.task-row, .archive-row');
  var id = row ? row.getAttribute('data-id') : null;

  if (act === 'new-task') {
    var bar = $('#newbar');
    if (bar) {
      bar.classList.toggle('open');
      if (bar.classList.contains('open')) $('#new-text').focus();
    }
    return;
  }
  if (act === 'section-add') {
    var bar = $('#newbar');
    var typeSel = $('#new-type');
    if (bar && typeSel) {
      bar.classList.add('open');
      typeSel.value = actEl.getAttribute('data-type') || 'daily';
      typeSel.dispatchEvent(new Event('change'));
      $('#new-text').focus();
    }
    return;
  }
  if (act === 'newbar-close') {
    var bar = $('#newbar');
    if (bar) bar.classList.remove('open');
    return;
  }
  if (act === 'remind') {
    if (!id) return;
    S.editRemind = (S.editRemind === id) ? null : id;
    renderTaskSections();
    var remindInput = $('#remind-input');
    if (remindInput) remindInput.focus();
    return;
  }
  if (act === 'remind-save' || act === 'remind-clear' || act === 'remind-cancel') {
    var ed = actEl.closest('.remind-editor');
    var eid = ed ? ed.getAttribute('data-id') : id;
    if (!eid) return;
    if (act === 'remind-cancel') {
      S.editRemind = null;
      renderTaskSections();
      return;
    }
    if (act === 'remind-save') {
      var val = $('#remind-input') ? $('#remind-input').value : '';
      if (!val) { alert('请选择提醒时间，或点击清除'); return; }
      api('/tasks/' + eid, { method: 'PATCH', body: { remindAt: val } })
        .then(function () { S.editRemind = null; return refresh(); })
        .catch(function (err) { alert(err.message); });
      return;
    }
    api('/tasks/' + eid, { method: 'PATCH', body: { remindAt: null } })
      .then(function () { S.editRemind = null; return refresh(); })
      .catch(function (err) { alert(err.message); });
    return;
  }
  if (act === 'banner-done' || act === 'banner-snooze') {
    var item = actEl.closest('.remind-item');
    var bid = item ? item.getAttribute('data-id') : null;
    if (!bid) return;
    if (act === 'banner-done') {
      api('/tasks/' + bid + '/toggle', { method: 'POST', body: { today: S.today } })
        .then(refresh)
        .catch(function (err) { alert(err.message); });
    } else {
      api('/tasks/' + bid, { method: 'PATCH', body: { remindAt: toLocalIso(new Date(Date.now() + 15 * 60 * 1000)) } })
        .then(refresh)
        .catch(function (err) { alert(err.message); });
    }
    return;
  }
  if (act === 'settings') { openSettings(); return; }
  if (!id) return;
  if (act === 'toggle') {
    api('/tasks/' + id + '/toggle', { method: 'POST', body: { today: S.today } })
      .then(refresh)
      .catch(function (err) { alert(err.message); });
  } else if (act === 'archive' || act === 'restore') {
    api('/tasks/' + id + '/archive', { method: 'POST', body: { archived: act === 'archive' } })
      .then(refresh)
      .catch(function (err) { alert(err.message); });
  } else if (act === 'del') {
    api('/tasks/' + id, { method: 'DELETE' })
      .then(refresh)
      .catch(function (err) { alert(err.message); });
  } else if (act === 'prio') {
    var t = taskIndex()[id];
    if (!t) return;
    api('/tasks/' + id, { method: 'PATCH', body: { priority: PRIO_NEXT[t.priority] } })
      .then(refresh)
      .catch(function (err) { alert(err.message); });
  } else if (act === 'edit') {
    startInlineEdit(row);
  }
});

/* ---------- settings page ---------- */
function settingsPageHtml() {
  return '<main class="page settings-page">' +
    '<h1 class="page-title">设置</h1>' +
    '<button class="link-btn settings-back" data-modal="close">← 返回</button>' +

    '<div class="set-row" id="row-io">' +
    '<div class="set-row-head"><h3>数据导入与导出</h3>' +
    '<span class="set-actions"><button class="btn-white" data-modal="import">导入</button>' +
    '<button class="btn-white" data-modal="export">导出</button></span></div>' +
    '<p class="set-desc">导出全部任务数据为 JSON 文件；导入将覆盖当前实例的全部任务数据。</p>' +
    '<input type="file" id="import-file" accept="application/json,.json" hidden>' +
    '<div id="io-area"></div>' +
    '</div>' +

    '<div class="set-row" id="row-account">' +
    '<div class="set-row-head"><h3>账户管理</h3>' +
    '<span class="set-actions"><button class="btn-white" data-modal="account">修改</button></span></div>' +
    '<p class="set-desc">修改用户名或密码；修改密码需先验证当前密码。</p>' +
    '<div id="account-area"></div>' +
    '</div>' +

    '<div class="set-row" id="row-clear">' +
    '<div class="set-row-head"><h3>清空数据</h3>' +
    '<span class="set-actions"><button class="btn-danger" data-modal="clear">清空</button></span></div>' +
    '<p class="set-desc">删除本实例的所有数据，注销账户并将实例恢复到初始状态。需验证用户名与密码继续。</p>' +
    '<div id="clear-area"></div>' +
    '</div>' +

    '<div class="set-row" id="row-notify">' +
    '<div class="set-row-head"><h3>任务提醒通知</h3>' +
    '<span class="set-actions"><button class="btn-white" data-modal="notify">开启通知</button></span></div>' +
    '<p class="set-desc" id="notify-desc">在浏览器开启通知后，到点的任务会弹出系统通知提醒。</p>' +
    '<div id="notify-area"></div>' +
    '</div>' +

    '<div class="set-row" id="row-logout">' +
    '<div class="set-row-head"><h3>退出登录</h3>' +
    '<span class="set-actions"><button class="btn-white" data-modal="logout">登出</button></span></div>' +
    '<p class="set-desc">退出当前登录会话，需重新登录才能访问本实例任务。</p>' +
    '</div>' +
    '<p class="set-version">Revo v' + APP_VERSION + '</p>' +
    '</main>';
}

function renderSettings(app) {
  app.innerHTML = headerHtml('settings') + settingsPageHtml() + bottomNavHtml('settings');
  document.body.classList.add('has-bottomnav');
  var desc = $('#notify-desc');
  if (desc && ('Notification' in window)) {
    if (Notification.permission === 'granted') {
      desc.textContent = '通知已开启：到点的任务会弹出系统通知。';
    } else if (Notification.permission === 'denied') {
      desc.textContent = '通知权限被拒绝：请在浏览器站点设置中允许通知。';
    }
  } else if (desc) {
    desc.textContent = '当前浏览器不支持系统通知，仍可在页面内查看待办提醒。';
  }
}

function closeSettings() {
  location.hash = S.settingsReturn || '#/';
}

function openSettings() {
  if (currentRoute() !== 'settings') {
    if (location.hash && location.hash !== '#/settings') S.settingsReturn = location.hash;
    location.hash = '#/settings';
  }
}

function setMsg(area, text, ok) {
  var el = $('#' + area);
  if (!el) return;
  var msg = el.querySelector('.set-msg');
  if (!msg) {
    msg = document.createElement('p');
    el.insertBefore(msg, el.firstChild);
  }
  msg.className = 'set-msg ' + (ok ? 'ok' : 'err');
  msg.textContent = text;
}

function toggleArea(areaId, html) {
  var area = $('#' + areaId);
  if (!area) return null;
  if (area.innerHTML) { area.innerHTML = ''; return null; }
  area.innerHTML = html;
  return area;
}

var pendingImport = null;

function handleModalAction(act) {
  if (act === 'close') { closeSettings(); return; }
  if (act === 'notify') {
    if (!('Notification' in window)) { setMsg('notify-area', '当前浏览器不支持通知', false); return; }
    Notification.requestPermission().then(function (p) {
      if (p === 'granted') {
        setMsg('notify-area', '通知已开启', true);
        var desc = $('#notify-desc');
        if (desc) desc.textContent = '通知已开启：到点的任务会弹出系统通知。';
        var payload = { body: '到点的任务会在这里提醒你', tag: 'revo-test' };
        if (navigator.serviceWorker && navigator.serviceWorker.controller) {
          navigator.serviceWorker.getRegistration().then(function (reg) {
            if (reg) reg.showNotification('Revo 提醒已开启', payload);
            else new Notification('Revo 提醒已开启', payload);
          });
        } else {
          new Notification('Revo 提醒已开启', payload);
        }
      } else {
        setMsg('notify-area', p === 'denied' ? '通知权限被拒绝：请在浏览器站点设置中允许通知。' : '通知未开启', false);
      }
    });
    return;
  }
  if (act === 'logout') {
    api('/logout', { method: 'POST' }).then(function () {
      closeSettings();
      S.authed = false;
      S.tasks = [];
      S.completions = [];
      showAuth('login');
    }).catch(function (err) { alert(err.message); });
    return;
  }
  if (act === 'export') {
    var a = document.createElement('a');
    a.href = '/api/export?today=' + S.today;
    a.download = 'revo-export-' + S.today + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  if (act === 'import') { $('#import-file').click(); return; }
  if (act === 'account') {
    var area = toggleArea('account-area',
      '<div class="set-form">' +
      '<div class="auth-row"><label>新用户名</label><input id="acc-user" placeholder="新用户名" maxlength="32"></div>' +
      '<button class="btn-white" data-modal="save-user">保存用户名</button>' +
      '<div class="auth-row"><label>当前密码</label><input id="acc-cur" type="password" placeholder="当前密码"></div>' +
      '<div class="auth-row"><label>新密码</label><input id="acc-new" type="password" placeholder="新密码（至少 6 位）"></div>' +
      '<button class="btn-white" data-modal="save-pass">保存新密码</button>' +
      '</div>');
    if (area) $('#acc-user').value = S.username || '';
    return;
  }
  if (act === 'save-user') {
    api('/account/username', { method: 'POST', body: { username: $('#acc-user').value.trim() } })
      .then(function (r) {
        S.username = r.username;
        setMsg('account-area', '用户名已更新', true);
        var u = $('#acc-user'); if (u) u.value = r.username;
      })
      .catch(function (err) { setMsg('account-area', err.message, false); });
    return;
  }
  if (act === 'save-pass') {
    api('/account/password', { method: 'POST', body: { currentPassword: $('#acc-cur').value, newPassword: $('#acc-new').value } })
      .then(function () { setMsg('account-area', '密码已更新', true); $('#acc-cur').value = ''; $('#acc-new').value = ''; })
      .catch(function (err) { setMsg('account-area', err.message, false); });
    return;
  }
  if (act === 'clear') {
    toggleArea('clear-area',
      '<div class="confirm-box"><p>删除本实例的所有数据，注销账户并将实例恢复到初始状态。需验证用户名与密码继续。</p>' +
      '<div class="set-form">' +
      '<div class="auth-row"><label>用户名</label><input id="clear-user" placeholder="用户名"></div>' +
      '<div class="auth-row"><label>密码</label><input id="clear-pass" type="password" placeholder="密码"></div>' +
      '<div id="clear-msg"></div>' +
      '<button class="btn-danger" data-modal="clear-confirm">确认清空</button>' +
      '</div></div>');
    return;
  }
  if (act === 'clear-confirm') {
    api('/clear', { method: 'POST', body: { username: $('#clear-user').value, password: $('#clear-pass').value } })
      .then(function () {
        closeSettings();
        S.authed = false;
        S.registered = false;
        S.tasks = [];
        S.completions = [];
        showAuth('register');
      })
      .catch(function (err) { setMsg('clear-msg', err.message, false); });
    return;
  }
  if (act === 'import-confirm') {
    if (!pendingImport) return;
    api('/import', { method: 'POST', body: pendingImport })
      .then(function () {
        pendingImport = null;
        refresh().then(function () { setMsg('io-area', '导入成功', true); });
      })
      .catch(function (err) { setMsg('io-area', err.message, false); });
    return;
  }
  if (act === 'import-cancel') {
    pendingImport = null;
    $('#io-area').innerHTML = '';
  }
}

document.addEventListener('change', function (e) {
  if (e.target && e.target.id === 'import-file') {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { setMsg('io-area', '文件超过 2MB 上限', false); e.target.value = ''; return; }
    var reader = new FileReader();
    reader.onload = function () {
      var data = null;
      try { data = JSON.parse(reader.result); } catch (err) { data = null; }
      if (!data || typeof data !== 'object' || !Array.isArray(data.tasks) || !Array.isArray(data.completions)) {
        setMsg('io-area', '文件格式不正确：需要包含 tasks 与 completions 的 Revo 导出文件', false);
        e.target.value = '';
        return;
      }
      pendingImport = { tasks: data.tasks, completions: data.completions };
      $('#io-area').innerHTML =
        '<div class="confirm-box"><p>将导入 ' + data.tasks.length + ' 个任务、' + data.completions.length +
        ' 条完成记录，并覆盖当前全部任务数据。确定导入吗？</p>' +
        '<span class="set-actions"><button class="btn-white" data-modal="import-confirm">确认导入</button>' +
        '<button class="btn-white" data-modal="import-cancel">取消</button></span></div>';
      e.target.value = '';
    };
    reader.readAsText(file);
  }
});

document.addEventListener('click', function (e) {
  var el = e.target.closest('[data-modal]');
  if (el) handleModalAction(el.getAttribute('data-modal'));
});

/* ---------- drag & drop (pointer events on the drag handle) ---------- */
function subtreeIdsClient(rootId) {
  var keep = {};
  var byParent = {};
  for (var i = 0; i < S.tasks.length; i++) {
    var t = S.tasks[i];
    if (t.parentId === null) continue;
    (byParent[t.parentId] = byParent[t.parentId] || []).push(t.id);
  }
  var stack = [rootId];
  while (stack.length) {
    var id = stack.pop();
    if (keep[id]) continue;
    keep[id] = true;
    stack = stack.concat(byParent[id] || []);
  }
  return keep;
}

function siblingsExcluding(parentId, type, excludeId) {
  return sortTasks(S.tasks.filter(function (t) {
    return t.parentId === parentId && t.type === type && t.id !== excludeId && !t.archived;
  }));
}

var drag = null;

function clearDropMarks() {
  var marks = document.querySelectorAll('.task-row.drop-before, .task-row.drop-after, .task-row.drop-inside');
  for (var i = 0; i < marks.length; i++) {
    marks[i].classList.remove('drop-before', 'drop-after', 'drop-inside');
  }
}

function initDrag() {
  document.addEventListener('pointerdown', function (e) {
    if (drag) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var handle = e.target.closest ? e.target.closest('.drag-handle') : null;
    if (!handle) return;
    var row = handle.closest('.task-row');
    if (!row) return;
    var t = taskIndex()[row.getAttribute('data-id')];
    if (!t || t.archived) return;
    drag = { id: t.id, task: t, row: row, startX: e.clientX, startY: e.clientY, active: false, target: null, mode: null, indicator: null };
    try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  });
  document.addEventListener('pointermove', function (e) {
    if (!drag) return;
    if (!drag.active) {
      if (Math.abs(e.clientX - drag.startX) < 6 && Math.abs(e.clientY - drag.startY) < 6) return;
      drag.active = true;
      drag.row.classList.add('dragging');
      var ind = document.createElement('div');
      ind.className = 'drop-indicator';
      document.body.appendChild(ind);
      drag.indicator = ind;
    }
    updateDragTarget(e.clientX, e.clientY);
    e.preventDefault();
  });
  document.addEventListener('pointerup', function () { finishDrag(); });
  document.addEventListener('pointercancel', function () { finishDrag(); });
}

function updateDragTarget(x, y) {
  var t = drag.task;
  clearDropMarks();
  if (drag.indicator) drag.indicator.style.display = 'none';
  drag.target = null;
  drag.mode = null;
  var els = document.elementsFromPoint(x, y);
  var row = null;
  for (var i = 0; i < els.length; i++) {
    row = els[i].closest ? els[i].closest('.task-row') : null;
    if (row) break;
  }
  if (!row || row === drag.row) return;
  var target = taskIndex()[row.getAttribute('data-id')];
  if (!target || target.archived || target.type !== t.type || target.id === t.id) return;
  if (subtreeIdsClient(t.id)[target.id]) return; // 不允许移动进自己的子树
  var rect = row.getBoundingClientRect();
  var rel = (y - rect.top) / Math.max(rect.height, 1);
  var mode;
  if (rel < 0.3) mode = 'before';
  else if (rel > 0.7) mode = 'after';
  else mode = t.type === 'long' ? 'inside' : (rel < 0.5 ? 'before' : 'after');
  drag.target = target;
  drag.mode = mode;
  if (mode === 'inside') {
    row.classList.add('drop-inside');
  } else {
    row.classList.add(mode === 'before' ? 'drop-before' : 'drop-after');
    var ind = drag.indicator;
    ind.style.display = 'block';
    ind.style.left = rect.left + 'px';
    ind.style.width = rect.width + 'px';
    ind.style.top = (mode === 'before' ? rect.top - 4 : rect.bottom - 2) + 'px';
  }
}

function finishDrag() {
  if (!drag) return;
  var d = drag;
  drag = null;
  d.row.classList.remove('dragging');
  if (d.indicator) d.indicator.remove();
  clearDropMarks();
  if (!d.active || !d.target) return;
  var t = d.task, target = d.target, mode = d.mode;
  var parentId, index;
  if (mode === 'inside') {
    parentId = target.id;
    index = siblingsExcluding(target.id, t.type, t.id).length;
  } else {
    parentId = target.parentId;
    var sibs = siblingsExcluding(parentId, t.type, t.id);
    index = -1;
    for (var i = 0; i < sibs.length; i++) {
      if (sibs[i].id === target.id) { index = i; break; }
    }
    if (index === -1) return;
    if (mode === 'after') index += 1;
  }
  api('/tasks/' + t.id + '/move', { method: 'POST', body: { parentId: parentId, index: index } })
    .then(refresh)
    .catch(function (err) { alert(err.message); refresh(); });
}

/* ---------- boot ---------- */
function registerSW() {
  if (!navigator.serviceWorker) return;
  var ok = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!ok) return;
  navigator.serviceWorker.register('/sw.js').catch(function () {});
}

/* ---------- reminders: web notifications ---------- */
function notifiedIds() {
  try { return JSON.parse(localStorage.getItem('revo-notified') || '[]'); } catch (e) { return []; }
}

function checkDue() {
  if (!S.authed) return;
  var due = S.tasks.filter(isOverdue);
  var banner = $('#reminder-banner');
  var app = $('#app');
  if (app && currentRoute() === 'main' && (!!banner !== (due.length > 0))) {
    var ae = document.activeElement;
    var typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA');
    if (!typing) renderMain(app);
  }
  if (!due.length) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if (!navigator.serviceWorker || !navigator.serviceWorker.controller) return;
  var dueIds = {};
  for (var i = 0; i < due.length; i++) dueIds[due[i].id] = true;
  var seen = notifiedIds().filter(function (nid) { return dueIds[nid]; });
  var fresh = false;
  for (var j = 0; j < due.length; j++) {
    (function (t) {
      if (seen.indexOf(t.id) !== -1) return;
      seen.push(t.id);
      fresh = true;
      navigator.serviceWorker.getRegistration().then(function (reg) {
        if (reg) reg.showNotification('该完成任务：' + t.text, {
          body: (t.remindAt || '').replace('T', ' ') + ' · ' + (PRIO_LABEL[t.priority] || '中') + '优先级',
          tag: 'revo-' + t.id,
          data: { id: t.id }
        });
      });
    })(due[j]);
  }
  if (fresh) {
    try { localStorage.setItem('revo-notified', JSON.stringify(seen.slice(-200))); } catch (e) {}
  }
}

setInterval(checkDue, 30000);
document.addEventListener('visibilitychange', function () {
  if (!document.hidden) checkDue();
});

setInterval(function () {
  var t = localToday();
  if (t !== S.today) {
    S.today = t;
    if (S.authed) refresh();
  }
}, 60000);

api('/status')
  .then(function (st) {
    S.registered = st.registered;
    if (st.loggedIn) {
      S.authed = true;
      S.username = st.username;
      refresh();
    } else {
      showAuth(st.registered ? 'login' : 'register');
    }
  })
  .catch(function () {
    showAuth('login');
  });

registerSW();
initDrag();
