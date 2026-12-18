# Revo

单用户 To-Do 应用，提供网页/PWA 和配套 Android APP。**推荐使用单文件 Worker 版：在 Cloudflare 网页上创建 Worker、绑定 D1 数据库，再粘贴一个 JS 文件即可部署。** 日常部署不需要安装 Node.js、运行命令或上传静态资源目录。

每个实例只注册一个账户。首次部署后请立即注册，并保管好密码；目前没有找回密码功能。

## 发布文件

| 文件                                             | 用途                                                |
| ---------------------------------------------- | ------------------------------------------------- |
| [revo-worker.js](RELEASE/0.1.0/revo-worker.js) | 网页部署用的单文件 ES Module，包含后端、网页、样式、图标和 Service Worker |
| [Revo-0.1.0.apk](RELEASE/0.1.0/Revo-0.1.0.apk) | 现有 Android 7.0+ 测试包，debug 签名；绑定自己的实例地址使用          |
| [发布说明](RELEASE/0.1.0/README.md)                | 发布内容、部署入口及验证状态                                    |

单文件版的数据库绑定名固定为 **`REVO_DB`**，类型为 **D1 database**。网页、图标等已内嵌在 JS 中。

## 通过 Cloudflare 网页部署

准备一个 Cloudflare 账户，并下载或打开 [revo-worker.js](RELEASE/0.1.0/revo-worker.js)。以下操作全部在 [Cloudflare 控制台](https://dash.cloudflare.com/) 完成。按钮名称可能随控制台语言和版本略有变化。

1. **创建 Worker。** 进入 **Workers & Pages → Create application → Start with Hello World**，填写独立名称，例如 `revo-home`，点击 **Deploy**。若首次开通 Workers 时要求配置 `workers.dev` 子域名，按网页向导完成。
2. **创建数据库。** 进入 **Storage & databases → D1 SQL database → Create database**，填写名称，例如 `revo-home-data`，完成创建。每个 Revo 实例使用独立数据库。
3. **添加绑定。** 返回刚创建的 Worker，进入 **Bindings → Add binding → D1 database**。变量名准确填写 **`REVO_DB`**，选择上一步的数据库，保存绑定。
4. **粘贴单文件代码。** 打开 Worker 的 **Edit code**，选中默认的 `worker.js` 编辑页，全选其内容，替换为下载的 [revo-worker.js](RELEASE/0.1.0/revo-worker.js) 的**全部内容**。保留代码中的 `export default`，点击 **Deploy** 发布。
5. **打开正式地址。** 访问 Worker 页面给出的 `https://你的名称.你的子域名.workers.dev`，而不是编辑器的预览地址。首次 API 请求会自动建表并初始化空实例，无需执行 SQL。
6. **注册并使用。** 注册自己的用户名和密码。注册成功后，该实例关闭注册入口，之后使用登录。桌面端为顶栏导航，手机端为底部导航（主页、归档、设置）；设置是独立页面，可导出数据、管理账户和登出。

控制台部署路径参考 Cloudflare 的 [D1 入门文档](https://developers.cloudflare.com/d1/get-started/)。本仓库的单文件已包含建表逻辑，因此省去了手动初始化 SQL 的步骤。

### 升级与数据迁移

- **升级已有 D1 单文件实例：** 先在设置中导出 JSON 备份，再在原 Worker 的编辑器里替换 JS 并部署，保持 `REVO_DB` 指向原数据库。刷新网页后加载新版本。账户、任务和会话保存在 D1 中。
- **从旧 Durable Objects 实例迁移：** 在旧实例设置中导出 JSON；按上面的网页步骤创建一个新的 D1 实例；在新实例注册后，通过设置中的导入恢复任务和完成记录。账户、密码和登录会话需要在新实例重新建立。
- **更换 Android 绑定地址：** 打开 APP 的设置页，修改服务器地址并重新登录。

导入文件上限为 **2 MiB（2,097,152 个 UTF-8 字节）**，导入会覆盖任务和完成记录。遇到并发更新冲突时，网页会加载最新状态并显示提示，请确认内容后再次操作。

### 常见问题

| 现象                                                      | 处理方法                                                                  |
| ------------------------------------------------------- | --------------------------------------------------------------------- |
| 首页提示尚未完成部署，或 `/api/status` 返回 503、`CONFIGURATION_ERROR` | 检查绑定类型为 D1，变量名为 `REVO_DB`，数据库已选中，绑定和代码均已部署                            |
| 新地址却直接显示登录                                              | 检查是否误用了已有实例的数据库；一个数据库对应一个账户和一份任务数据                                    |
| 看到 Hello World 或旧页面                                     | 确认粘贴完整文件后点击了 Deploy，并访问正式地址；刷新或关闭旧标签页后重开                              |
| `/api/export` 下载成网页                                     | 使用单文件 JS 的完整内容；API 路由应返回 JSON，响应头包含 `Content-Disposition: attachment` |
| 返回 `STATE_CONFLICT` / HTTP 409                          | 另一个窗口或设备刚更新过数据；确认网页加载的新状态后重试操作                                        |
| 返回 `STATE_CORRUPT` 或存储版本不支持                             | 保留数据库和备份，检查部署版本与绑定；程序不会用空数据覆盖损坏或未知版本的状态                               |
| 无法访问 `workers.dev`                                      | 确认 Worker 已部署、正式地址启用且子域名已配置；也可在 Worker 的 Domains & Routes 配置自己的域名     |

## 功能

- 固定、单次、长期三类任务：固定任务可设完成周期（每日/每周/每半月/每月/每半年/自定义天数），按周期自动判定当前是否完成；长期任务支持父子嵌套（深度上限 10）、优先级、内联编辑和搜索。
- 按住任务行首手柄拖动排序；拖到长期任务中部可嵌套，也可以在新增栏里直接选择父任务。
- 每个任务区标题右侧有 ＋ 按钮，展开新增栏并预选该区任务类型。
- 三种任务都可归档；单次/长期任务完成时自动归档整个子树，撤销完成时自动还原；归档页分区展示，可还原或删除。
- 任务提醒：给任务设置到期时间（精确到分钟），到期前在页面顶部显示提醒横幅，可一键完成或稍后 15 分钟再提醒；网页端同时发送浏览器通知，Android 端用系统闹钟触发通知，通知上可直接完成或延后。
- 按年、月、周查看完成热力图；JSON 导出和导入；修改用户名或密码；登出；清空实例数据。
- 桌面端只有顶栏，手机端只有底栏（主页、归档、设置）；设置是独立页面。PWA 安装及静态资源缓存；登录 API 始终走网络。
- Android APP 为原生界面：登录、主页三区、归档、设置页，长按拖拽排序与嵌套，下拉刷新，任务提醒走系统通知，保存会话，杀进程后重新打开保持登录。

登出会撤销当前会话并清除当前浏览器的登录 cookie。其他设备的独立会话保持有效。

## Android APP

安装 [Revo-0.1.0.apk](RELEASE/0.1.0/Revo-0.1.0.apk)，打开后输入自己部署的 Revo 地址、账户和密码登录；首次部署的实例会显示注册入口。网页端和 APP 使用同一实例的账户和数据。

APP 底部导航为主页、归档、设置。设置页可以修改服务器地址、修改用户名或密码、管理任务提醒通知权限、导出/导入 JSON、清空实例和登出。任务提醒通过系统通知触发，通知上可直接完成任务或延后 15 分钟。本地模拟器调试时，服务器地址可填 `http://10.0.2.2:8797`。验证结果见 [发布说明](RELEASE/0.1.0/README.md)。

### 自行构建 APK

当前构建脚本面向 Windows，使用 JDK 17 与 Android build-tools：

```powershell
scripts/download-toolchain.cmd
node scripts/build-apk.mjs
```

[APK 构建脚本](scripts/build-apk.mjs) 输出到 `dist/Revo-0.1.0.apk`。签名文件保存在被忽略的本机目录 `.secrets/`；不存在时生成本地测试密钥。升级安装需要保留相同签名文件。

## 开发与验证

下面的命令仅供开发者重新构建或运行测试，网页部署用户可以跳过。需要 **Node.js 22.12.0+**、npm，以及浏览器测试所用的 Chrome。

```bash
npm ci
npm run build:worker
```

[构建脚本](scripts/build-worker.mjs) 使用固定版本 esbuild，按明确列表读取前端资源，将文字资源压缩、PNG 编码为 base64，再打包 D1 后端，输出 [单文件发布件](RELEASE/0.1.0/revo-worker.js)。构建会打印文件字节数和 SHA-256；相同输入重复构建应得到相同哈希。Service Worker 的缓存名来自静态资源内容哈希。

本地运行的是同一份发布 JS，使用单独的测试数据库：

```bash
npm run dev:single
```

默认地址为 `http://localhost:8797`，本地 D1 数据保存在 `.wrangler/single-local/`。测试会注册账户、修改和清空任务，仅对专用测试实例运行。

```powershell
# 保持另一个终端里的 dev:single 正在运行
$env:REVO_BASE = 'http://localhost:8797'
$env:REVO_E2E_ALLOW_RESET = '1'
npm run test:e2e

# D1 存储的并发、分块、损坏及回滚验证
npm run test:d1
```

浏览器测试可以通过环境变量选择 Chrome、代理和截图目录，具体参数见 [e2e 测试](test/e2e.mjs)。线上测试同样指向新建的专用实例，使用正式 HTTPS 地址。

原 Durable Objects 入口仍保留在 [worker.ts](src/worker.ts)，其本地开发命令为 `npm run dev`，配置为 [wrangler.jsonc](wrangler.jsonc)。D1 单文件版的本地配置为 [wrangler.single.jsonc](wrangler.single.jsonc)。

## 源码位置

| 位置                                                  | 内容                          |
| --------------------------------------------------- | --------------------------- |
| [single-worker.ts](src/single-worker.ts)            | 单文件入口、API 优先分发、内嵌静态资源响应     |
| [d1.ts](src/d1.ts)                                  | D1 请求适配、持久化、分块及并发保护         |
| [revo-service.ts](src/revo-service.ts)              | 两种存储入口共用的账户与任务业务            |
| [前端](public/)                                       | 网页、样式、PWA 与图标               |
| [Android 源码](app/)                                  | 原生 GUI APP（无 WebView、无第三方库） |
| [e2e 测试](test/e2e.mjs) / [D1 测试](test/d1-store.mjs) | 浏览器及存储回归                    |

单文件构建只读取指定的源码及公开资源；本机凭据、数据库和签名文件不是构建输入。[忽略规则](.gitignore) 排除了本机的 `.secrets/`、`.wrangler/`、工具链和测试截图等目录。部署和发布验证的实际范围以 [发布说明](RELEASE/0.1.0/README.md) 为准。

相关文档：[设计规范](DESIGN.MD)、[设计草图](设计草图/)。
