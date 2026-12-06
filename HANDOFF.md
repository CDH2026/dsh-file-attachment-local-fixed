# 接手文档（HANDOFF）

> 给下一个 agent 或未来自己看。只写「现在是什么样」「怎么改」「踩过什么坑」「还剩什么」。
> **最后更新：2026-12-06，版本 0.23.0**，分支 `feat/zero-copy-and-paste`
>
> 这份文档在 0.22.1 时**整体重写过**：旧版停在 0.11.1，
> 而 0.12~0.22 这十个版本重写了上传链路的核心（占位机制），并踩了三次数据丢失事故。
> 接手前请先读 §6「踩过的坑」，那里每一条都对应一次真实事故。

---

## 1. 这是什么

`dsh-file-attachment-local-fixed` —— DeepSeek Harness 的文件附件插件。
基础是 `@wszhoho/dsh-file-attachment` 0.6.2，修掉它在 DSH 0.2.1-rc.2 上的两处上游缺陷，
之后大幅扩展：图标主题、零拷贝、占位式上传、附件回收、剪贴板文本卡片、引用失效提示、拖放遮罩。

**仓库**：`git@github.com:CDH2026/dsh-file-attachment-local-fixed.git`
**本地源码**：`C:\Users\user\.dsh\plugins\dsh-file-attachment-local-fixed`
**已装到**：`~/.dsh/profiles/desktop`（profile 名 `desktop`）
**打包件目录**：`~/.dsh/plugins/pkg/`
**调试日志**：`~/.dsh/file-attachment-audit.log`（开关见 §8）
**dsh 应用包**：`D:/dsh/resources/app.asar`（读法见 §11.2）

---

## 2. 目录结构

```
dsh-file-attachment-local-fixed/
├── src/                 客户端源码，按文件名数字顺序拼接（见 §3）
├── lib/
│   ├── client.js        构建产物（src/ 拼接，约 150 KB）—— 勿手改
│   ├── index.js         宿主半：webServer 路由、落盘/占位/回收、配置
│   └── icon-adapters.js 图标适配器（ES 模块，构建时内联进 client.js）
├── themes/              图标主题资源（catalog/material/vscode/seti）
├── tools/               构建链 + 4 个回归测试
├── build/               构建中间产物，**不进版本库**
├── cordis.patch.yml     插件挂载行
└── package.json
```

---

## 3. 客户端模块地图（src/，按文件名顺序拼接）

| 文件 | 职责 | 风险 |
| --- | --- | --- |
| `00-platform.js` | `isDesktop()` / `hostPathOf()` | 低 |
| `00-text-name.js` | 粘贴文本命名规则（标题/清洗/截断） | 低，有测试 |
| `01-themes.js` | 主题加载与缓存 | 低 |
| `02-adapters.js` | **自动生成**，源自 `lib/icon-adapters.js`，勿手改 | — |
| `03-state.js` | 共享状态、`inject` 声明、阈值常量 | **中**（inject 改错整体失效） |
| `04-native-attach.js` | 接管原生 📎、`applyConfig()` | 中 |
| `05-intake.js` | 附件登记/移除/回收、`pruneAttached`、`releaseEntry`、宿主调用、`sha256Hex` | **高** |
| `06-image.js` | 上传主流程 `runBatch`（三阶段）、`onPaste`、目录递归、拖放遮罩、文本卡片 | **高** |
| `07-attachment-ui.js` | 附件条 CSS（`.dfa-*`） | 低 |
| `08-icons.js` | 附件条组件、图标、文本卡片交互、发送键接管、延迟清扫 | **中高** |
| `09-chat-render.js` | 聊天区渲染、`@路径` chip（可点击）、失效探测、灯箱 | 中 |
| `10-settings.js` | 设置页 | 中 |
| `11-apply.js` | 生命周期入口、槽位注册 | 中 |

**为什么还拼成一个文件**：客户端模块系统只能加载 `/plugins/<id>/client.js` 一个入口，
无法 import 同包兄弟文件。拆分只改善可维护性，运行时形态不变。

---

