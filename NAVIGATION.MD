# NAVIGATION.MD — 项目文件地图

随代码更新的文件地图。项目说明见 [README.MD](README.MD)，进展与注意事项见 [AGENTS.MD](AGENTS.MD)。

## 根目录

| 文件 | 内容 |
| --- | --- |
| [README.MD](README.MD) | 项目介绍、网页部署指南、功能清单、开发与验证 |
| [AGENTS.MD](AGENTS.MD) | 项目进展与开发注意事项（给智能体/开发者） |
| [NAVIGATION.MD](NAVIGATION.MD) | 本文件 |
| [DESIGN.MD](DESIGN.MD) | 早期设计规范（部分描述滞后于实现，以代码为准） |
| [设计草图/](设计草图/) | 设计草图图片 |
| [Revo_Logo.jpg](Revo_Logo.jpg) | Logo 源图（`scripts/gen-icons.mjs` 由此生成各尺寸图标） |
| [package.json](package.json) / [package-lock.json](package-lock.json) | npm 脚本与开发依赖（esbuild、wrangler、playwright、sharp） |
| [wrangler.jsonc](wrangler.jsonc) | 旧 Durable Objects 入口的本地配置（维护用） |
| [wrangler.single.jsonc](wrangler.single.jsonc) | D1 单文件版本地开发配置（端口 8797） |
| [wrangler.live.jsonc](wrangler.live.jsonc) | 线上验证实例部署配置 |
| [.gitignore](.gitignore) | 排除 `.secrets/`、`.wrangler/`、`toolchain/`、`dist/`、`shots/` 等 |

## src/ — 后端源码（TypeScript）

| 文件 | 内容 |
| --- | --- |
| [single-worker.ts](src/single-worker.ts) | 单文件入口：API 分发、内嵌静态资源响应、SPA 回退、缺绑定 503 引导页 |
| [d1.ts](src/d1.ts) | D1 请求适配：加载/保存/并发保护 |
| [d1-store.ts](src/d1-store.ts) | D1 存储实现：版本化 JSON、超限分块、CAS、损坏检测 |
| [revo-service.ts](src/revo-service.ts) | 共用业务：账户/会话/任务/导入导出；`periodWindow` 周期窗口、`/archive`、`/move` 路由 |
| [validate.ts](src/validate.ts) | 输入校验（用户名/密码/任务文本/周期/导入结构） |
| [types.ts](src/types.ts) | 类型定义：Task、TaskType、TaskPeriod、State |
| [auth.ts](src/auth.ts) | 会话与密码散列（旧 DO 入口共用） |
| [worker.ts](src/worker.ts) | 旧 Durable Objects 入口（维护用，非推荐部署） |
| [assets.d.ts](src/assets.d.ts) | 虚拟模块 `revo:assets` 的类型声明 |

## public/ — 前端源码（构建时内嵌进单文件）

| 文件 | 内容 |
| --- | --- |
| [index.html](public/index.html) | 页面骨架（`#app`、footer） |
| [app.js](public/app.js) | 全部前端逻辑：hash 路由、渲染、拖拽、设置页、API 封装（ES5 风格，无框架） |
| [style.css](public/style.css) | 样式：桌面顶栏 / 移动底栏切换、卡片、拖拽指示、设置页 |
| [sw.js](public/sw.js) | Service Worker：静态资源内容哈希缓存，API 只走网络 |
| [manifest.webmanifest](public/manifest.webmanifest) | PWA 清单 |
| [icons/](public/icons/) | 各尺寸 PNG 图标（生成产物，源图 Revo_Logo.jpg） |

## app/ — Android 原生 APP（Java，无第三方库）

