# 星期

一个把发薪、重要事项和天气放在一起，适合个人长期使用的 `PWA`，用于管理：

- 每月发薪日
- 到期提醒
- 30 天时间线
- 天气速览
- 本地日历导出与数据备份
- iPhone / PWA 工资与自定义事项通知（Web Push）
- 手机号密码登录与跨设备自动同步（仅校验号码格式，不发送验证码）

## 项目结构

项目现在就是单层正式结构，没有多包一层源码目录：

- [assets](assets): 图标与静态资源
- [scripts](scripts): 模块化业务逻辑
- [styles](styles): 设计系统与页面样式
- [index.html](index.html): 应用入口
- [manifest.webmanifest](manifest.webmanifest): PWA 配置
- [sw.js](sw.js): 离线缓存
- [functions](functions): Cloudflare Pages Functions 接口
- [cloudflare/d1-schema.sql](cloudflare/d1-schema.sql): 推送、账号与同步表结构
- [workers/salary-notifier](workers/salary-notifier): 定时发送发薪提醒的独立 Worker

## 提醒通知架构

这个仓库现在支持 `方案 A` 的实现方式：

- 前端 PWA 负责：
  - 申请通知权限
  - 注册 push subscription
  - 同步发薪日、推送时刻和自定义事项规则
- Cloudflare Pages Functions 负责：
  - 提供 VAPID 公钥
  - 保存 / 关闭设备订阅
- Cloudflare D1 负责：
  - 存储每台设备的工资和自定义事项提醒规则
  - 按账号保存工资与事项快照
- 独立 Cloudflare Worker + Cron 负责：
  - 每 5 分钟按北京时间检查到期的工资和自定义事项；在设定时刻所在小时内可自动补发一次
  - 按月循环发送工资 Web Push，并按单次事项发送提醒

## Cloudflare 配置

### 1. Pages 项目

在 `Pages -> Settings -> Functions` 或对应项目配置里添加：

- D1 绑定名：`DB`
- 环境变量：`VAPID_PUBLIC_KEY`

### 2. D1 建表

把 [`cloudflare/d1-schema.sql`](cloudflare/d1-schema.sql) 导入同一个 D1 数据库。

新建数据库时只导入该文件。已有数据库先执行 [`cloudflare/migrations/0002-accounts.sql`](cloudflare/migrations/0002-accounts.sql) 一次；如果曾出现 `duplicate column name: user_id`，说明推送列已创建，此时只执行 [`cloudflare/migrations/0003-create-account-tables.sql`](cloudflare/migrations/0003-create-account-tables.sql)。

### 本地测试账号功能

不要用 `python -m http.server`、Live Server 或直接双击 `index.html` 测试登录：它们只会提供静态文件，`/api/auth/*` 必然返回 404/501。

在项目根目录执行一次本地建表，再启动 Cloudflare Pages 本地服务：

```bash
npx wrangler d1 execute DB --local --file=cloudflare/d1-schema.sql
npx wrangler pages dev . --d1=DB
```

终端显示的本地网址（通常是 `http://localhost:8788`）才支持注册、登录和同步测试。要测试真实线上 D1，请直接打开 Cloudflare Pages 已部署的网址；不要在静态预览地址测试账号功能。

### 3. 定时 Worker

进入 [`workers/salary-notifier`](workers/salary-notifier)：

```bash
cd workers/salary-notifier
npm install
cp wrangler.example.toml wrangler.toml
```

然后在 `wrangler.toml` 里填：

- `database_name`
- `database_id`
- `APP_URL`
- `VAPID_SUBJECT`

再配置 secrets：

```bash
wrangler secret put VAPID_PUBLIC_KEY
wrangler secret put VAPID_PRIVATE_KEY
```

最后部署：

```bash
npm run deploy
```

## VAPID 密钥

需要一对 Web Push VAPID 密钥：

- `VAPID_PUBLIC_KEY`
- `VAPID_PRIVATE_KEY`

可以在 [`workers/salary-notifier`](workers/salary-notifier) 目录里执行：

```bash
npx web-push generate-vapid-keys
```

这对密钥必须同时给：

- Pages Functions
- salary notifier Worker

## iPhone 使用前提

想在 iPhone 上真正收到工资或事项提醒，用户必须：

- 用 Safari 打开站点
- 选择“添加到主屏幕”
- 从主屏幕图标再次打开
- 在应用内点击“开启通知并同步”
- 允许通知权限

另外注意：