## 4. 宿主路由（lib/index.js）

| 路由 | 作用 |
| --- | --- |
| `POST /save` | 一次性落盘（含内容去重） |
| `POST /reserve` | **占位**：建空文件 + `.dfa-pending` 标记，立刻返回路径 |
| `POST /fill` | 把内容写进占位，清标记、登记索引 |
| `POST /release` | **真删除**（unlink）+ 引用计数 + 取消墓碑（内存） |
| `POST /stat` | 批量探测路径是否存在（引用失效提示用） |
| `POST /pending` | 查询哪些占位尚未填充 |
| `GET/POST /config` | 读写 `~/.dsh/file-attachment.json` |
| `GET /theme[?id=]` | 下发图标主题 |
| `POST /describe` | VLM 识图 |
| `GET /audit?limit=N` | 读取审计日志（需开关） |

---

## 5. 核心机制：三阶段并行上传

0.16 之后的主链路，**改之前务必读懂**。

```
阶段 A（并行）批量 reserve
        ├─ 客户端先算 sha256 → 随 reserve 送给宿主
        ├─ 宿主按「工作区根 + sha256 + 文件名」查索引
        │    命中且文件在 → 直接返回该路径（deduped:true, pending:false）
        │    未命中        → 建空占位 + pending 标记 + 预登记索引
        └─ 同目录"选路径+创建"用 Promise 链**串行化**（见 §6.2）

阶段 B（串行）插 chip
        └─ 必须串行！每次插入都改编辑器状态，并发会踩 draftRev 导致 chip 丢失
           命中 deduped 的条目直接标 ready，跳过 fill

阶段 C（并行，上限 4）fill 写内容
        └─ 失败只把卡片状态改 failed，chip 和卡片都保留，可点重试
```

**占位机制的意义**：把「上传耗时」与「草稿绑定」解耦。
上传期间用户改草稿/发送/全选删除，都不会让已经开始的上传变成无主孤儿。

**失败重试**：原始 `File` 存在 `retryHandlers` 闭包里，重试不需要用户重新拖文件。

---

## 6. 踩过的坑（改代码前必读）

按事故严重程度排序。**每一条都是真金白银换来的，不要"优化"掉。**

### 6.1 草稿清空 ≠ 可以删文件（三次数据丢失事故）

`occurrences` 变空有两种成因，语义完全相反：
- **发送** → 文件已被消息引用，**绝不能删**
- **手动全选删除** → 文件成孤儿，**应该删**

**关键事实（读 dsh composer 源码确认）**：
> 普通发送走 `SubmitMachine.beginDetached()`，它把 `phase` 直接设成 `"plain"`。
> **只有命令型消息（`/xxx`）才会经过 `submitting` / `adjudicating`。**
> 已发布的快照只有 `draftRev / phase / occurrences / queue`，
> **没有任何"刚发送过"的标记。**

所以任何基于 `phase` 的判据在普通发送路径上**必然失败**（0.18.0、0.18.1 两次都栽在这里）。

**现行方案（0.20.0 起）**：用「这条引用有没有在聊天区出现过」判定。
```
发送成功 → 消息渲染 → markSentPath 登记该 @路径（见 09-chat-render.js）
手动删光 → 不产生新消息 → 路径从未登记

草稿清空时：
  1. 先摘卡片、保留文件 → queueSweep 记进 pendingSweepState
  2. CONFIRM_MS(3s) 后 runPendingSweep 判定：
       在 sentPaths 里 → 是发送，文件保留
       不在           → 是手动删除，回收副本
```

判据不依赖 dsh 内部状态机，问的就是"这条附件到底发出去没有"本身。

### 6.2 并行 reserve 会抢同一路径

`"检查存在 → 创建"` 不是原子的。12 个请求同时进入全都读到 `fileExists=false`，
全抢同一个 target → 多个 plan 拿到同一 path → 阶段 B 判重 → 把**正在用的文件删掉**。

**必须用 `reserveChains`（进程内 Promise 链）串行化同一日期目录下的「选路径+创建」。**
`handleSave` 同理。宿主是单进程，进程内锁足够。

