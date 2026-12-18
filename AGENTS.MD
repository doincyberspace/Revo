# AGENTS.MD — 项目进展与开发注意事项

给在本仓库工作的智能体与开发者看的说明。项目文档面向用户的部分见 [README.MD](README.MD)，文件地图见 [NAVIGATION.MD](NAVIGATION.MD)。

## 项目是什么

Revo：单用户 To-Do 应用。一个 Cloudflare Worker + 一个 D1 数据库就是一个完整实例；提供网页/PWA 与配套 Android APP。每个实例只注册一个账户，没有找回密码。

- 后端与网页打包成**一个 JS 文件**（`RELEASE/0.1.0/revo-worker.js`），用户在 Cloudflare 网页控制台创建 Worker、绑定 D1（变量名 `REVO_DB`）、粘贴代码即可部署，无需 Node 或命令行。
- Android APP 是**原生 GUI**（无 WebView、无第三方库），通过 HTTP + 会话 cookie 与同一实例通信。

## 当前进展（v0.1.0）

- 任务提醒（网页 + Android）：任务可设 `remindAt`（本地时间 `YYYY-MM-DDTHH:mm`，精确到分钟）。网页端到期横幅（一键完成/稍后 15 分钟）、提醒编辑器、浏览器通知（Service Worker `showNotification`，30 秒轮询 + `visibilitychange`，localStorage 去重，稍后到期会再次提醒）；Android 端 `AlarmManager` 精确闹钟（API 31+ 用 `canScheduleExactAlarms` 判断）+ `RemindReceiver` 系统通知，通知上可直接完成或延后，开机后 `BootReceiver` 重排未触发提醒，设置页有通知权限和精确闹钟入口。
- 三类任务：固定任务（完成周期：每日/每周/每半月/每月/每半年/自定义天数）、单次任务、长期任务（父子嵌套，深度上限 10）。

已完成并经过本地 e2e（28 项检查全部通过）与 MuMu 实机烟测（通用 15 项 + 提醒 11 项全部通过）：

- 固定任务按周期窗口判定完成状态：每日=当天；每周=周一启；每半月=1–15/16–月末；每月=自然月；每半年=1–6/7–12 月；自定义=最近 N 天滚动窗口。窗口始终以“今天”为结束。
- 任务卡片区标题右侧有 ＋ 按钮，点击展开新增栏并预选类型。
- 拖拽：按住行首 ≡ 手柄拖动排序；拖到长期任务中部可嵌套（仅长期任务可嵌套，不能拖进自己的子树）。
- 归档：三种任务类型都可归档/还原，归档页分三区展示；单次/长期任务完成时自动归档整个子树，撤销完成时自动还原。
- 导航：桌面端只有顶栏（主页/归档/设置 + 搜索 + 新建 + 设置入口）；移动端只有底栏（主页/归档/设置），搜索在内容区顶部。设置是独立页面（`#/settings`），不是弹窗。
- 热力图（年/月/周）、JSON 导出导入（≤2 MiB）、账户管理、登出（撤销当前会话）、清空实例。
- PWA：manifest + Service Worker，静态资源按内容哈希缓存，API 永不缓存，离线时 API 请求直接失败而不返回缓存数据。
- Android 原生 APP：登录页、主页三区、归档页、设置页（改地址/账户/清空/导出/导入/登出），长按拖拽排序与嵌套，下拉刷新，系统通知提醒，会话保存在 SharedPreferences，杀进程重开保持登录。

版本号保持 **0.1.0**（热更新，不升版本号）。README 与发布说明按“首次发布”的口径撰写，不出现迭代史。

## 架构与关键机制

```
浏览器/PWA ─┐
Android APP ─┴─> Cloudflare Worker（单文件 revo-worker.js）──> D1（REVO_DB 绑定）
```

- `src/single-worker.ts`：单文件入口。`/api/*` 全部走后端；其余 GET 返回内嵌静态资源，HTML 文档请求回退到 index.html（SPA）。缺 `REVO_DB` 绑定时非 API 路由返回 503 引导页。
- `src/d1.ts` / `src/d1-store.ts`：D1 持久化适配。状态以版本化 JSON 存储，超限分块，带乐观并发（CAS）控制；并发冲突返回 `STATE_CONFLICT`（HTTP 409），损坏返回 `STATE_CORRUPT`，都不会用空数据覆盖现有状态。
- `src/revo-service.ts`：两种存储入口共用的业务逻辑（账户、会话、任务、导入导出）。`periodWindow(period, periodDays, today)` 计算固定任务周期窗口，`fixedDone()` 由完成记录判定当前是否完成。
- `src/worker.ts` + `wrangler.jsonc`：旧 Durable Objects 多文件入口，仅为老实例维护保留，不再作为推荐部署方式。
- `scripts/build-worker.mjs`：esbuild 打包。按明确清单读取 `public/` 资源，压缩后内嵌为虚拟模块 `revo:assets`；PNG 转 base64；Service Worker 的缓存名替换为静态资源内容哈希。输出到 `RELEASE/0.1.0/revo-worker.js`，打印字节数与 SHA-256，重复构建哈希一致。

## 开发注意事项（容易踩坑）