- 首次使用时输入 11 位手机号；系统会自动进入登录或创建账号流程
- 手机号仅用于识别账号，不发送验证码；密码找回需管理员核验身份并发放一次性恢复码（部署并配置后开放）
- 新设备用同一手机号和密码登录后，会在启动、回到前台和修改数据后自动同步
- “保存发薪设置”不会自动开启系统通知；首次请点击“开启通知并同步”授权
- 创建事项时可选择是否推送、提前几天，以及推送整点；开启一次通知权限后会自动同步
- 可以先点一次“发送测试通知”，确认当前 iPhone 的 PWA 通知权限本身正常
- 定时 Worker 会在设置时刻附近发送；若单次 Cron 延迟，会在该小时内自动补发一次。请尽量在提醒时刻前保存并同步事项

## 外观与主题

在「我的 → 外观与主题」选择「清透蓝」，使用浅灰白背景、蓝色强调色与轻卡片。默认仍为「默认绿」，已有主题与照片主题继续可选。

主题共用页面结构、控件和业务逻辑；`scripts/config.js`登记主题，`styles/themes.css`提供视觉参数，共享组件消费参数，不复制页面或维护另一套交互。切换主题沿用现有保存及同步逻辑，不修改发薪、事项或通知规则。清透蓝固定浅色，不跟随系统深色模式变成绿色。

底部导航在共享应用容器内独占一行，正文独立滚动，不覆盖设置入口。设置弹窗共用固定标题与内部滚动布局；通知关闭文案明确为本机，账号危险操作分区展示。导航选中底板滑动、弹窗进入与按压反馈共用主题颜色，并遵循系统“减少动态效果”。

浏览器回归：设置`WEEKDAY_PLAYWRIGHT_PATH`与可选`WEEKDAY_BROWSER_EXECUTABLE`后运行`node tests/theme-browser.mjs`；设置`WEEKDAY_BROWSER_ENGINE=webkit`可检查WebKit。覆盖主题保存与切回、四个Tab、七个设置弹窗、320—1024宽度、横屏、放大文字、系统深色偏好与减少动态效果。测试使用本地模拟接口，拦截外部请求，不登录真实账号或发送通知；截图输出到`output/playwright/`。

## PWA 更新

应用会在联网打开和重新回到前台时检查新版 Service Worker。新版本接管后页面会自动刷新一次，不需要删除主屏幕图标；本机数据和通知订阅不会因为代码更新或“刷新应用资源”而被清空。

## 更新方式

如果你的 Cloudflare Pages 已连接 Git 仓库，后续更新就是：

```bash
git status
git add .
git commit -m "refine payroll desk"
git push origin main
```

推送后，Cloudflare 会自动重新部署。

## 发薪日期维护

发薪日期按中国大陆实际工作日向前回退，日历覆盖范围、年度更新和本地测试见[发薪日历维护记录](docs/payday-calendar.md)。前端与Worker必须同步发布，缺少年份时不推算日期。

## 循环事项（REM-007）

支持每天、每周多选、每月、每年、工作日，以及自定义每N天/周/月。自定义可选固定周期或完成后间隔；循环时间统一使用北京时间。每天一次保留分钟；固定周期可选择“时段内每小时”，如08:00—21:00含两端共14次，仍保留一条当前事项。

- 时段内每小时只支持同日2—24个连续整点，提前天数固定为0。工作日按所选日历核验；中国实际工作日包括调休工作日，缺少年份时暂停排期。列表始终投影下一时点；当天时段结束后显示下一符合规则日期的首个时点。
- 多时点的“完成当天”只记录一天历史、不取消后续提醒；“跳过当天”取消所选日剩余提醒。仅当天编辑标题、分类、备注或通知开关；日期和提醒时段通过整个系列修改。停用、恢复仍统一作用于整条系列。
- 固定周期按时间自动继续，不依赖完成；过提醒时刻显示下一次提醒或无通知计划。完成只记录历史；跳过只取消所选期次。缺少对应日期时跳过，不堆积历史欠账。
- 完成后间隔从实际完成日起计算；跳过从操作当天计算，不记作实际完成。
- 停用循环移至第四筛选“已停用”，旧暂停/结束记录也在此处。停用项可编辑，保存仍停用；完成历史不可重新启用。删除循环保留独立历史记录。
- 重新启用先显示下一安排：固定周期沿原节奏接未来；完成后间隔选择首次事项日期，并验证实际提醒（含提前天数）晚于现在。结束日期已过、无未来计划或工作日日历缺年时先编辑/更新，不假装启用成功。停用期间不补发，同一计划日已发送的提醒不重复发送。
- “仅本次”保留后续规则及模板；“整个系列”只影响当前未完成项和未来。停用项只编辑整个系列，不能在停用中取消重复后意外恢复为普通待办。
- 账号同步后由Worker独立读取计划，不依赖应用保持打开。沿用5分钟调度、计划时刻后60分钟补发窗口；每账号/系列/计划日/设备占位去重。多时点额外按原计划时点去重；只在当天设定时段内补发，最后时点所在分钟结束后停止补发（21:00:59内可补发，21:01起不补发），每台设备发送前再次核对。多时点消息的队列TTL同时缩短到最后时点所在分钟的剩余秒数，剩余不足1秒使用TTL=0；设备最终展示时间仍无法保证。通知实际送达仍需设备验收，5分钟Cron或网络延迟可能导致末时点漏过截止。