### 6.3 绝不能改 `aria-label` 来标记发送键状态

0.17.0 的"一直转圈"：把发送键的 `aria-label` 改成"正在上传"，
下一轮扫描用 `isSendLikeButton` 读 label 判断 → 认不出 → 永远走不到还原分支。

**规则**：
- 上传态只用 `data-dfa-uploading` 属性标记
- **绝不改 `aria-label`**
- `SEND_UPLOAD_MAX_MS`(120s) 超时强制还原 —— 宁可早还原，不可永久禁用
- `countUploading()===0` 时**无条件还原**，不做二次判断
- 按钮识别要覆盖全部 5 种 label：`发送消息/Send message`、`排队发送/Queue message`、
  `插话发送/Steer message`；排除 `停止生成/Stop generating`

### 6.4 `pointer-events:none` 挡不住回车

上传中禁用发送键的鼠标点击，但回车走的是输入机键盘提交，**根本不经过按钮**。
必须由 `onKeyDownCap`（capture 阶段）独立拦截：
- 只拦 `Enter`/`NumpadEnter` 且无修饰键（`Shift+Enter` 是换行，放行）
- `isComposing === true` 时放行（否则中文输入法选词的回车被吃掉）
- 只在 `[data-composer-card]` 内生效

### 6.5 失效标记的缓存必须会过期

0.20.0 之前用 `probedRefs`（Set）永久记住"探过了"。后果：
上一轮文件被删 → 缓存成 missing → 重新上传同名文件（路径完全相同）
→ 因为已探过，永远不再重探 → **文件明明存在却一直显示"已失效"**。

现在用 `probedAt`（Map 存时间戳）+ 两级 TTL：
- 存在的路径 60s 内不重复问
- **失效的路径 5s 后就重验**（让"恢复"立即可见）

### 6.6 打开文件踩了两层坑：API 名字错 ≠ 语义对（0.22.1 / 0.23.0）

**第一层（0.22.0）：命名空间不存在。**
写成 `ctx.remote.path.open(...)`，运行时 toast："remote.path 不可用"。
正确调用面在 session 作用域：
```js
ctx.remote.session.openWorkspacePath({ path, action? })  // → { ok }
ctx.remote.session.canOpenWorkspacePath()                 // → { ok, value }
```
且 `inject` 必须同时声明 `"remote"` 和 `"remote.session"`。
参考官方 `@deepseek-ai/dsh-client-ui-open-in-app` 的 `OpenInAppPathController`。

**第二层（0.23.0）：API 调对了，语义调错了。**
`openWorkspacePath` 是「用**系统默认程序**打开」。点 `aaa.html` 弹出外部 Edge，
用户要的是「在 dsh 里看一眼」。

**用户说"打开这个文件"时，默认指的是侧边栏预览，不是外部程序。**
正确入口是官方输入机 `openFile` 走的那条：
```js
ctx.sidebarRight.openResource(fileAddressFor(sessionId, cwd, path))
```
`openWorkspacePath` 只在「侧边栏不可用」和「用户按住 Ctrl 要求定位到文件管理器」
这两种情况下才用。

**教训**：光看 API 存在与否不够，要看**官方自己把它用在哪**。
`openWorkspacePath` 的调用方是 `open-in-app`（"在 App 中打开"），
而用户点 chip 的语义是"看内容" —— 两者不是一回事。

### 6.7 `setDraft` 会清空所有 Lexical 节点

写草稿一律走 `shell.insertText(text, span)`（span 用 `caretSpan()` 的 detect 坐标）。
`setDraft` 只在宿主没有 `insertText` 时兜底。移除引用走 `shell.insertText('', span)`。

### 6.8 删除是真删除，不要用软删除逃避

回收的唯一目的是**释放空间**。曾改成"移到 .trash"，既不释放空间、
又给判定缺陷正名，被用户当场指出并撤销。

**出现误删要修判定逻辑，不是把删除改成移走。** 日志是调查手段，不是替代品。

### 6.9 成功路径不要弹 toast