1. **改了 `public/` 或 `src/` 之后必须 `npm run build:worker` 再测试。** 本地 `npm run dev:single`（端口 8797）加载的是构建产物，不监听源文件变化。只改源码不构建 = 测的是旧代码。
2. **前端是无框架 ES5 风格 JS**（`var`、字符串拼 HTML、全局 `S` 状态、`render()` 全量重绘）。保持风格一致；`data-act` / `data-modal` 属性驱动事件委托。
3. **路由是 hash 路由**：`#/` 主页、`#/archive` 归档、`#/settings` 设置、`#/auth` 登录。设置页返回用 `S.settingsReturn` 记录来源。`body.has-bottomnav` 控制移动端底栏留白。
4. **API 语义**：
   - `POST /api/tasks/:id/archive {archived:bool}`：归档/还原整个子树；还原时若任务已完成（非固定任务）会撤销最近一次完成记录。
   - `POST /api/tasks/:id/move {parentId,index}`：同父同类型内重排；嵌套仅限长期任务；`index` 是“从同级列表移除自己之后”的插入位置；服务端校验环形引用与深度。
   - 固定任务的 `done` 由完成记录 + 周期窗口推导，不直接存储；`PATCH /api/tasks/:id` 可改 `period` / `periodDays`。
   - `remindAt`（`YYYY-MM-DDTHH:mm` 或 null）：`POST /api/tasks`、`PATCH /api/tasks/:id`、导入均可设置；null/空串表示清除。
5. **并发冲突**：前端捕获 `STATE_CONFLICT` 后刷新状态并提示用户重试，绝不自动重放写操作。导入/保存设置等异步操作后如需 `refresh()`，注意它会重绘设置页、清掉正在编辑的表单——先出结果提示再刷新，或原地更新。
6. **e2e 测试**（`test/e2e.mjs`，28 项）：必须带 `REVO_E2E_ALLOW_RESET=1`（会清空目标实例数据），指向专用测试实例；跑完自动清掉测试账户。移动端检查用 390×844 视口，此时顶栏隐藏——找设置入口用 `openSettingsUi()`（底栏链接），不要点顶栏按钮。树形渲染中 `.task-children` 是任务行的**兄弟节点**，不是子节点。
7. **Android 构建**：`node scripts/build-apk.mjs` 输出 `dist/Revo-0.1.0.apk`；工具链用 `scripts/download-toolchain.cmd` 下载（JDK 17 + build-tools 34），放在被忽略的 `toolchain/`。签名密钥在被忽略的 `.secrets/`，不存在时自动生成测试密钥；升级安装需同签名。
8. **Android 提醒与实机测试**：提醒走 `AlarmManager` 精确闹钟，`RemindReceiver` 发通知（动作"完成/稍后"经 `goAsync` + 异步 API），`BootReceiver` 开机重排；改提醒逻辑后重装 APK 即可，无需重启模拟器。MuMu 的 `dumpsys notification` **不打印通知文本**（只显示 `String`），验证通知要用 `cmd statusbar expand-notifications` + `uiautomator dump` 从通知栏阴影找文本/动作（动作按钮 resource-id 为 `android:id/action0`）。下拉刷新用 `dispatchTouchEvent` 实现（不能用 `onInterceptTouchEvent`——空白区域触摸不会经过它）。ESC 键会取消 Android 对话框（按键 111），不要在对话框打开时隐藏输入法。
9. **部署**：推荐路径是 Cloudflare 网页控制台粘贴 `revo-worker.js`（见 README）。本仓库的线上验证实例用 `npx wrangler deploy --config wrangler.live.jsonc`（需要 API token 有 Workers Scripts:Edit + D1:Edit，token 放在被忽略的 `.secrets/cf-token.txt`；本机访问 Cloudflare API 需要代理）。
10. **不要提交**：`.secrets/`、`.wrangler/`、`toolchain/`、`dist/`、`shots/`、日志与临时探针脚本。测试截图目录 `shots/` 是产物，不是源码。
11. **UI 文案用中文**；版本号处处保持 0.1.0（新增栏、设置页、APK、manifest）。

## 验证状态

- 本地：`test/e2e.mjs` 28/28 通过（含任务提醒横幅/稍后/编辑器、导出下载、离线 shell、登出会话撤销、清空重置）；`test/d1-store.mjs` 9/9（并发 CAS、分块、损坏回滚、登出后提交）；`scripts/verify-assets.mjs` 3/3；`scripts/verify-restart.mjs` 重启持久化通过。
- 线上：同一构建部署到专用验证实例（`https://<your-worker>.<your-subdomain>.workers.dev`，地址不写入仓库）后 e2e 28/28 通过；数字与响应头核对见 [RELEASE/0.1.0/README.md](RELEASE/0.1.0/README.md)。
- Android 实机（MuMu）：通用烟测 15/15（`test/mumu-smoke.mjs`，注册/创建/拖拽/归档/持久化/登出）+ 提醒烟测 11/11（`test/android-reminder-smoke.mjs`，横幅/稍后/闹钟/通知/通知动作）。两个脚本都会先重置本地实例。
- 发布件：`RELEASE/0.1.0/revo-worker.js` 与 `RELEASE/0.1.0/Revo-0.1.0.apk`，构建即校验（字节/哈希打印，重复构建一致）。