日内多次使用repeat v3/times及cap3保护；旧客户端不能覆盖、删除或降级含v3数据的账号快照，需要更新后再编辑。旧v1/v2单时点行为和投递键保持。v3多时点复用投递表的TEXT键，以计划日期加时点区分，不需要D1迁移；此次必须协调Worker与Pages/Functions一起发布。先发布兼容Worker，再发布前端及同步保护；出现v3数据后不可直接回滚至不理解v3的旧版本。当前仅本地候选，未获得本次发布授权，不可直接从本分支推送到自动部署远端。

本地验证：`node --test tests/*.test.mjs`。`tests/repeat-browser.mjs`和`tests/occurrence-browser.mjs`使用虚构账号、模拟接口并拦截外部请求；通过`WEEKDAY_PLAYWRIGHT_PATH`和`WEEKDAY_BROWSER_EXECUTABLE`指定现有运行时，不发送真实通知。

## 密码找回（本地候选，未发布）

先执行 `cloudflare/migrations/0011-password-recovery.sql`；新库完整schema已包含。服务端必须配置 `RECOVERY_ADMIN_USER_ID`（用户指定管理员的现存users.id，不是手机号）及 `RECOVERY_KEY`（32字节随机密钥，64位十六进制，以Cloudflare secret保存）。未配置时关闭找回和管理权限；禁止把密钥放入前端或提交Git。发布前核对指定手机号唯一对应的现存用户ID，不创建管理员账号、不以手机号字符串直接授予权限。

申请时生成128位随机恢复码，AES-GCM加密保存，校验用SHA256；仅管理员已登录且通过服务端白名单才能发放/读取，发放时开始15分钟计时。重复申请合并，重复查看不续期，待处理申请7天后失效。管理员通过已有联系渠道核验身份再勾选发放；应用不代替人工身份核验。错误及成功响应不暴露账号是否存在。按IP/手机号分别限制每15分钟30/10次请求。重设通过D1事务一次性消费、更新密码并撤销全部旧会话，业务数据保留。

本地测试：`node --test tests/*.test.mjs`（Node 24，recovery测试使用内存SQLite）；`tests/recovery-browser.mjs`为虚构账号模拟接口交互测试。部署需要单独授权；生产D1迁移、管理员ID绑定、Secret配置、Pages部署及真机验收均尚未执行。密钥轮换使未消费恢复码不可解密，需要清理待处理申请后重新申请；不得打印恢复码或密钥到日志。

## 图片处理

入口在「我的 → 图片处理」。手机下方和桌面右侧提供同一套编辑操作。涂抹或框选后可以擦除多选部分、撤销、重做、缩放和平移。按住对比查看本步修改前的照片。「继续修图」将当前结果用作下一步底图，关闭编辑器会清空会话。

- 去水印支持本地手工框选和涂抹。配置百炼后可先用云端识别候选框，检查或修正后再消除。大面积水印盖住配文时无法保证找回被遮挡的原文。
- 消路人支持本机点选分割、追加和擦除。橙色选区包含边缘余量。补背景可能重复纹理或产生接缝，可调整选区或选择云端精修。
- 证件照在本机抠图，切换红、白、蓝或自定义底色时复用同一张透明度蒙版。可以修正轮廓、保留原尺寸或裁成一寸（295 × 413）、二寸（413 × 579）。小瑕疵只在手动涂抹后修补。连续换底和修瑕时先应用一个效果，再点「继续修图」。
- 自由修图默认局部，可切换到全图。本地调光提供亮度和对比度。文字修图需要配置云端服务，直传用户原始要求。
- 原片上限 40 MB、16,777,216 像素、长边 8192。按浏览器解码方向工作，导出 PNG，保留当前工作图尺寸（证件照指定裁剪除外）。不保留 EXIF、HDR 或原始色彩配置。局部修改只合成蒙版覆盖区域，透明度为零的区域保留工作图像素。全图云端修改可能改变整张图的细节。
- 本地修补和识别在后台 Worker 运行。打开证件照先显示原底，可以直接裁剪、修瑕。选择新底色或点选目标时才并行加载识别组件。需要浏览器支持 WebAssembly SIMD、OffscreenCanvas 和 Worker 中的 WebGL。组件解压后约 12–18 MB，实际流量取决于压缩和缓存。替换 assets/vision 中的文件时需更新 sw.js 的 VISION_CACHE，普通应用升级复用缓存。
- 换底识别时可以改尺寸、切换底色、取消或手动涂抹。15 秒超时后点底色重试，点「原底」可直接继续裁剪。目标识别超时会切到涂抹，可重新点选。
- 只有确认云端操作后才提交图片。自动定位发送缩略图，局部处理发送选区附近的裁剪图和独立蒙版，较大范围可能包含整图。全图编辑发送整图的处理副本。本站不把图片或指令写入数据库或浏览器存储，第三方服务的处理和计费以服务商条款为准。