卡片出现/消失、文字进输入框本身就是反馈。只有「用户以为成了、实际没成」才说话。

### 6.10 其他

- `src/02-adapters.js` 是生成文件，改 `lib/icon-adapters.js`
- 构建脚本会剥离 `export` 关键字，产物里不能有
- 回收路由的路径前缀校验必须带分隔符（`base + sep`，防 `.dsh-file-attachment-evil` 绕过）
- 剪贴板截图的 `File.type` 常为空，必须回退到 `DataTransferItem.type` + 扩展名兜底
  （0.14.0 重写时弄丢过一次，表现为"粘贴的图没了"）
- `readEntries` 每次最多返回 100 项，**必须循环读到空数组**（少循环会静默丢文件）

---

## 7. 测试与构建

```sh
cd ~/.dsh/plugins/dsh-file-attachment-local-fixed

# 改完 src/ 任意模块后重建（必须）
node tools/build-client.mjs

# 五套回归测试（共 91 项）
node tools/test-text-name.mjs       # 9 项  粘贴文本命名
node tools/test-host-dedupe.mjs     # 18 项 宿主：落盘/去重/占位/回收/并发
node tools/test-card-lifecycle.mjs  # 21 项 客户端：卡片生命周期/延迟清扫
node tools/test-send-button.mjs     # 11 项 发送键接管/回车拦截/label 识别
node tools/test-open-in-sidebar.mjs # 32 项 chip/文件卡打开：资源地址 + 分支选择
```

**打包安装**（版本号必须递增，否则 pnpm 跳过重装）：
```sh
pnpm pack
mv dsh-file-attachment-local-fixed-<ver>.tgz ~/.dsh/plugins/pkg/
# 改 profiles/desktop/package.json 里的 file: 指向新 tgz
cd ~/.dsh/profiles/desktop && pnpm install
```

安装后**必须重启桌面端**才生效。用 md5 校验仓库与安装副本一致。

### 测试的写法约定

- `test-host-dedupe.mjs` **不 import** `lib/index.js`（它依赖 `@deepseek-ai/dsh-tools`，
  插件目录解析不到），而是从源码里抽出被测函数在本进程求值。
- `test-card-lifecycle.mjs` / `test-send-button.mjs` 用最小 DOM/React 桩求值拼接产物，
  并插入探针取闭包内部函数。
- **加回归测试时先做对照实验**：把修复还原成旧写法，确认测试会变红。
  这轮多次出现"测试全绿但 bug 仍在"，都是因为测试没覆盖到真正出错的那一层。

---

## 8. 配置与调试

### 审计日志（可开关）

排查"附件莫名消失"必须能追溯。默认关闭，两种打开方式：

```jsonc
// ~/.dsh/file-attachment.json
"auditLog": true          // 持久开关
```
```sh
export DSH_FILE_ATTACHMENT_AUDIT=1   # 临时排查，优先级更高，不用改配置
```

日志落在 `~/.dsh/file-attachment-audit.log`，每行一条 JSON。
埋点：`reserve` / `reserve.deduped` / `save` / `fill.ok` / `fill.missing` / `fill.cancelled`
/ `release.retain` / `release.reject` / `release.unlink`（含 reason + 客户端调用栈）。

读取：`GET /dsh-file-attachment/audit?limit=N`

**排查用法**：按时间对齐现象即可定位到具体代码路径。
这轮三次数据丢失事故，有日志的那次（`reason=pruneAttached:chip-removed`）几分钟就定位了，
没日志的前两次只能靠用户描述反推。

### 其他配置项

`~/.dsh/file-attachment.json`：`iconTheme` / `iconVariant` / `attachMode`(
`zero-copy`|`copy`) / `bindings` / `vlm` / `auditLog`

附件落盘：`<工作区>/.dsh-file-attachment/<日期>/<文件名>`

---

## 9. 当前未解决 / 待推进

### 9.1 chip 点击打开文件 —— 0.23.0 已改为侧边栏预览

**这一条踩了两层坑，读之前先看清两层是不同的错。**

