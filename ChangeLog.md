# 变更记录（ChangeLog）

本项目是 DeepSeek Harness（DSH）的文件附件插件，基于上游
[`@wszhoho/dsh-file-attachment`](https://github.com/wszhoho/dsh-file-attachment)
0.6.2 做本地修复与功能扩展。本文件从首个提交起，按版本 / 时间顺序记录全部变更。

- 版本号取自各次提交说明中的版本标注；早期未标注版本的条目归入其前后版本区间。
- 日期为提交时间（UTC+8 换算后的本地日期）。
- 「⚠️ 破坏性变更」指会改变既有交互或内部契约的改动；「🐛 修复」「✨ 新增」「♻️ 重构」「📝 文档」分别归类。

---

## 0.29.5 — 2026-12-11

当前发布版本。18 套测试全绿。

### 🐛 修复

- **0.29.0 顶层求值崩溃事故**：`schemastery`（非 zod）不存在 `z.number().int()`，
  schema 在模块顶层求值即抛错，导致宿主 import 失败、所有路由 404、插件整体消失。
  改为 `.min(0)`。新增两道防线测试：`test-host-schema`（真实 schemastery 求值 + 禁用方法链扫描）、
  `test-host-import`（真实 import 整个 `index.js`，验证顶层不抛错）。
- **日志刷屏（P3-12）**：`prune.enter` 占日志约 80%。根因是用 1500ms 时间窗去重对付 200ms 周期轮询，
  窗口一过就重复记录。改为状态签名去重，相同状态不再重复记录。
- **卡片 / chip 生命周期**：
  - 引用卡与上传卡并存时，合并方向按身份保留信息更全的上传卡，修「一张图两张卡」与「破损缩略图」。
  - 叉掉卡片时 chip 不同步：卡片路径正斜杠、chip 反斜杠，精确比较永不匹配；改用 `canonicalPath` 比对。
  - 切换会话卡片消失：判据从「sessionId 相等」改为「草稿是否仍引用该路径」。
  - 移除 `sending` 死参数（P2-8）。
- **路径与交互**：
  - 发送前把相对 `@路径` 接力补成绝对（走 defaultSink），官方 `@` 补全保持原样。
  - `scanRefTokens` 边界修正：中文紧邻 `@` 时匹配失败。
  - 文本卡片点击改为侧边栏打开，与其他文件卡一致。
  - 「填入到输入框」与已发送 chip 悬停出现蓝色虚线下划线。
  - 修「填入到输入框」点击区被 column flex 拉满整行。
- **订阅改造**：确认 `shell.state` 是带 `subscribe` 的 store，改为订阅优先、轮询兜底、订阅成功即停轮询（防双跑）。

### ♻️ 重构 / 加固

- 路由前缀两端统一为 `ROUTE_PREFIX + route()`。
- `stamp()` 从 UTC 改为本地时区（东八区跨零点会落到前一天目录）。
- 图片扩展名按浏览器可解码能力扩充。
- `pasteTextThreshold` 可配置（0 表示永不转卡片）。
- `variantLabel` 未知变体回退可读名。

### ✅ 测试

新增 8 套：absolute-relay / subscription-switch / client-loadable / installed-artifact /
host-schema / host-import / chip-remove-sync / session-switch-visible / action-hitbox /
sidebar-queue；共 18 套全绿，关键修复均做对照实验。

### 📝 文档

- 新增 `HANDOFF3.md`（0.29.5 接手文档），随后重写为面向无记忆全新 agent 的自包含版本：
  用户画像、0.29.0 事故复盘、开工检查清单、改代码前自问清单与收尾教训。

### 📐 设计（未实现）

- 索引底座设计定稿：`indexd` 引擎接入、渐进索引根、文件夹卡、去重规则等（见 HANDOFF3 §10）。

---

## 0.28.1 — 2026-12-07

### ♻️ 重构：附件身份改为规范路径，修双卡 / 误删 / 发送键 / 缩略图

一轮结构性改造，把「附件身份」从字符串比较改成规范键索引，一次性消灭由此派生的四个 bug。

- **路径规范化 + 附件表双索引（0.27.0）**：`canonicalPath()` 归一反斜杠/正斜杠、`./` 前缀、
  盘符大小写、尾斜杠（不做 realpath）；`attachedByKey` 提供 O(1) 去重。
  由此修掉「一张图两张卡」：`attachFile` 补齐去重守卫，合并方向以上传卡为准。
- **id 别名重定向（0.28.0）**：合并会丢弃上传卡 id，fill 完成时用旧 id 回填缩略图会落空导致破损缩略图；
  合并时记 `aliasIds`，`setEntryStatus`/`detachFile` 都过 `resolveId()`。
- **size 回填两条频道（0.27.1）**：旧实现只走聊天区频道，输入框附件条收不到；现在两个频道都调，
  加 `force` 参数绕过去重 TTL。并发探测攒进 `pendingProbe`，加 15s 卡死自愈。
- **发送键真接管（0.26–0.28，返工三次）**：官方子节点挪进隐藏容器、换上弧线 spinner，交还时原样放回；
  弧线用 SVG `stroke-dasharray`。三条硬规则：仅上传中接管；不接管「停止生成」；
  残留标记扫描排在身份判定之前。
- **目录识别（0.28.1）**：Ctrl+C 复制文件夹粘贴时被当普通文件上传产生 0 字节占位；
  `expandDroppedItems` 改按 name 配对，`runBatch` 开头主动问宿主哪些路径是目录（`/stat` 新增 dirs 字段）。
- **客户端审计通道（0.25.0）**：新增 `/audit` 路由 + `ca()` 攒批上报（800ms flush、同键 1.5s 去重、上限 200 条，
  每条带自增 seq），9 个关键埋点覆盖建卡/合并/清扫/删除/发送键。

### ✅ 测试

新增 4 套（共 8 套 164 项）：audit-pipeline、card-dedupe、open-in-sidebar、reference-boundary；
全部做对照实验，并修正三处「假绿」测试。新增 `HANDOFF2.md`。

---

## 0.22.1 — 2026-12-05

### 🐛 修复

- **chip 打开文件用错 API**：0.22.0 误用 `ctx.remote.path.open`，而 remote 服务没有 path 命名空间。
  读 dsh 源码确认应为 `ctx.remote.session.openWorkspacePath({ path, action? })` 与
  `canOpenWorkspacePath()`；`inject` 同时补声明 `remote` 与 `remote.session`。
  失败时降级为 `{ path, action: 'reveal' }`。

### 📝 文档

- HANDOFF 整体重写：模块地图、宿主路由清单、三阶段并行上传机制、10 条踩坑记录、
  审计日志用法、待推进项与已废弃设计清单。

## 0.22.0 — 2026-12-05

### ✨ 新增

- **已发出的 chip 可点击打开文件**：单击用系统默认程序打开，Ctrl/⌘+单击在文件管理器中定位；
  文件夹单击直接打开；已失效提示「文件已不存在」；支持键盘 `role=button` + Enter/Space 触发。
  走 dsh 官方远程能力，不自己拼 URL。
- Markdown 能力调研：结论为本机无可调用的 Markdown 解析程序；建议走 docx/xlsx 自解析（zip + XML，零新依赖）。

## 0.21.0 — 2026-12-05

### ✨ 新增

- 重新启用发送控件接管（上传中转圈 + 淡蓝底）。按钮识别覆盖全部 5 种 primaryLabel：
  排除「停止 / stop」，匹配「发送 / send / queue / steer / 排队 / 插话」。
- 三个前提：不改 aria-label（只用 `data-dfa-uploading` 标记）；120s 超时强制还原；
  `countUploading()===0` 时无条件还原。键盘回车拦截与 DOM 接管两层互为兜底。

## 0.20.1 — 2026-12-05

### 🐛 修复

- **占位机制导致去重失效**：同文件上传两次全变成 `-1` 副本。根因是 reserve 阶段拿不到内容只能走同名加后缀。
  客户端在 reserve 前先算内容 sha256 随请求上报；宿主拿到指纹先查索引，命中且文件仍在则直接复用路径；
  未命中才建占位并预先登记索引。算不出指纹时退化为旧行为。

## 0.20.0 — 2026-12-05

### 🐛 修复

- **失效标记永久缓存**：文件重新上传后仍显示「已失效」。`probedRefs` 改为带时间戳的 `probedAt`，
  两级 TTL：存在路径 60s 内不重问，失效路径 5s 后重验。

### ✨ 新增

- **全选删除也能清理孤儿**：判据改为「该引用有没有在聊天区出现过」（`markSentPath` 登记）。
  草稿清空后进入 3s 确认窗：在 sentPaths 里则是发送、保留文件；否则是手动删除、回收副本。

## 0.19.0 — 2026-12-05

### 🐛 修复（保守策略）

- 读 dsh composer 源码确认：普通发送没有 `submitting` 阶段，快照上发送与手动全选删除无法区分。
  放弃区分，改为保守策略：草稿里还有 chip 时正常同步（主动放弃可回收）；草稿彻底清空时只摘卡片、绝不删文件。
  代价是全选删除会留孤儿副本，由后续按 mtime 清理兜底。删除已被证伪的 `computeSending` 死代码及其测试。

## 0.18.1 — 2026-12-05

### 🐛 修复

- **发送判定记忆被过早清除（12 个文件事故）**：tick 里「有 chip 就把发送记忆清掉」，导致草稿清空时
  `sending` 恒为 false，发送被误判为手动删光，刚上传的文件全被当孤儿回收。
  抽出纯函数 `computeSending`：见过 submitting/adjudicating 就记 `submittedAt`，不再因「有 chip」清除；
  15s 窗口内 occ 变空判为发送。空草稿分支改为保守默认：sending 为 true 或未知都不回收，上传中也不回收。

## 0.18.0 — 2026-12-05

### ✨ 新增

- **可开关的审计日志**：配置 `auditLog: true` 或环境变量 `DSH_FILE_ATTACHMENT_AUDIT=1`（优先级更高），
  即时生效。日志写 `~/.dsh/file-attachment-audit.log`，每行一条 JSON，覆盖 reserve/save/fill/
  release 全生命周期；新增 `GET /audit?limit=N` 直接读取最近记录。`requestRelease` 带上 reason 与调用栈。

## 0.17.2 — 2026-12-05

### 🐛 修复（数据丢失事故）

- **并行 reserve 抢同一路径导致文件被误删**：宿主「检查存在 → 写入」非原子，多个请求拿到同一 path，
  重复分支误删正在使用的文件。宿主用进程内 Promise 链串行化选路径 + 创建；客户端重复分支绝不 `requestRelease`。
- **停用发送控件接管**：改为非侵入式防护，上传中按回车由 `onKeyDownCap` 拦截提示，不碰 dsh 自身 DOM 与样式。

## 0.17.1 — 2026-12-05

### 🐛 修复

- **发送键永久转圈**：根因是改了 `aria-label` 导致下一轮扫描认不出按钮。上传态只用 `data-dfa-uploading`，
  还原时用快照回填 aria-label，加 120s 超时强制还原。
- **上传中回车仍能发送**：新增 capture 阶段 `onKeyDownCap`，只拦无修饰键的 Enter，输入法组合态放行。
- **附件池堆满 `.dfa-cancelled`**：磁盘墓碑改为内存 Set + 1 小时自动清理，不在用户文件系统留痕。

## 0.17.0 — 2026-12-05

### ✨ 新增

- **上传并行化（三阶段）**：阶段 A 批量并行 reserve；阶段 B 串行插 chip；阶段 C 并行 fill（并发上限 4）。
  卡片出现时间从 O(N) 降到 O(1) 个 reserve 往返。
- 删 chip 后卡片在 160ms 时间窗内消失；spinner 改为 SVG 弧线；上传时发送键转圈 + 淡蓝底。
- **上传与删除解耦**：release 先立墓碑，fill 进入与写完各查一次，期间被取消就自行删掉刚写内容。

### 🐛 修复

- **粘贴截图丢失**：重写 `handleFilesEvent` 弄丢 MIME 回退；恢复 `DataTransferItem.type` 回退并补扩展名兜底。

## 0.16.0 — 2026-12-05

### ✨ 新增

- **占位式上传 + 失败重试**：`POST /reserve` 毫秒级建空文件并标记 `.dfa-pending`，立刻返回最终路径；
  客户端马上插 chip 建卡（uploading 态转圈）；后台 `/fill` 写真实内容，成功后转 ready。
  上传耗时与草稿绑定解耦。失败态红色描边 + 点击重试，原始 File 留在闭包内，无需重新拖文件。
- 宿主调用统一收敛到 `postJson`（解 `{ ok, value }` 信封）；新增 `/pending` 占位状态自愈查询。

## 0.15.0 — 2026-12-05

### 🐛 修复

- **手动删光 chip 后孤儿文件不回收**：`pruneAttached` 增加 `sending` 参数；
  采集从 400ms 轮询升级为 `shell.state.subscribe()` 事件驱动（轮询保底）。

### ✨ 新增

- **引用失效提示**：宿主新增 `/stat` 批量探测（上限 500 条，只回 present/missing）；
  失效 chip 标灰 + 删除线 +「已失效」，文件放回自动撤销标记。
- **拖放遮罩**：新增 `FaDropMask`（`shell.overlay`, order 150），pointer-events 不挡投放，
  dragenter 计数抵消子元素冒泡。

## 0.14.0 — 2026-12-05

### ✨ 新增

- **填入正文前后空行分段**：替换引用时前后各留一个空行，避免逻辑断裂。
- **文件夹拖入递归平铺**：`expandDroppedItems` 递归展开目录句柄，单目录上限 500；
  平铺文件名带相对路径前缀，落盘用 basename。
- 移除临时审计日志（调查使命完成）。

## 0.13.0 — 2026-12-05

### ✨ 新增（统一模型）

- **粘贴文本卡片与文件卡片统一**：粘贴长文本落盘后插 `@path` chip、建卡，与拖入文件走同一条链路。
- **填入语义**：点卡片把 `@chip` 就地换成正文，同时卡片消失、文件删除；新增 `replaceDraftRefWithText`
  按 detect span 替换，不用 `setDraft`（避免拍平其它 chip）。落盘失败降级为代码块追加到输入框末尾。
- 修复 card-x 误报：移除按钮只接受 `ev.isTrusted !== false` 的真实点击，整卡 onClick 与 × 之间 stopPropagation。

## 0.12.3 — 2026-12-05

### 🐛 修复

- **撤销软删除**：恢复真删除（unlink），回收目的是释放空间。修正文本卡片豁免逻辑：
  文件/图片卡随已发消息保留文件；文本卡片未插引用、未发出，删除释放空间。
- 加审计日志（查真凶用）：宿主每次 save/release 追加 JSON，含路径/类型/reason/调用栈。

## 0.12.2 — 2026-12-05

### 🐛 修复

- **release 改为软删除（后于 0.12.3 撤销）**：当时为避免再次丢文件，`handleRelease` 不再 unlink，
  改为 rename 到 `.dsh-file-attachment/.trash/<日期>/`，同名加序号不覆盖。

## 0.12.1 — 2026-12-05

### 🐛 修复（严重数据丢失）

- **发送后误删附件文件**：`clearAttachedFor` 只 detach，绝不 `requestRelease`；
  `pruneAttached` 加 `occ.length > 0` 硬前提；新增 seen/misses 护栏（连续 3 轮见不到才移除）。
  回收收敛到「发送前叉卡片、发送前手工删 chip」两条主动否认路径。
- 去掉成功路径的 toast 噪音，只保留失败 / 重复 / 纯目录 / 落盘失败提示。

## 0.12.0 — 2026-12-05

### 🐛 修复

- **文本卡片落盘回收、填入后消失、附件去重**：
  - 填入后注入文本并摘除条目，不再只 `setDraft`。
  - 文本卡片落盘到 `.dsh-file-attachment/<日期>/<名字>.txt`，生命周期收敛到 `releaseEntry` 一个口子。
  - 宿主按「工作区根 + sha256 + 文件名」去重复用副本；回收带引用计数；客户端按路径统一判重。

## 0.11.2 — 2026-12-05

### ✨ 新增

- **粘贴文本智能命名**：取首个非空行 / 第一句，清洗非法字符，上限 20 字符，
  提不出标题回退 `粘贴文本-YYYY-MM-DD-HHmm`；配套 9 项命名回归测试。
- 清理工具链：`tools/` 从 28 个脚本精简到 8 个；移除一次性重构脚本与临时预览。
- 新增 `HANDOFF.md` 项目接手文档。

## 0.11.x — 2026-12-05

### 🐛 修复

- **文本卡片被轮询误删**：`pruneAttached`/`clearAttachedFor` 跳过文本卡与空 path 条目；
  附件条 sid 为空时全部显示，条目 sessionId 为空时视为当前会话。

## 0.10.x — 2026-12-05

### ✨ 新增

- **桌面端零拷贝**：平台探测读 `__DSH_HOST_PATHS__.pathFor`（Electron 39 已移除 File.path）；
  `attachMode` 可配 zero-copy / copy，浏览器端强制 copy。文档分支有真实路径且 zero-copy 时跳过 base64 上传，
  直接插入 `@原路径`。
- **附件回收接口**：`POST /release`，只删附件目录内普通文件；路径前缀带分隔符校验，阻断 sibling-prefix
  绕过与 `../` 逃逸。
- **剪贴板长文本转文本卡片**：超阈值转卡片不落盘，点击「填入到输入框」注入全文。

## 0.10.2 — 2026-12-05

### ✨ 新增

- **补全图标覆盖**：vscode 420 → 573 扩展名（按真实图标 stem 反推）；seti 97 → 197（显式扩展名映射）。
- **移除自定义图标绑定**：预览格纯展示，删除绑定对话框与 bindings 状态。
- **图标缺失备选徽标**：透明背景 + 淡蓝色扩展名文字，深色模式换色；`resolveExact()` 仅精确命中才算有图标。

## 0.10.0 — 2026-12-05

### ♻️ 重构

- **主题移出 client.js 成为插件资源**：`themes/{catalog,material,vscode,seti}.json` 随包发布，
  宿主新增只读 `/theme` 路由（拒绝路径穿越）；client.js 从 4.21 MB 降到 112 KB。
- **客户端源码按职责拆分**到 `src/` 11 个模块，`tools/build-client.mjs` 按数字顺序拼回单一模块。
  构建链：build-themes → emit-themes → build-client。

## 0.8.0 — 2026-12-05

### ✨ 新增

- **图标适配器层**：`lib/icon-adapters.js` 抽象 provider 接口（resolve / buildIndex / iconByName /
  knownExtensions），换库不改渲染代码。
- **三套变体内置**：default / light / highContrast，构建期合并进映射表。
- **上传不再限制扩展名**：删除三类白名单，任意文件都可上传，未知类型回退通用图标。
- **设置页重写**：主题信息 + 变体切换 + 可搜索图标网格 + 按扩展名/文件名绑定，支持 `custom:` 内联 SVG。

## 0.6.6 — 2026-12-05

### ✨ 新增

- **自包含类型徽标**：扩展名 → 浅底方块 + 缩写，不再读取 `app.asar` 官方资源，避免随宿主升级失效。
- **附件条翻页**：滚轮横向平移 + 两端圆形箭头，`ResizeObserver` 跟随尺寸，新条目自动滚到末尾。
- **草稿删除同步**：`pruneAttached` 轮询 occurrences，草稿里已无对应引用的卡片自动移除。

## 0.6.5 — 2026-12-05

### 🐛 修复

- **拖拽显示红色禁止符**：覆盖官方附件槽后无人处理 `dragover`，浏览器拒绝投放。
  补登 document 级 capture `dragover` 监听并设置 `dropEffect`，与官方 `drop-events.js` 对齐。

## 0.6.4 — 2026-12-05

### ✨ 新增

- **附件卡复刻官方 UI**：240×64 文件卡、64×64 缩略图、28px 类型图标、18px 圆形移除按钮；
  注入官方 CSS（前缀 `dfa-`）并幂等挂载 style 节点。

### 🐛 修复

- **移除一个附件卡导致其余 @引用 chip 失效**：旧实现用 `setDraft` 重写整篇草稿会拍平所有 chip；
  改为按 chip detect span 调 `insertText('', span)` 精确删除单个引用。

---

## 0.6.3 — 2026-11-24（本地修复基线）

基于上游 `@wszhoho/dsh-file-attachment` 0.6.2。

### 🐛 修复上游两项缺陷

1. **settings 服务 API 变更导致启动报错**：DSH 0.2.1-rc.2 的 settings 改为 `SettingsForms`，
   不再有 `register(ns, schema, options)`。改为能力探测，无 `register` 时静默跳过。
2. **路由不随 fiber 释放导致启用失败**：`webServer.register()` 返回的 disposer 被丢弃，
   禁用后重启用抛 `duplicate prefix route "/dsh-file-attachment"`。改用 `ctx.effect()` 包裹。

### ♻️ 加固

- `apply()` 内各子系统改用 `safeCall()` 独立降级，单点失败只告警跳过，不拖垮整插件。
- `registerRoutes` 守卫由仅测 `undefined` 加强为同时拦截 `null` 与缺少 `register` 方法。
- 包名改为 `dsh-file-attachment-local-fixed`（原 npm scope 归上游所有），
  同步 `cordis.patch.yml` 的 `insert.name` 与 `client.js` 的 ModuleLoader id。

## 0.6.2 基线 — 2026-11-24

- Initial commit：引入上游 `@wszhoho/dsh-file-attachment` 0.6.2 代码基线。

---

## 未实现 / 进行中（截至 0.29.5）

- **文件夹支持**：索引底座（内置 `indexd.exe`）、渐进索引根、文件夹卡与第二排勾选框、
  模型投影紧凑表达、智能寻回等，设计已定、尚未实现（详见 HANDOFF3 §10）。
- **Markdown 能力**：当前聊天区为手工 `react.createElement` 渲染，Markdown 解析/渲染尚未实施。
- **结构性债**：见 HANDOFF3 §11.2（P1-5/6/7、P2-11 等）。
- **其他**：音视频播放、上传队列 + 暂停、零拷贝原文件移动后自动重定位。