### 云端设置

本地功能不需要模型密钥。可在 Cloudflare Pages 的服务端 Secret 中配置以下任一供应商，不要把密钥放入前端。没有配置时本地操作仍可用。

| IMAGE_EDIT_PROVIDER | Secret | 可选变量 |
| --- | --- | --- |
| dashscope | DASHSCOPE_API_KEY | DASHSCOPE_MODEL（默认 qwen-image-2.0-pro）、DASHSCOPE_VL_MODEL（仅自动定位，默认 qwen3-vl-plus）、DASHSCOPE_BASE_URL |
| gemini | GEMINI_API_KEY | GEMINI_MODEL（默认 gemini-2.5-flash-image）、GEMINI_BASE_URL |
| openai | OPENAI_API_KEY | OPENAI_IMAGE_MODEL（默认 gpt-image-2） |

未指定供应商时按上表顺序匹配已配置的密钥。显式指定时不会回退到其他供应商。IMAGE_EDIT_ALLOWED_PHONES 可用逗号分隔手机号以限制云端访问，默认所有已登录账号可调用。仍兼容 WATERMARK_PROVIDER 和 WATERMARK_ALLOWED_PHONES。美图未接入。

GET /api/image/edit 查询账号可用能力，POST 同路径采用 multipart。操作为 detect、watermark、erase、custom，局部操作必须传 mask 和 provider，只有 custom 可显式传 scope=all。OpenAI 使用透明选区，另两种服务通过独立黑白参考图引导。应用自行检查结果宽高比，消除工具另检查非选区的亮度偏差。前后端需同步更新，旧版无选区的消除请求会被拒绝，PWA 刷新后重试。

### 扩展与验收

工具目录位于 scripts/utils/image-studio.js 的 STUDIO_TOOLS。复用 repair、portrait 或 custom 面板的工具可登记默认选区模式、图标和点选能力。交互与工具栏分别在 scripts/views/image-studio.js 和 studio-shell.js。新云端操作需同时更新 functions/api/image/edit.js 的校验与供应商处理。随版本发布本地模块，无需远程加载扩展脚本。新增本地资源时更新 sw.js。

使用 Node 24 运行 node --test tests/*.test.mjs。浏览器验收使用 node tests/image-studio-browser.mjs，通过 WEEKDAY_PLAYWRIGHT_PATH 和 WEEKDAY_BROWSER_EXECUTABLE 指定 Playwright 与浏览器路径，设置 WEEKDAY_WEBKIT=1 可切换 WebKit。脚本运行真实本地处理和合成，模拟账号与云端响应，截图写到 output/playwright/studio 或 studio-webkit。

## 主分支开发和发布

直接在最新的 `main` 开发。开始前先检查工作区和并行变更，运行 `git fetch origin main`，仅在可以快进时运行 `git merge --ff-only origin/main`。核对 Pages、通知 Worker 各自的生产提交，确认都在开发基线上。若有分叉或生产领先，先保留双方改动并合并测试。

提交候选后，在仓库根目录使用 Node 24 运行 `node tools/check-main-release.mjs`。浏览器环境变量见图片处理验收说明。该命令检查分支、工作区、远端提交是否已包含，运行全量 Node 测试及收入、图片、打卡和更新回归，再检查一次远端。检查失败或测试期间远端变化时，先合并再重测。经授权使用 `git push origin main:main`，禁止强推。Pages 从主分支发布，核验生产提交与主分支一致，并在同一账号界面检查图片处理、实时收入和请假。仅在通知代码有变化且已授权时另行部署 Worker，记录生产对应的源码提交和回滚点。发布不得用未合入主分支的本地包替代同步。