**第一层（0.22.0 → 0.22.1）：API 名字猜错。**
0.22.0 写成 `ctx.remote.path.open(...)`，toast 报"remote.path 不可用"。
正确命名空间是 `ctx.remote.session.openWorkspacePath`，且 inject 要同时声明
`"remote"` 和 `"remote.session"`。

**第二层（0.22.1 → 0.23.0）：API 对了，但语义错了。**
`openWorkspacePath` 是「用**系统默认程序**打开」。
点 `aaa.html` 就弹出外部 Edge —— 用户要的是「在 dsh 里展示这个文件」。
名字对了不等于意图对了。

**正确做法**：走 dsh 官方输入机 `openFile` 的那条路
（`dsh-client-ui-chat/lib/client.js` 会话作用域 inject）：

```js
const cwd = ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd
const url = fileAddressFor(sessionId, cwd, path)
ctx.sidebarRight.openResource(url)      // ← 侧边栏预览，不是系统程序
```

即「把路径编译成 `dsh-resource://file/session/<sid>/<path>` 地址 → 交给 sidebarRight 认领」。

**现行分层语义**（`09-chat-render.js` 的 `openRefTarget`）：

| 触发 | 行为 |
| --- | --- |
| 文件夹、Ctrl/⌘+点击 | 系统文件管理器（侧边栏无法预览目录） |
| 其余单击（chip / 文件卡） | **侧边栏预览**，不可用才退回系统程序 |

**地址构造的三个易错点**（`fileResourceAddress`，已由测试锁定）：
1. 工作区内的绝对路径要收敛成相对路径，否则侧边栏会当区外文件处理
2. 按 `/` 分段 `encodeURIComponent`，**不能整串编码**（否则 `/` 变 `%2F`，解析不出层级）
3. `%3A` 要还原成字面冒号 —— 官方 `encodeSegment` 就是这么写的。
   不还原也能解码出正确路径，但地址串与官方不同 → **同一文件会开出两个 tab**

会话 id 取 `props.sessionId`（ChatNode 槽直接注入），
退回 `bridge.sessionId`（输入框桥，聊天区渲染可能早于它挂载）。

### 9.2 Markdown 解析 —— 见 `markdown库选型报告.md`（0.23.0 重做调研）

0.22.x 的结论是「没有现成程序」，方向建议做 docx/xlsx 自解析。
0.23.0 重新调研后认为那个结论下得太早：**它只查了本机已装的东西，
没查 npm 上有什么**。详见同目录的选型报告。

### 9.2b `@` 引用体系 —— 插件不覆盖（诊断见 `Bug2-@引用体系诊断与方案.md`）

用户的疑问："`@` 引用来的文件/文件夹/压缩包/媒体不在插件覆盖下，也没有文件卡"。

**事实澄清**：`@` 补全由官方 `@deepseek-ai/dsh-client-ui-reference` 提供
（`inputTriggers.registerSource({ trigger: '@', ... })`），
走 `remote.fileReferences.list`（宿主文件系统查询）。
插件配置里的类型白名单只作用于**文件选择器 `<input accept>`**，从来不是 `@` 的过滤器。
压缩包/媒体一直能被 `@` 到，与插件无关。

**插件确实有裂缝**：`09-chat-render.js` 的 `projectTextWithImages()` 会扫描所有
`@token` 并渲染成插件自己的 chip，而且插件用 `key: 'user'` 整体 shadow 了官方
ChatNode 渲染器 —— 于是**官方插入的引用也被插件接管渲染**。

**建议方案 A**（尚未实施）：插件只处理自己 `attached` 表里登记过的路径，
其余 `@token` 原样交给官方。收益是职责清晰 + 官方点击行为恢复。

**不建议方案 B**（把 `@` 选中的文件塞进 `attached` 生成文件卡）：
那会让用户正在用的原文件落进 §6.1 的回收语义，是又一起数据丢失事故的入口。

### 9.3 蓝字段收展 / 搜索（用户明确暂缓）

500 个 chip 会淹没输入框。真做时注意：**痛点是"在一堆 chip 里找不到要删的那个"**，
折叠解决不了这个，得先做过滤/搜索。