| 文件 | 内容 |
| --- | --- |
| [AndroidManifest.xml](app/AndroidManifest.xml) | 应用清单（cleartext 允许本地调试地址） |
| [MainActivity.java](app/java/com/revo/app/MainActivity.java) | 入口：Activity 生命周期、导航切换、会话恢复 |
| [Api.java](app/java/com/revo/app/Api.java) | HTTP 客户端：HttpURLConnection、cookie 管理、API 封装 |
| [Models.java](app/java/com/revo/app/Models.java) | 任务/状态数据模型与 JSON 解析 |
| [LoginView.java](app/java/com/revo/app/LoginView.java) | 登录/注册页 |
| [HomeView.java](app/java/com/revo/app/HomeView.java) | 主页三区列表、长按拖拽排序与嵌套、下拉刷新、提醒横幅 |
| [ArchiveView.java](app/java/com/revo/app/ArchiveView.java) | 归档页三区、还原/删除 |
| [Ui.java](app/java/com/revo/app/Ui.java) | 通用控件与对话框（创建/编辑/确认） |
| [Reminders.java](app/java/com/revo/app/Reminders.java) | AlarmManager 精确闹钟调度与取消、待触发提醒持久化 |
| [RemindReceiver.java](app/java/com/revo/app/RemindReceiver.java) | 到期通知（动作：完成/稍后 15 分钟） |
| [BootReceiver.java](app/java/com/revo/app/BootReceiver.java) | 开机后重排未触发的提醒 |

## scripts/ — 构建与验证脚本

| 文件 | 内容 |
| --- | --- |
| [build-worker.mjs](scripts/build-worker.mjs) | esbuild 打包单文件 Worker（内嵌 public 资源，输出 RELEASE/0.1.0/revo-worker.js） |
| [build-apk.mjs](scripts/build-apk.mjs) | Android APK 构建（javac/d8/apksigner，输出 dist/Revo-0.1.0.apk） |
| [download-toolchain.cmd](scripts/download-toolchain.cmd) | 下载 Android 构建工具链到 toolchain/ |
| [gen-icons.mjs](scripts/gen-icons.mjs) / [gen-app-icons.mjs](scripts/gen-app-icons.mjs) | 由 Logo 生成网页/APK 图标 |
| [verify-assets.mjs](scripts/verify-assets.mjs) | 构建产物内嵌资源完整性校验 |
| [verify-restart.mjs](scripts/verify-restart.mjs) | 本地服务重启后的数据持久化校验 |

## test/ — 测试

| 文件 | 内容 |
| --- | --- |
| [e2e.mjs](test/e2e.mjs) | 浏览器端到端测试（28 项，Playwright + Chrome 无头；`REVO_E2E_ALLOW_RESET=1` 才允许清空实例） |
| [d1-store.mjs](test/d1-store.mjs) | D1 存储单元测试（并发 CAS、分块、损坏回滚，9 项） |
| [mumu-smoke.mjs](test/mumu-smoke.mjs) | Android 实机通用烟测（MuMu + adb，注册/创建/拖拽/归档/持久化/登出，15 项） |
| [android-reminder-smoke.mjs](test/android-reminder-smoke.mjs) | Android 提醒烟测（横幅/稍后/闹钟/通知/通知动作，11 项） |
| [verify-app.mjs](test/verify-app.mjs) | Android 模拟器验证脚本（CDP + adb，旧 WebView 方案） |
| [verify-live2.mjs](test/verify-live2.mjs) | 线上实例验证脚本（`LIVE_BASE` / `LIVE_USER` / `LIVE_PASS` 环境变量提供地址与凭据，不写入仓库） |

## RELEASE/0.1.0/ — 发布产物

| 文件 | 内容 |
| --- | --- |
| [revo-worker.js](RELEASE/0.1.0/revo-worker.js) | 单文件 Worker（构建产物，含全部网页资源；勿手改） |
| [Revo-0.1.0.apk](RELEASE/0.1.0/Revo-0.1.0.apk) | Android 测试包（构建产物） |
| [README.md](RELEASE/0.1.0/README.md) | 发布说明：部署步骤与验证状态 |

## 本机忽略目录（不提交）

| 目录 | 内容 |
| --- | --- |
| `.secrets/` | Cloudflare API token、APK 签名密钥 |
| `.wrangler/` | 本地 D1 数据（`.wrangler/single-local/` 为 8797 端口实例） |
| `toolchain/` | Android 构建 toolchain（JDK、build-tools） |
| `dist/` | APK 构建输出 |
| `shots/` | e2e 截图与报告（测试产物） |
