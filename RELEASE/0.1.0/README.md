# Revo 0.1.0 发布件

推荐使用 [revo-worker.js](revo-worker.js) 在 Cloudflare 网页编辑器部署。它是包含后端、网页、样式、PWA 和全部图标的单文件 ES Module，数据库使用 D1。

| 发布文件 | 说明 |
| --- | --- |
| [revo-worker.js](revo-worker.js) | 单文件 Worker，绑定名为 `REVO_DB`，绑定类型为 D1 database |
| [Revo-0.1.0.apk](Revo-0.1.0.apk) | Android 7.0+ 原生界面测试包，debug 签名 |

## 网页部署

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，进入 **Workers & Pages → Create application → Start with Hello World**，创建并部署一个新 Worker。
2. 在 **D1 SQL database** 中创建一个该实例专用的数据库。
3. 回到 Worker 的 **Bindings → Add binding → D1 database**，变量名填写 **`REVO_DB`**，选择新数据库并保存。
4. 打开 **Edit code**，把默认 `worker.js` 的完整内容替换为 [revo-worker.js](revo-worker.js) 的全部内容，点击 **Deploy**。
5. 打开 Worker 的正式 HTTPS 地址并注册账户。首次访问 API 会自动建表和初始化数据，无需手动执行 SQL。

若尚未绑定 D1，首页会显示部署提示，API 返回 503。首次使用 Workers 的账户如被要求配置 `workers.dev` 子域名，按控制台向导完成设置。

## 数据与 APP

单实例只注册一个账户。升级时保持原数据库绑定；先在设置中导出 JSON 备份，再替换 JS 并部署，导入会覆盖任务和完成记录。

手机安装 [APK](Revo-0.1.0.apk)，填入实例地址、账户和密码登录即可，与网页端共用同一份数据。APP 为主页、归档、设置三个底部导航页；设置页可修改服务器地址、账户信息，导出/导入 JSON，清空实例和登出。

## 构建与验证

在仓库根目录执行 `npm ci` 和 `npm run build:worker` 可重新生成单文件，要求 Node.js 22.12.0+。构建输出字节数和 SHA-256，相同输入应得到相同文件。单文件构建不会读取本机凭据或数据库。

### 本轮构建结果

- 网页单文件：[revo-worker.js](revo-worker.js)，**130020 字节**，**SHA-256 `521e0ac7bbb1f16514d3228cf1d082cffa07f836eb2b9cedcffba62f7c19ac01`**；重复构建哈希一致。
- 内嵌静态资源 12 个，静态版本号 `c5a245c6973663fcfc2d`。
- Android 测试包：[Revo-0.1.0.apk](Revo-0.1.0.apk)，**62314 字节**，SHA-256 `96509e1b1900a747b26279db23faa2ce120c799b599c493ccb9cad6efe6c748e`（debug 签名，CN=Revo）。

### 验证结果

本地（`http://localhost:8797`，同一构建产物 + 独立 D1）：

- D1 存储测试 9/9 通过：并发注册 CAS、登录限流持久化、2 MiB 内中文/emoji 分块导入导出、写入失败回滚、损坏检测不清空数据。
- 单文件产物检查 3/3 通过：未绑定时返回部署提示与 JSON 503；12 个内嵌资源（PNG 字节一致、HEAD、ETag）；API 与缺失资源不会回落到 SPA HTML。
- 完整 Chrome 无头回归 **28/28 通过**：注册、三类任务（含固定任务周期）、区标题新增、拖拽排序与嵌套、归档与还原、热力图、任务提醒（到期横幅、稍后 15 分钟、提醒编辑器、⏰ 标记、非法时间 400）、导出下载 JSON、导入、账户管理、移动端布局（顶栏/底栏切换）、PWA 离线 shell、登出吊销 cookie、重登、清空数据。
- 杀掉 Worker 进程重启后，会话与任务从 D1 完整恢复。

线上（专用验证实例 `https://<your-worker>.<your-subdomain>.workers.dev`，专用 Worker + 专用 D1，部署的是与本地上传相同的构建文件 `521e0ac7…19ac01`，线上响应头 `X-Revo-Build: c5a245c6973663fcfc2d` 与本地构建一致）：

- 同一套 Chrome 无头回归 **28/28 全部通过**，无页面错误、无资源加载失败；导出下载的 JSON 已实际校验，离线 shell 不泄露私有数据，登出后旧 cookie 重放返回 401。
- 测试结束已清空测试账户，实例回到未注册初始状态，可直接注册使用。

Android 实机（MuMu 模拟器，Android 12，APK `96509e1b…c748e`）：

- 通用烟测 **15/15 通过**：注册登录、创建三类任务、长按拖拽排序（服务端校验顺序）、拖拽嵌套（服务端校验 parentId）、归档/还原、杀进程重开保持登录、设置页、登出。
- 提醒烟测 **11/11 通过**：到期横幅与 ⏰ 标记、稍后 15 分钟（API 校验 remindAt）、AlarmManager 精确闹钟已注册、系统通知到达（通知栏可见）、通知上“完成”动作直接完成任务并自动归档、创建对话框含提醒选择器、通知权限入口。

完整的网页部署、升级、常见问题和开发步骤见 [主 README](../../README.MD)。