### 9.4 文件夹拖入平铺 —— 已做，待实测

`06-image.js` 的 `flattenDirectory` / `expandDroppedItems`：
- 上限 `DIR_FLATTEN_LIMIT=500`
- 平铺名带相对路径前缀，落盘用 basename，卡片 label 保留相对路径

### 9.5 Office/PDF → Markdown 工具

`libreoffice-kit` 在包内（`app.asar.unpacked/dsh/node_modules/@deepseek-ai/libreoffice-kit`，
配套原生引擎 `libreoffice-kit-win32-x64`）。**两个未验证的前提**：
- 它要求 Node ≥22.19，插件声明的是 ≥18
- 它是 `@deepseek-ai/` 包，插件目录内解析不到，可能需经宿主路由代理

### 9.6 其他小项

- 视频/音频播放（官方渲染器清单里没有，要做只能自建播放器）
- 上传队列 + 暂停（现在串行等待，没有可暂停中间态）
- 零拷贝原文件被移动后没有自动重定位

---

## 10. 已废弃的设计（不要再做）

| 项 | 原因 |
| --- | --- |
| 软删除到 `.trash` | 既不释放空间，又给缺陷正名（§6.8） |
| `.dfa-cancelled` 磁盘墓碑 | 在用户工作区留一堆不可读文件，改内存 Set |
| 用 `phase` 判断是否发送 | 普通发送恒为 `plain`（§6.1） |
| 改 `aria-label` 标记上传态 | 下一轮认不出按钮（§6.3） |
| 永久缓存失效标记 | 文件恢复后仍显示"已失效"（§6.5） |
| `ctx.remote.path.open` | 该命名空间不存在，正确是 `remote.session`（§6.6） |
| 用 `openWorkspacePath` 当"点击打开" | 那是**系统默认程序**，点 html 会弹 Edge。要侧边栏预览用 `sidebarRight.openResource`（§6.6） |
| 自定义图标绑定 | 需求蔓延；已改为三套完善主题 + 备选徽标 |
| 图标数据内联进 client.js | 曾让产物涨到 4.21 MB；已改为 `themes/` 由宿主下发 |
| 「点击卡片切换删除线表示暂不发送」 | 判定为假需求 |

---

## 11. 给下一个 agent 的建议

### 11.1 先读 §6，再动手

四轮里三次数据丢失都集中在「发送/删除」这个区域。
不要在没读懂 §6.1 的情况下改 `pruneAttached` / `clearAttachedFor` / `releaseEntry`。

### 11.2 读 dsh 源码再猜 API

0.22.0 的 `remote.path` 就是猜的，一个 toast 就暴露了。读 asar 的方法：

```js
const fs = require('fs')
const b = fs.readFileSync('D:/dsh/resources/app.asar')
const hdrSize = b.readUInt32LE(12)
const hdr = b.slice(16, 16 + hdrSize).toString('utf8')
const json = JSON.parse(hdr.slice(hdr.indexOf('{'), hdr.lastIndexOf('}') + 1))
// 递归找文件 → 读 dataStart + offset .. +size
const dataStart = 16 + hdrSize
```
关键包：`dsh-client-ui-conversation`（输入机/发送状态机）、
`dsh-client-ui-open-in-app`（打开文件）、`dsh-client-ui-attachment`（官方附件样式）。

### 11.3 加测试后做对照实验

把修复还原成旧写法，确认测试变红。否则你不知道测试有没有覆盖到。
这轮多次出现"测试全绿但 bug 仍在"。

### 11.4 打开审计日志再改上传/回收逻辑

关着的时候排查只能靠猜，而且会让用户反复当测试机。

### 11.5 不要为了让测试通过而改断言

除非设计本身变了 —— 并且要在 commit 里写清为什么。

### 11.6 这个用户会验证得很细

他会：
- 连续传 12 个同名文件测去重
- 全选删除测孤儿清理
- 发消息后回来检查文件还在不在
- 盯着日志看 `reason` 字段

**所以：改完先自己用日志验证一遍，再交付。**
