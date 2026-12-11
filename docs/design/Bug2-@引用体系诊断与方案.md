# Bug 2 诊断与方案：插件没有覆盖 `@` 引用体系

> 调研时间：2026-12-06
> 结论先行：**这不是插件的 bug，是插件的边界。** `@` 引用是 dsh 官方能力，
> 由 `@deepseek-ai/dsh-client-ui-reference` 提供，本插件从未、也不该"接管"它。
> 但插件确实在它旁边留下了两处**真实裂缝**（§4），需要补。

---

## 1. 先厘清一件事：`@` 补全归谁管

从 `D:/dsh/resources/app.asar` 读到的事实：

```
dsh/node_modules/@deepseek-ai/dsh-client-ui-reference/lib/client.js
  const source = {
    trigger: "@",
    name: "reference",
    async candidates(session, { query, quoted, drilled, signal }) {
      const fileLookup    = ctx.remote.fileReferences.list(sessionId, query, signal)
      const sessionLookup = ctx.remote.sessionReferenceResolver.candidates(sessionId, query, signal)
      return [ ...fileItems, ...sessionItems ]
    },
    onPick: ...
  }
  ctx.effect(() => inputTriggers.registerSource(source), "ui-reference: @ source")
```

它一次性注册了三类候选：

| 类别 | 来源 API | 说明 |
| --- | --- | --- |
| 文件与文件夹 | `remote.fileReferences.list` | 走宿主侧真实文件系统，**不受插件配置影响** |
| 对话 | `remote.sessionReferenceResolver.candidates` | 引用其它 session |
| 子智能体 | 同上（`origin === "subagent"`） | §10 用户说的"还包括引用对话" |

`fileReferences.list` 是**宿主**的文件系统查询，不是插件的文件池。
插件配置里的类型白名单（`acceptString`）只作用于**文件选择器 `<input accept>`**，
从来就不是 `@` 补全的过滤器。所以"压缩包/媒体不在插件池里因此 @ 不到"这个
推断方向反了——它们本来就不由插件提供，而是一直被官方 `@` 提供。

**验证方法**（可自证）：`@` 后输入 `sample.zip`、`a.mp4`，
官方候选里会出现它们；这与插件版本、插件是否启用无关。

---

## 2. 为什么 `@` 来的文件没有文件卡

文件卡（`FaAttachments` 那条 rail）**只渲染插件自己的 `attached` 表**：

```
src/08-icons.js  FaAttachments() → attached.values() → 每项一个 .dfa-card
src/05-intake.js attachFile(entry) → attached.set(entry.id, entry)
```

`attached` 只有一个写入入口：插件的 `runBatch`（拖入/粘贴/选择文件时）。
用 `@` 从补全里挑一个文件，走的是官方 `insertReference`，**完全不经过插件**，
所以既不会 `attachFile`，也不会有卡片。这是设计使然，不是遗漏。

**要不要补上？** 见 §5 方案 B，我认为**不值得**，理由在那一节。

---

## 3. 关于你提到的 `HANDOFF` 那次：发送后变成 `image-1.png`

这条我查了日志，结论和你猜测的不同，得说清楚：

```
2026-12-05T17:12:43.215Z reserve   image-1.png   (name=image.png)
2026-12-05T17:12:43.286Z fill.ok   image-1.png   16599
2026-12-05T17:17:02.480Z release.unlink image-1.png reason=draft-cleared-manual
```

三个事实：

1. **`image-1.png` 是插件自己上传的**（有 reserve + fill），
   名字带 `-1` 是因为同目录已有同名 `image.png`，走了 §6.2 的防覆盖改名。
2. 它在 17:17 被**按「手动清空草稿」回收了**（`draft-cleared-manual`）——
   也就是说判定认为"这个附件没发出去、用户把草稿删了"，于是真删了文件。
3. **这不是 `@HANDOFF` 被改写**。日志里没有任何针对 HANDOFF 的 reserve/rename 记录；
   如果插件动过 `@HANDOFF`，它必然先 reserve 一个新路径。

所以最可能的真相是：那一次你**同时**有（a）一张粘贴的图片还在上传/已上传待发，
（b）`@HANDOFF` 是官方补全插进来的引用。发送后图片那条被判定为孤儿而回收，
消息正文里的 `@HANDOFF` 按理不受影响。**但我无法 100% 排除**另一种可能：
草稿清空时的清扫逻辑把整段草稿判成"手动删除"，连带回收了同批次的附件。

**这条需要你在真机上复现一次才能定性**，见 §6 的取证步骤。
在拿到证据前我不会改清扫逻辑——§6.1 那三次数据丢失事故就是这样踩出来的。

---

## 4. 插件确实存在的两处裂缝（这两条该修）

### 裂缝 1：`@` 引用来的文件，聊天区渲染时被插件"接管"了

`src/09-chat-render.js` 的 `projectTextWithImages()` 会扫描**所有**文本里的
`@token`，命中就渲染成插件的 chip / 缩略图：

```
scanRefTokens(text) → 每个 @token → renderRefChip / renderImageThumb
```

而官方自己也注册了同槽位的渲染器：

```
ctx.slots.inject("conversation.user.text.node", ...)
  key: "file"   → FileReference   （priority 100）
  key: "folder" → FolderReference （priority 100）
```

**插件注册的是 `key: 'user'` 的整个 ChatNode，优先级 -100**（`11-apply.js`），
等于把官方的 text-node 渲染整段替换掉了。结果：

- `@HANDOFF` 这类**官方补全插入的引用**，在聊天区被插件用**自己的** chip 样式渲染
- 插件对"这条引用是不是我上传的"无从判断，只能一视同仁
- 这正是 §3 里"看起来像被插件改写"的观感来源

### 裂缝 2：失效探测作用于所有 `@路径`，包括非插件文件

`probeMissingRefs()` 会对扫描到的每个路径发 `/stat` 探测，
不在附件目录的路径也探。这不致命（只是多几次请求），
但在 `HANDOFF` 被移动/删除的场景下，会给**不是插件管的引用**打上删除线。

---

## 5. 方案（按性价比排序）

### 方案 A【推荐】把聊天区文本渲染还给官方，插件只做自己该做的

**做什么**：删除 `conversation.chat.node` 的 `key: 'user'` 整体接管，
改为只在 `conversation.user.text.node` 注册**补充**渲染器；
或者保留整体接管，但**只处理插件自己 `attached` 里登记过的路径**，
其余 `@token` 原样输出纯文本，交给官方渲染器。

**代价**：小。改动集中在 `09-chat-render.js` 的 `projectTextWithImages`，
加一个 `isOwnAttachment(path)` 判据即可。

**收益**：
- `@` 引用（官方插入的）恢复官方 chip 样式与官方点击行为（本来就正确）
- 插件的文件卡/chip 只服务插件自己上传的文件，职责清晰
- §4 两处裂缝一起消失

**风险**：低。但必须做对照实验——`projectTextWithImages` 直接决定
"聊天区能不能看到附件缩略图"，改错了是**功能倒退**，比不显示更糟。

### 方案 B【不建议】让 `@` 选中的文件也进 `attached` 表，生成文件卡

**做什么**：监听 `inputTriggers` 的 `onPick`（或 `openReference`），
选中文件后调 `attachFile` 补一张卡。

**为什么不做**：
1. `@` 引用是**纯文本引用**，文件可能根本不在本机（远程工作区、已被删）
2. 一旦进了 `attached`，就落进 §6.1 的回收语义——**草稿清空时会尝试删文件**。
   给一个用户本来就在用的原文件打上"可回收"标记，是又一起数据丢失事故的入口
3. 卡片的存在意义是"管理这次上传的副本"，`@` 引用没有副本要管理

**一句话**：方案 B 会把手伸进 §6.1 那个雷区，收益却只是"整齐"。

### 方案 C【视需求】支持引用对话/子智能体

**现状**：官方**已经支持**（`sessionReferenceResolver`）。
如果你发现 `@` 里搜不到某个对话，那是宿主侧的 session 保留状态问题，不是插件。

**插件要做的**：如果希望这类引用在聊天区也渲染成可点 chip，
需要单独处理 `dsh-resource://session/...` 地址——目前插件只认文件路径。
这可以并入方案 A 一并做（把非文件类 `@token` 一律交还官方）。

---

## 6. 下一步取证（复现 `image-1.png` 那次）

要定性 §3，需要在真机上抓一次现场。步骤：

1. 确认审计日志开着（现在是 `auditLog: true`）
2. 复现：先粘贴一张图（让它上传完），再用 `@` 引用一个已存在的工作区文件，
   然后**只把图片的 chip 删掉**（保留 `@文件` 引用），观察日志
3. 期望看到：只回收图片，`@文件` 引用无事
4. 若看到 `release.unlink` 落到 `@文件` 的目标路径 → 那就是真 bug，
   按 §6.1 的判据（`sentPaths`）修，**不要**改成软删除（§6.8）

日志读取：`GET /dsh-file-attachment/audit?limit=50` 或直接看
`~/.dsh/file-attachment-audit.log`。

---

## 7. 结论

| 问题 | 定性 | 处理 |
| --- | --- | --- |
| 压缩包/媒体 `@` 不到 | **误判**——归官方管，一直能到 | 无需改 |
| `@` 来的文件没有文件卡 | 设计使然 | 不做（方案 B 有风险） |
| `@` 引用在聊天区被插件接管渲染 | **真裂缝** | 方案 A，该修 |
| `HANDOFF` 变成 `image-1.png` | **未定性**，日志显示 image-1 是插件自己上传的副本 | 先取证，勿动清扫逻辑 |
| 引用对话 | 官方已支持 | 无需改 |
