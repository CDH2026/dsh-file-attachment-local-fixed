# 接手文档（HANDOFF）

> **你是全新接手的 agent，没有任何关于这个项目的记忆。**
> 本文档自包含你需要知道的一切。读过它，你应该能直接开工。
>
> 最后更新：**2026-12-11**，版本 **0.29.5**，分支 `main`。
> 这是**唯一的接手入口**。文档总索引见 [`docs/README.md`](docs/README.md)，
> 架构决策见 [`docs/adr/`](docs/adr/README.md)。
>
> ⚠️ **历史接手文档已移入 `docs/archive/`**（`HANDOFF2-0.28.1.md`、`HANDOFF-2026-12-06.md`）。
> 它们的机制描述都已被 0.29.x 覆盖，**不要基于它们改代码**。
> 唯一仍有价值的是历史事故清单，但**判据与实现都已变**，读时必须对照本文。

---

## 0. 开工前必读：这个用户怎么打交道

> **这三条是用户明确要求的，违反一次就会被纠正。**

### 0.1 三条铁律

1. **不要猜。** 不清楚 / 不确定的地方，用**问题卡片**（`ask_user_choice` / `ask_user_question`）问。
2. **能自己决策的不要问。** 有依据、影响可控的实现细节，自己定，并写进文档备查。
3. **实现途径有分歧时，先问。** 尤其 UI/交互有多种合理解法时。

### 0.2 怎么判断该问还是该自己定

| 情形 | 做法 |
|---|---|
| 需求本身含糊（如"点卡片应该看内容"到底看哪） | **问** |
| 视觉 / 交互有多种合理解法 | **问**，最好用 `show_html` 画示意图让他挑 |
| 技术细节（用哪个 API、怎么缓存、怎么原子写） | **自己定** |
| 已有明确依据的取舍 | **自己定**，写进文档 |
| 涉及删除 / 数据安全 | **问** |

### 0.3 他的原话

- 「不要被代码淹没，你以为是问题所在，但是实际可能只是表面」
- 「从系统性思维角度看问题，不要被代码淹没」
- 「尽量不要自己造一个体系而忽略官方提供的 api/代码」
- 「不得过度设计，不得新假设需求」

### 0.4 他会怎么验证你

他会：
- 连续传 12 个同名文件测去重
- 全选删除测孤儿清理
- 发消息后回来检查文件还在不在
- 粘贴文件夹测边界
- **盯着日志看 `reason` 字段**
- **明确指出你理解错了，并给出正确方向**（本轮发送键返工三次都是他纠正的）

### 0.5 汇报方式

干练、先结论后依据、有偏差主动承认。不要长篇大论，不要过度解释。

---

## 1. 这个项目是什么

`dsh-file-attachment-local-fixed` —— **DeepSeek Harness（DSH）的文件附件插件**。

DSH 是一个 Electron 桌面 AI 助手。它本身支持拖文件进来，但能力很弱。
这个插件接管了 DSH 的附件全流程：

- 拖入 / 粘贴 / 上传 任意文件（不限扩展名）
- 图片缩略图预览、点击放大
- **零拷贝**：桌面端可直接引用原路径，不复制
- **`@` 引用**：在输入框用 `@` 引用工作区文件
- 附件卡片、chip、失效标记、回收
- 图标主题（vscode / seti / material，1393 种扩展名）
- 多模态 VLM 识图

### 1.1 关键路径（全部已验证存在）

| 项 | 路径 |
|---|---|
| 仓库（本地） | `C:\Users\user\.dsh\plugins\dsh-file-attachment-local-fixed` |
| 仓库（远端） | `git@github.com:CDH2026/dsh-file-attachment-local-fixed.git` |
| 已装到 | `~/.dsh/profiles/desktop/node_modules/dsh-file-attachment-local-fixed`（profile 名 `desktop`） |
| 打包件目录 | `~/.dsh/plugins/pkg/` |
| 调试日志 | `~/.dsh/file-attachment-audit.log` |
| 用户配置 | `~/.dsh/file-attachment.json` |
| DSH 应用包 | `D:/Program Files/dsh/resources/app.asar`（**注意路径，不是 `D:/dsh/`**） |
| 设计文档 | `docs/design/`（**已在仓库内**，索引见 `docs/README.md`） |

**这台机器连 GitHub 的正确姿势（2026-12-11 实测，别浪费一轮去试错）**：

- `git@github.com`（22 端口）**时通时不通**：本次实测 22 与 443 的 TCP 都可达，
  `git ls-remote` 走 22 也能成；但历史上 22 会**静默挂住**（不是报错，是干等）。
  **优先走 443**，它是稳定的那条。
- SSH 走 **443** 稳定可用：`ssh -p 443 -T git@ssh.github.com` 能认证成功；
  `~/.ssh/config` 已把 `github.com` 映射到 `ssh.github.com:443`，所以直接
  `ssh -T git@github.com` 也会落到 443。拉取小分支很快（main 秒级完成）。
- HTTPS 走本机代理 `http://127.0.0.1:7810` 可用，但必须绕开证书吊销检查：
  `git -c http.sslBackend=schannel -c http.schannelCheckRevoke=false <cmd>`。
  不加这两个参数会直接 `error: 502`。
- **带宽很差（实测 15–20 KiB/s）**，所以 `explore` 分支那 ~39 MB 二进制
  是拿 `--filter=blob:none` 拉下来的：引用、提交历史、文件清单都在本地，
  具体文件内容**按需下载**。仓库里因此多了一条配置：
  `remote.https://…promisor = true` / `partialclonefilter = blob:none`。
  读 explore 里的小文本文件会触发一次慢速下载（几 KB 也就几秒）；
  **拉 4.6MB 的 `indexd.exe` 会 `index-pack failed` 或超时** ——
  别在弱网下 `git checkout explore`，需要大文件时另想办法（如从 npm 包取）。
- `git remote -v` 里有一条**多余的裸 URL remote**（`https://github.com/...`，无名字），
  是 partial clone 遗留。它**不是** `origin`，不要用它推拉。

### 1.2 当前状态

| 项 | 值 |
|---|---|
| 版本 | 0.30.0 |
| 已安装版本 | 0.30.0（与仓库 hash 一致） |
| 测试套件 | 18 套（原 18 套合并碎片后 + 新增 test-vision-gate / test-trust-fence），全绿；关键套件做过变异对照，均能精确转红 |
| 已安装产物 | 0.30.0，与仓库 `lib/*.js` **逐字节一致**（`test-installed-artifact` 会比对 md5，不再只比版本号） |
| 一键门禁 | `npm run gate` = 构建 + 全量测试，退出码可信（CI 跑同一条） |
| `lib/client.js` | 5314 行 / 270 KB |
| `lib/index.js` | 1437 行 / 71 KB |
| `src/` 总计 | 5335 行，13 个模块 |
| 分支 | `main` 为唯一主线；`explore` 为远端勘察档案分支；`feat/zero-copy-and-paste`、`experiment/polling-to-subscription` 已合入 main，仅作历史保留 |
| 工作区 | 干净，已推送 |
| 审查结论 | GitHub issue #2（P0-P3 分级 + 五阶段推进计划）、issue #3（治理与门禁） |

---

## 2. 【最重要】0.29.0 的严重事故：插件整体静默消失

> 这一个事故值得单开一节，因为它包含本项目的核心教训。

### 2.1 发生了什么

`lib/index.js` 里的一行 schema：

```js
// 错误写法（0.29.0）
pasteTextThreshold: z.number().int().min(0).default(2000),
```

**这里的 `z` 是 `schemastery`，不是 `zod`。schemastery 没有 `.int()` 方法。**

```js
// 正确写法（0.29.1+）
pasteTextThreshold: z.number().min(0).default(2000),
```

### 2.2 为什么后果这么严重

`FaAttachmentSchema` 是**模块顶层常量**，`import` 时立即求值并抛错：

```
import 抛错
  → 宿主插件加载失败
  → 所有 /dsh-file-attachment/* 路由没注册
  → 客户端每次请求 404
  → 插件整体消失
  → 官方原生拖放遮罩层重新出现
```

用户看到的现象：没有文件卡、没有 chip、缩略图无限叠加、官方遮罩层回来了。

### 2.3 为什么当时没发现

当时有 8 套测试全绿、语法检查通过。因为**所有测试都是「从产物里抽单个函数再求值」**，
没有任何一条真的把整个 `index.js` import 一遍。

### 2.4 已补的两道防线

| 测试 | 抓什么 |
|---|---|
| `tools/test-host-schema.mjs` | 用**真实 schemastery** 求值 schema + 扫描禁用方法链（`.int(` `.integer(` `.nonempty(` `.positive(`） |
| `tools/test-host-import.mjs` | **真实 import 整个 `lib/index.js`**，验证顶层不抛错、`apply`/`inject` 导出正常 |

两者都做了对照实验（把 `.int()` 加回去 → 精确转红）。

### 2.5 通用警示

**本插件所有 schema 用的都是 `schemastery`，不是 `zod`。**

```js
import('@deepseek-ai/schemastery')   // 见 lib/index.js 第 16 行
```

schemastery **没有**：`.int()` / `.integer()` / `.nonempty()` / `.positive()` / `.negative()`
schemastery **有**：`.min()` / `.max()` / `.default()` / `.step()` / `z.natural()` / `z.dict()`

写 schema 前先确认方法存在。这条已固化为 **ADR-0003**。

---

## 3. 另一处教训：不要把"看起来像"当根因

### 3.1 上一任犯的错

事故后我判断根因是「辅助函数插错了作用域」（插进了 `FaBridge` 的 `useEffect` 里）。
理由：看到产物里那段代码 `tab=4`（4 层缩进）。

**这个判断是错的。** 真实产物里它的缩进是正确的 `tab=2`，在模块作用域。
我依据的是一份中间态代码，**没有验证最终产物**。

### 3.2 用户的纠正

> 「你以为是问题所在，但是实际可能只是表面」

### 3.3 教训

**验证要打在真实产物上，不是打在推理上。**

现在 `tools/test-client-loadable.mjs` 会检查这两个函数的声明位置：

```js
// 必须在 FaBridge 之前声明（模块作用域）
raw.indexOf('function rewriteRefsToAbsolute') < raw.indexOf('function FaBridge')
```

---

## 4. 架构：客户端 + 宿主

### 4.1 两半结构

```
lib/
  index.js     ← 宿主半（Node ESM）：HTTP 路由、文件落盘、VLM
  client.js    ← 客户端半（浏览器）：由 src/ 13 个模块拼接而成
```

**客户端模块系统只能加载一个 `client.js`**，无法 import 同包兄弟文件。
`src/` 只是**可维护性拆分**，运行时是**一个巨大闭包**，
所有函数共享同一作用域（`let faSeq` 被 4 个文件共用就是这原因）。这条已固化为 **ADR-0005**。

### 4.2 模块地图（`src/`，按文件名顺序拼接）

| 文件 | 行数 | 职责 | 风险 |
|---|---|---|---|
| `00-platform.js` | 47 | `isDesktop()` / `hostPathOf()` | 低 |
| `00-text-name.js` | 125 | 粘贴文本命名 | 低 |
| `01-themes.js` | 66 | 主题加载 | 低 |
| `02-adapters.js` | 204 | **自动生成，勿手改** | — |
| `03-state.js` | 97 | 共享状态、`inject`、阈值、`ROUTE_PREFIX` | **中** |
| `04-native-attach.js` | 171 | 劫持原生 📎 | 中 |
| `05-intake.js` | 917 | **卡片登记/回收/路径规范化/审计** | **最高** |
| `06-image.js` | 1095 | 上传主流程、粘贴、拖放、目录展开、**绝对路径接力** | **最高** |
| `07-attachment-ui.js` | 104 | CSS | 低 |
| `08-icons.js` | 1078 | 附件条、发送键接管、tick | **高** |
| `09-chat-render.js` | 985 | 聊天区渲染、chip、失效探测、侧边栏打开 | **高** |
| `10-settings.js` | 259 | 设置页 | 低 |
| `11-apply.js` | 165 | 生命周期入口、槽位注册 | 中 |

### 4.3 宿主路由（`lib/index.js`，1437 行）

| 路由 | 作用 |
|---|---|
| `POST /save` | 一次性落盘（含内容去重） |
| `POST /reserve` | **占位**：建空文件 + `.dfa-pending` 标记，立刻返回路径 |
| `POST /fill` | 把内容写进占位，清标记、登记索引 |
| `POST /release` | **真删除** + 引用计数 + 取消墓碑（内存） |
| `POST /stat` | 批量探测：`present` / `missing` / `sizes` / `dirs` |
| `POST /audit` | 接收客户端事件，写进同一份日志 |
| `POST /pending` | 查询哪些占位尚未填充 |
| `GET/POST /config` | 读写 `~/.dsh/file-attachment.json` |
| `GET /theme[?id=]` | 下发图标主题 |
| `POST /describe` | VLM 识图 |
| `GET /audit?limit=N` | 读取审计日志 |

`checkReferencePaths(baseRoot, paths)` 是 `/stat` 的实现（已抽出便于测试）。

**路由前缀只有一个来源**：
- 客户端 `src/03-state.js` 的 `ROUTE_PREFIX` + `route(name)`
- 宿主 `lib/index.js` 的 `ROUTE_PREFIX`

**改路由名时两端必须一起改**，`test-audit-pipeline.mjs` 会抓不一致。

---

## 5. 核心机制（改代码前必须读懂）

### 5.1 路径规范化 —— 一切身份的基准

```js
canonicalPath(p)   // 05-intake.js
```

同一文件至少有四种写法：

```
C:\ws\a.png      宿主返回的反斜杠绝对路径
C:/ws/a.png      正斜杠
a.png            官方 @ 补全插入的工作区相对路径
c:\ws\a.png      盘符小写
```

规范化只做**不改变指向**的变换：反斜杠→正斜杠、去 `./`、折叠分隔符、
盘符大写、去尾斜杠。**不做 `realpath`**（要同步 IO 且文件不存在会失败）。

```js
absolutePath(p, root)   // 05-intake.js
```

把工作区相对路径按会话根拼成绝对。无法解析时（越界 `../`、无根）**原样返回**。

> ⚠️ **任何新增的「按路径查卡/比对」逻辑，都必须走 `canonicalPath`。**
> 这是本插件最容易被破坏的约定。0.29.3 的 chip 不同步 bug 就是没走它。

### 5.2 附件表双索引

```js
attached        Map<cardId, entry>
attachedByKey   Map<`${sid}\0${canonical}`, cardId>   // O(1) 去重
aliasIds        Map<旧id, 保留id>                      // 合并后的悬空 id 重定向
```

`setEntryStatus` / `detachFile` 都必须先过 **`resolveId()`**。

**`aliasIds` 解决什么**：上传卡被合并掉后，`fill` 完成时仍用**旧 id**
调 `setEntryStatus(旧id, {url: base64})` → 旧 id 已不在表里 → 回填静默落空
→ 缩略图永远写不进去 → 界面显示破损图标。

### 5.3 建卡只有一条路：`attachFile`（带去重守卫）

合并方向**按身份，不按先后**：

```js
if (existing.referenced === true && entry.referenced === false) {
  // 保留上传卡（信息更全），引用卡退出并把 id 重定向过来
}
```

**为什么按身份**：建卡顺序是 `syncReferencedCards`（每 200ms 扫草稿）经常抢在
上传卡之前。按先后合并会保留引用卡——而引用卡的 `url` 是 `/api/file` 占位路由，
指向的内容此刻还是 0 字节 → `<img>` 解码失败 → **破损缩略图**。

`referenced: true` 的语义是「用户 `@` 引用的外部文件，**永远不删**」，
`requestRelease` / `pruneAttached` / `queueSweep` 三道闸门都认这个标记。

### 5.4 回收判据：不依赖 dsh 状态机

```
发送成功 → 消息渲染 → markSentPath 登记该路径（规范键）
手动删光 → 不产生新消息 → 路径从未登记

草稿清空时：
  1. 先摘卡片、保留文件 → queueSweep 记进 pendingSweepState
  2. CONFIRM_MS(3s) 后 runPendingSweep 判定：
       曾发送过 → 文件保留
       没发过   → 回收副本
```

**为什么不用 `phase`**：普通发送走 `SubmitMachine.beginDetached()`，`phase` 直接设成
`"plain"`。只有命令型消息（`/xxx`）才经过 `submitting`。0.18.0 / 0.18.1 两次栽在这里。

### 5.5 发送键接管：三条硬规则

1. **只有 `countUploading() > 0` 才接管**，归零立刻交还
2. **上传中不接管「停止生成」**（占位会打断用户中断生成）
3. **残留标记必须能被扫回**：`isPatchedSendButton` 的检查要排在
   `isSendLikeButton` **之前**

做法：官方子节点挪进 `.dfa-takeover-held`（隐藏不删），插入 `.dfa-takeover-visual` 放弧线；
交还时原样放回。**不是叠一层，是真接管。**

```css
/* 弧线而非缺口圆环：圆周 31.42，弧占 30% */
stroke-dasharray: 9.4 22
```

### 5.6 tick：订阅优先，轮询兜底

```
1. 先尝试 bridge.shell.state.subscribe(tick)
2. shell 未就绪 → 120ms 重试，最多 25 次（≈3s）
3. 订阅成功 → 立即 clearInterval(timer)，避免双跑
4. 订阅始终失败 → 保留 200ms 轮询兜底
```

**`shell.state` 确实是带 `subscribe` 的 store**：
`createSnapshotStore(compose())` 返回 `{ getSnapshot, subscribe, update, set }`。

旧注释说「官方没有草稿订阅能力」是**错的**。它当年没生效的真正原因是
**挂载顺序**：`useEffect([])` 首次挂载时 `bridge.shell` 还是 null。

---

## 6. 本轮（0.29.0 → 0.29.5）改了什么

### 6.1 缺陷修复

| 缺陷 | 根因 | 修法 |
|---|---|---|
| **插件整体消失** | `z.number().int()` 不存在于 schemastery | 改 `.min(0)`，见 §2 |
| 日志刷屏（80% 是 `prune.enter`） | 用 1500ms 时间窗去重对付 200ms 轮询 | 改**状态签名去重**（`lastPruneSig`） |
| 一张图两张卡 / 破损缩略图 | 合并方向由「谁先建卡」决定 | 按**身份**判定，见 §5.3 |
| 叉掉卡片 chip 不同步、删空格后卡片"复活" | 卡片路径正斜杠、chip 反斜杠，精确比较对不上 | 改用 `canonicalPath` 比对 |
| 切换会话卡片消失 | 只按 `bridge.sessionId` 过滤，切会话瞬间是旧值 | 改「草稿是否仍引用该路径」 |
| `sending` 死参数（P2-8） | 0.18.x 用 phase 判发送的残留 | 已移除 |
| **中文紧邻 `@` 匹配失败** | 旧正则要求 `@` 前是行首或空白 | 改否定后行断言，见 §6.2 |

### 6.2 `scanRefTokens` 的边界（重要）

```js
// 旧（错）：要求 @ 前是行首或空白
const re = /(^|\s)(@"[^"\n]*"?|@[^\s]+)/gu

// 新（对）：@ 前不能是标识符字符
const re = /(?<![A-Za-z0-9_.+\-])(@"[^"\n]*"?|@[^\s]+)/gu
```

这样 `a@b.com` 仍被排除（邮箱不是引用），而 `但有6张文件卡@C:/x` 能匹配。

**这正是历史 §7.2 `image-6.png` 被真删的同源缺陷。** 同类问题可能还在别的正则里。

### 6.3 路径统一：发送前接力

**目标**：模型收到绝对路径，减少「为找文件耗上下文」。

**做法：不动官方插入，只在交付前接力。**

所有发送路径最终汇聚到 `shell.deps.defaultSink(text, ...)`（官方源码里
`commitSend` 的 3 条分支全部走它）。在这里把正文里的相对 `@路径` 补成绝对。

```js
// src/06-image.js —— 必须在这两个位置
function rewriteRefsToAbsolute(text, sid)   // 模块作用域
function installAbsoluteSink(shell, sid)    // 幂等，标记在 shell.deps 上
```

只改看起来像工作区相对路径的 token；绝对路径 / 会话引用 / URL / `../` 一律原样。

> ⚠️ **这两个函数必须在模块作用域，不能插进 `FaBridge` 的 `useEffect` 里。**
> `test-client-loadable.mjs` 会检查它们的声明位置。

### 6.4 其他改动

| 项 | 改法 |
|---|---|
| 硬编码路由前缀（28 处） | 收敛为 `ROUTE_PREFIX` + `route()` |
| `stamp()` 用 UTC | 改**本地时区**（东八区 00–08 点会落到前一天目录） |
| 图片扩展名只 6 种 | 扩到浏览器可解码的 17 种（heic 例外） |
| `PASTE_TEXT_THRESHOLD` 写死 | 可配 `pasteTextThreshold`，**`0` 是合法值** |
| `VARIANT_LABELS` 只 3 键 | `variantLabel()`，未知变体回退可读名 |
| 文本卡片点击 | 改为**侧边栏打开**（与其他文件卡一致） |
| 「填入到输入框」点击区 | `align-self: flex-start`（否则被 column flex 拉满整行） |
| 侧边栏打不开 | **静默排队等待**（订阅优先、8s 超时、连点只开最后一张） |

---

## 7. 踩过的坑（历史，仍要遵守）

### 7.1 草稿清空 ≠ 可以删文件（三次数据丢失事故）

`occurrences` 变空有两种成因，语义相反：
**发送**（文件已被引用，不能删）vs **手动删光**（孤儿，应该删）。

任何基于 `phase` 的判据在普通发送路径上**必然失败**。

### 7.2 判据依赖脆弱正则 → 文件被真删

`@` 前是中文 → 匹配失败 → 路径没登记 → 判「从没发过」→ 真删。
**已在 0.29.5 修复**（见 §6.2），但**同类问题可能还在别的正则里**。

### 7.3 绝不能改 `aria-label` 标记发送键状态

下一轮扫描 `isSendLikeButton` 读 label 判断 → 认不出 → 永远走不到还原分支
→ 一直转圈。

### 7.4 `pointer-events:none` 挡不住回车

必须由 `onKeyDownCap`（capture 阶段）独立拦截：
- 只拦 `Enter`/`NumpadEnter` 且无修饰键（`Shift+Enter` 是换行，放行）
- `isComposing === true` 时放行（中文输入法选词的回车）
- 只在 `[data-composer-card]` 内生效

### 7.5 失效标记的缓存必须会过期

`probedAt`（Map 存时间戳）+ 两级 TTL：存在 60s、**失效 5s 重验**。

永久缓存会导致：文件被删 → 缓存 missing → 重新上传同名文件 → 永远显示"已失效"。

### 7.6 打开文件的两层坑

API 名对 ≠ 语义对。

```js
// ❌ 不存在
ctx.remote.path.open(...)

// ❌ 语义错：这是"系统默认程序"，点 html 会弹外部 Edge
ctx.remote.session.openWorkspacePath({ path })

// ✅ 侧边栏预览（用户说"打开这个文件"时默认指这个）
ctx.sidebarRight.openResource(fileAddressFor(sessionId, cwd, path))
```

地址格式 `dsh-resource://file/session/<sid>/<相对路径>`，三个易错点：
1. 工作区内绝对路径要收敛成相对
2. 按 `/` 分段 `encodeURIComponent`，**不能整串编码**
3. `%3A` 要还原成字面冒号（否则同一文件开出两个 tab）

`inject` 必须同时声明 `"remote"` 和 `"remote.session"`。

### 7.7 `setDraft` 会清空所有 Lexical 节点

写草稿一律走 `shell.insertText(text, span)`（`span` 用 `caretSpan()` 的 detect 坐标）。
`setDraft` 只在宿主没有 `insertText` 时兜底。

### 7.8 删除是真删除，不要用软删除逃避

回收的唯一目的是**释放空间**。曾改成"移到 `.trash`"，既不释放空间、
又给判定缺陷正名，被用户当场指出并撤销。

**出现误删要修判定逻辑，不是把删除改成移走。**

### 7.9 成功路径不要弹 toast

卡片出现/消失、文字进输入框本身就是反馈。只有「用户以为成了、实际没成」才说话。

### 7.10 其他

- `src/02-adapters.js` 是生成文件，改 `lib/icon-adapters.js`
- 构建脚本会剥离 `export` 关键字，产物里不能有
- 回收路由的路径前缀校验必须带分隔符（`base + sep`，防 `.dsh-file-attachment-evil` 绕过）
- 剪贴板截图的 `File.type` 常为空，必须回退到 `DataTransferItem.type` + 扩展名
- `readEntries` 每次最多返回 100 项，**必须循环读到空数组**
- `attachFile` 与 `attachReferencedPath` 各自 `++faSeq`，合并时记得登记 `aliasIds`
- **`items[i]` 配 `files[i]` 是脆弱假设**，按 `name` 配对，下标只作兜底
- **`appendChild` 的隐式移除不能依赖**，一律显式 `removeChild` + `appendChild`
- `z.number().int()` 会让插件整体消失（见 §2）

---

## 8. 测试与构建

### 8.1 命令

```sh
cd ~/.dsh/plugins/dsh-file-attachment-local-fixed

# 改完 src/ 任意模块后重建（必须）
npm run build          # 等价 node tools/build-client.mjs

# 18 套回归测试（全部应通过）
npm test

# 门禁：build + test，退出码可信（CI 跑的就是这条）
npm run gate
```

无 npm 时的手工等价写法：

```sh
node tools/build-client.mjs
for t in tools/test-*.mjs; do node "$t"; done
```

Windows PowerShell 下等价写法：

```powershell
Get-ChildItem tools/test-*.mjs | ForEach-Object { node $_.FullName }
```

### 8.2 十六套测试各抓什么（0.29.5 之后合并过一轮）

| 套件 | 抓什么 |
|---|---|
| `test-host-schema` | **schema 能否被真实 schemastery 求值** |
| `test-host-import` | **整个 `lib/index.js` 能否 import** |
| `test-client-loadable` | 整份 client.js 求值 + factory 跑通 + **函数作用域位置** |
| `test-installed-artifact` | **对已安装产物**做上述验证 + 哈希一致 |
| `test-absolute-relay` | 相对路径 → 绝对；例外（绝对/URL/会话/`../`）原样放行 |
| `test-subscription-switch` | 订阅优先 / 轮询兜底 / **不双跑** |
| `test-card-identity` | 双卡去重 / 合并方向 / size 回填 / chip 叉删同步 / 切会话可见性（原 `test-card-dedupe` + `test-chip-remove-sync` + `test-session-switch-visible` 三合一，30 项） |
| `test-action-hitbox` | 「填入」点击区不被 column flex 拉伸 |
| `test-sidebar-open` | 资源地址构造（对照 asar 内官方 `parseFileAddress`）+ 打开分支 + **排队状态机**（原 `test-open-in-sidebar` + `test-sidebar-queue` 二合一，30 项） |
| `test-text-name` | 粘贴文本命名 |
| `test-host-dedupe` | 宿主落盘/去重/占位/回收/并发 |
| `test-card-lifecycle` | 卡片生命周期/延迟清扫/ prune 去重 |
| `test-send-button` | 发送键接管/回车拦截/真接管结构 |
| `test-config-normalize` | 配置归一化全家（`cleanName`/`decodeBase64`/`normalize*`/`readConfig`/`writeConfig` 落盘回读一致、损坏 JSON 回退），15 项 |
| `test-reference-boundary` | 引用边界/目录探测/下标错位 |
| `test-audit-pipeline` | 日志链路端到端：宿主 `audit` 落盘 / 开关矩阵 / 关闭时空操作且失败不抛 / 客户端攒批去重与上限 / 上报归一 / 埋点契约，36 项 |
| `test-vision-gate` | 能力门控三态判定 / deny 集合 / 路由优先级（sel > header > options）/ disposer 幂等 / 过期结果丢弃 / `dispose` 释放 / 三条降级路径，24 项 |
| `test-trust-fence` | 路由信任围栏：loopback 主机三种写法 / 非 loopback 拒绝（含 DNS rebinding）/ Origin 同源判定 / **无 Origin 放行** / 解析失败与健壮性，17 项 |

**公共加载器 `tools/harness-client.mjs`**：`lib/client.js` 是拼接产物、无法 import，
旧做法是每个测试各自复制一份「React 桩 + ModuleLoader 桩 + 全局参数 + 探针」，
改一处要同步 N 处，且其中两套干脆在测试里复刻了被测逻辑（见 8.3 第 6 条）。
现在统一由 `loadProbe()` / `makeShell()` / `makeReact()` 提供，探针只暴露产物里
**确实存在**的标识符，产物一旦改名就加载失败（诚实的红）而不是静默跳过。

### 8.2b 审查项 ↔ 测试对照（issue #2 的清单逐条核）

这一节回答"哪些审查结论有测试兜着、哪些没有"。**没有的一律照实写"未覆盖"，
不许用测试名冒充覆盖，也不许拿未验证的假设反过来推翻已验证的设计。**

- **P0-1 路由缺信任围栏** —— **已修复并覆盖**（`test-trust-fence`，17 项）。
  2026-12-11 从 asar 源码取证：`dsh-host-webserver` **不做任何鉴权**，只有路由表 +
  `host` 配置校验（强制具体地址、拒绝通配，因此只绑 loopback）。
  **结论：围栏必须插件自己做。** 因只绑 loopback，定级为**加固项**而非高危缺口。
  实现（用户选定「宽松」策略）：
  - `checkTrust(req)` 在 handler 首行执行，**早于** body 解析与路径解析
  - Host 必须是 loopback 字面量（`127.0.0.1` / `localhost` / `[::1]`）→ 防 DNS rebinding
  - 若带 Origin，必须与 Host 同源（含端口）；跨站一律 403
  - **无 Origin 的请求放行** —— curl / 测试 / 桌面客户端不是跨站场景，拦了只会增加调试难度
  - 未做 Content-Type 校验（宽松策略的取舍，见 ADR-0008）
- **P0-2 `/release` 删除边界** —— **已修复并覆盖**（`test-host-dedupe` 4 项）。
  词法前缀校验之外增加双端 `realpath` 比对；符号链接/junction 指向目录外则拒删。
  用真实 junction 复现逃逸，无权限环境自动 SKIP。
- **P1-1 缓存无界** —— **部分修复**。`saveIndex` 死条目已加按需清扫（`sweepIndex` +
  `maybeSweepIndex`，5 分钟节流，3 项测试）。核实后确认 `themeBodyCache`（受 catalog
  白名单约束，最多 3 个主题）与 `reserveChains`（按日期目录作键）**不是泄漏**，不改。
- **P1-2 会话状态 Map 只增不销毁 / P1-3 无全局并发上限** —— 未覆盖。
  需要长时间/大样本才能观测，属"改完才有意义断言"的类型。
  （P1-2 已核实 `agent/disposed` 会调 `gate.dispose`，但"所有会话结束路径都稳定触发"仍未核实。）
- **P1 部分间接覆盖**：`saveIndex` 级联回收已由 `test-host-dedupe`
  （release 之后索引不再指向该路径）覆盖。
- **P2-4 配置写无原子写（无 tmp+rename）** —— 部分覆盖。`test-config-normalize`
  只断言"写入后读回一致"，**没有**断言原子性；原子性要等修复时再补。
- **P2-1 空 catch 吞错（05 16 处 / 06 30 处 / 08 18 处）** —— 未覆盖，也**不适合**
  用测试断言：这是"该记日志还是该静默"的语义分级问题，不是行为问题。
  落地方式是修复时逐处加分级 + 审计埋点，再由 `test-audit-pipeline` 覆盖埋点契约。
- **P2-2 宿主 API 调用散落、降级全静默** —— 未覆盖。属结构重构，改完才有
  可断言的对象（capability 层统一出口），现在写测试只会把散落现状固化下来。
- **P2-3 已知抽象债**（`syncReferencedCards` 反推、shadow 官方渲染器、
  三处"还有没有人用"、`knownRefSize` 声明顺序） —— 未覆盖。前两项要动本体；
  `knownRefSize` 的顺序依赖已由 `test-reference-boundary` 间接兜住（漏声明会红）。
- **P3-1 主题包 3.8MB 打进包目录 / P3-2 大目录批量 `/stat` 节流** —— 未覆盖。
  属体积与流量优化，需要真实会话采样才有意义。
- **P3-3 死代码**（`refCounts`、`uploadBusy`、注释掉的版本路由） —— 无测试也无所谓，
  删除属安全操作，但本轮"不改本体"，留待下一轮。
- **P2-5 schemastery 方法链守闸** —— 已覆盖（`test-host-schema`）。
- **P3-5 测试缺口**中已补上的两项：配置损坏恢复（`test-config-normalize`
  的损坏 JSON 回退默认）、路由拒绝路径（405/400/路径越界，部分由
  `test-host-dedupe` 覆盖；`test-audit-pipeline` 补了 `/audit` 的开关分支）。
- **`createVisionGate` 能力门控** —— **已覆盖**（`test-vision-gate`，24 项）。
  三态判定（vision/text/unknown）、deny 集合、路由优先级、disposer 幂等、
  过期结果丢弃、`dispose` 释放，以及三条降级路径（`tools.restrict` 缺失/抛错、
  `requestHeader` 抛错）都有断言。做过 **6 组变异对照**，每组都精确转红：

  | 变异 | 转红项数 |
  |---|---|
  | 缺失 `inputModalities` 判成 `text` 而非 `unknown` | 3 |
  | vision / text 的 deny 集合对调 | 8 |
  | 去掉 `sel` 优先级（只用 `agent.options`） | 2 |
  | 去掉幂等守卫（每次评估都 `restrict`） | 1 |
  | 去掉过期结果丢弃（`seq` 检查） | 1 |
  | `dispose` 不释放 disposer | 1 |

- **仍未覆盖的可测点**：已无"纯空白且不动本体"的区域。
  剩下的未覆盖项都需要先改实现才有可断言的对象（见上面 P1-1/P1-2/P1-3/P2-1/P2-2 各条）。

### 8.3 测试写法约定（血泪）

1. **不要断言源码文本**。改个变量名就假红，改坏逻辑却可能假绿。
   一律"真调用一遍，看结果"。
2. **加测试后必须做对照实验**：把修复还原成旧写法，确认测试**转红**。
   本轮多次出现"测试全绿但 bug 仍在"，都是测试绑定了错误实现。
3. **桩必须够真实**：
   - `appendChild` 要真维护 `children`
   - `setTimeout` 桩**不能立即执行**（否则测不到攒批去重）
   - `createElementNS` 要有 `getAttribute`
4. **注意测试间污染**：`statInFlight` / `probedAt` 这类模块级状态要显式复位。
5. **断言条件要写严**：本轮踩过 `ok('有X或不是Y', hasX || !isY)` ——
   删掉 X 条件照样通过（假绿）。改成"必须显式声明且值正确"才有效。
6. **不要把被测逻辑在测试里再实现一遍**（新增，本轮最大的假绿来源）。
   典型病例：旧 `test-sidebar-queue` 在测试文件里重写了 `queueOpen` /
   `flushPendingOpen` / `openPathInSidebar` 整套排队机，然后测那份副本 ——
   实现删了它照样全绿。正解是用 `harness-client.mjs` 的探针驱动真实闭包。
7. **对照实现必须"加载失败就报红"**（新增）。旧 `test-open-in-sidebar` 把
   asar 路径写死成 `D:/dsh/...`（真实在 `D:/Program Files/dsh/...`），
   `loadOfficialParser()` 一直返回 null，8 条地址用例悄悄降级成
   `startsWith` 形状校验 —— 编码改坏也全绿。现在把"对照基准已加载"
   本身也做成一条断言（要跳过须显式 `DFA_SKIP_ASAR=1`）。
8. **打桩回显不算断言**（新增）。旧用例断言 `calls.system[0].action === 'open'`，
   但那是桩自己记下的入参；真实实现首调用是 `{ path }`（action 缺省即 open）。
   断言应该对齐**宿主契约**，不是对齐自己的桩。


### 8.4 打包安装

```sh
npm pack                                    # 版本号必须递增，否则 pnpm 跳过重装
mv dsh-file-attachment-local-fixed-<ver>.tgz ~/.dsh/plugins/pkg/
# 改 profiles/desktop/package.json 的 file: 指向新 tgz
cd ~/.dsh/profiles/desktop && pnpm install
# 安装后必须重启桌面端
```

**验证安装一致性**：`node tools/test-installed-artifact.mjs`
（比对仓库 `lib/*.js` 与 `profiles/desktop/node_modules/.../lib/*.js` 的 md5）

---

## 9. 配置与调试

### 9.1 审计日志

默认关闭，两种打开方式：

```jsonc
// ~/.dsh/file-attachment.json
"auditLog": true          // 持久开关
```
```sh
export DSH_FILE_ATTACHMENT_AUDIT=1   # 临时排查，优先级更高
```

客户端用 `ca(action, data, dedupeKey)` 攒批，800ms 后 POST 到 `/audit`，宿主写进同一份日志。

**埋点全表**：

| 事件 | 位置 | 抓什么 |
|---|---|---|
| `card.attach` | 05 | 上传建卡 |
| `card.attach-ref` | 05 | 引用建卡（含 canonical 形态） |
| `card.merge-upload` / `card.merge-ref-into-upload` | 05 | 合并（keptId/droppedId） |
| `prune.enter` | 05 | **状态签名变化时才记** |
| `sweep.queue` / `sweep.keep-sent` / `sweep.release` | 08 | 待删队列与最终判决 |
| `release.request` / `release.skip-external` | 05 | 真删除 + 被哪道闸门拦下 |
| `send.apply` | 08 | 发送键接管 |

**排查用法**：按时间对齐现象。`prune.enter` 里看不到路径（只给 liveCount 与卡片名），
要看路径请查 `sweep.*` 与 `card.*`。

**实测状态（2026-12-11 核）**：功能是**通的**。真实日志
`C:\Users\user\.dsh\file-attachment-audit.log` 已有 2597 行 / 1.09 MB，
条目结构为 `{t, seq, action, c}`，`client.card.attach`、`release.unlink`、
`client.sweep.queue`、`client.release.request`、`client.sweep.release` 均可正常落盘，
`seq` 连续递增。`test-audit-pipeline`（36 项）覆盖了开关矩阵、关闭时空操作、
写入失败不抛、客户端攒批去重与上限、上报归一。

**但是审计本身有两条待偿的债（本轮不改，记录下来）**：

1. **单条记录过大**：`release.request` / `release.unlink` 会把整条 `stack`（含
   几十个插件的 dsh-app URL 拼接）写进日志，单行可达数 KB。这就是 2597 行就
   1 MB 的原因。建议只保留 `文件:行:列` 的前 3 帧。
2. **没有轮转/上限**：日志只追加不裁剪，长期会无界增长。建议按大小滚档
   （如 5 MB × 3）或启动时截断保留末 N 行。

### 9.2 其他配置项

`~/.dsh/file-attachment.json`：

```jsonc
iconTheme      // material | vscode | seti
iconVariant    // default | light | highContrast
attachMode     // zero-copy | copy
pasteTextThreshold  // 粘贴转卡片的字符数，0 = 永不转
bindings       // 扩展名/文件名 → 图标
vlm            // 多模态识别参数
auditLog       // 审计开关
```

附件落盘：`<工作区>/.dsh-file-attachment/<日期>/<文件名>`
占位期间有同名 `.dfa-pending` 标记。

### 9.3 读 dsh 源码（**别猜 API**）

asar 路径：`D:/Program Files/dsh/resources/app.asar`（182 MB）

```js
const fs = require('fs')
const b = fs.readFileSync('D:/Program Files/dsh/resources/app.asar')
const pickleSize = b.readUInt32LE(4)
const jsonLen = b.readUInt32LE(12)          // ⚠️ 不是从 8 开始读
const json = JSON.parse(b.slice(16, 16 + jsonLen).toString('utf8'))
const dataStart = 16 + jsonLen
// 递归 json.files 找到目标 → 读 dataStart + Number(f.offset) .. + f.size
// ⚠️ f.offset 是**字符串**，必须 Number()，否则会拼成字符串
```

**图表很复杂（含 1.7 万条 locale），必须用脚本抽取，不要肉眼找或整段打印。**

关键包：

| 包 | 用途 |
|---|---|
| `dsh-client-ui-conversation` | 输入机 shell、occurrences 投影、草稿状态 |
| `dsh-client-ui-chat` | 聊天区渲染、`openFile`、ChatNode 槽 |
| `dsh-client-ui-reference` | 官方 `@` 补全（文件/文件夹/对话） |
| `dsh-client-ui-input-trigger` | `@` 触发管线、`serializeReference` |
| `dsh-client-ui-attachment` | 官方附件卡样式（本插件复刻它） |
| `dsh-client-ui-open-in-app` | 用系统程序打开文件 |
| `dsh-file-reference` / `dsh-file-reference-local` | `@` 索引（**插的是工作区相对路径**） |
| `dsh-client-modules` | 客户端模块加载器（`__ModuleLoader__`） |

### 9.4 已核实的宿主 API 契约

**输入机 shell**（`conversation.input.for(actx)` 返回）：

```js
shell.snapshot            // { draft, draftRev, phase, occurrences }
shell.state               // createSnapshotStore(...)，**有 subscribe/getSnapshot**
shell.insertText(text, span)       // span.draftRev 不匹配则返回 false
shell.insertReference(ref, span)
shell.setDraft(text)               // ⚠ 清空所有 Lexical 节点，仅兜底
shell.caretSpan()
shell.deps.defaultSink(text, attachmentIds, mode, signal)  // 发送汇聚点
```

**occurrence 结构**：

```js
{ source, ref, offset, length, label, clipboardText, appearance?, invalid? }
// appearance: 'file' | 'folder' | 'session'
// ref 形如 "@C:/a/b.md" 或 "@[标签](dsh-session:...)"
```

**官方 `@` 引用的序列化是恒等映射**：

```js
codec: { clipboardText: (ref) => ref, serialize: (ref) => Promise.resolve(ref) }
```

即**模型收到的就是 chip 的 `ref` 原文**。这是 0.29.x 做「绝对路径接力」的依据。

**草稿校验有硬规则**：

```js
reference.length === reference.clipboardText.length   // 否则整份草稿非法
draft.text.slice(offset, end) === clipboardText       // 否则同样非法
```

---

## 10. 下一步：文件夹支持（设计已定，未实现）

### 10.1 设计文档在哪

**权威文档在仓库内：[`docs/design/底座接口设计.md`](docs/design/底座接口设计.md)（922 行，24 节）。**

> 同目录还有：
> - [`docs/design/文件夹支持-临时设计.md`](docs/design/文件夹支持-临时设计.md)（早期草案，部分已被覆盖）
> - [`docs/design/第二排勾选框布局-草图.md`](docs/design/第二排勾选框布局-草图.md)（布局示意图说明）
> - [`docs/design/系统性审查报告.md`](docs/design/系统性审查报告.md)（718 行，结构性问题清单）
> - [`docs/design/stills/`](docs/design/stills/)（布局示意图 SVG）

### 10.2 已定的核心结论

**地基原则（用户明确）**：
- 对外只有两个消费者：**用户看 UI、模型看文本**，中间实现可自由改造
- 对齐的是**信息**不是数据：只要求用户想传的集合 == 模型理解的集合

**架构**：单一事实来源 `selection` + 两个派生投影（用户投影 / 模型投影）

**索引引擎**：内置 `dsh-locator` 的 `indexd.exe`（**已实测可用**）

```
package/bin/win32-x64/indexd.exe  4.6MB   只取 Windows
spawn(indexd, ['serve','--state',<私有目录>,'--root',<工作区>,'--memory-limit-mb','512'])
协议：NDJSON  {"id":1,"method":"search","params":{...}} → {"id":1,"result":{...}}
事件：{"event":"ready"|"stats"|"scan"|"warning"|"error","params":{...}}
```

**四个必须照抄的坑**：

1. 启动要等 `ready` 事件，不能 spawn 后立刻发请求
2. **Windows 会锁定运行中的 exe** → 先复制到 `stateDir/engine/<version>/` 再启动
3. `--memory-limit-mb` 必须传（物理内存 1/4，夹在 384–1024）
4. 请求要带超时

**布局（已用示意图确认）**：

- 第二排勾选框在**卡片右侧独立 20px 列**（图片卡 64→84px，文件卡 240→260px）
- 未选态：勾选框空 + **整体变暗 0.5**，**不要**删除线和"不选"文字
- 第二排**没有 ×**（只有勾选框）；第一排保持 ×=移除

**其余已定**：
- 平台锁定 Windows，macOS/Linux 明确不支持
- 索引根渐进扩展：L0 工作区 → L1 拖入父目录 → L2 邻近 → L3 手动，**永不自动扫主目录**
- 持久化收拢到 `~/.dsh/plugin-data/dsh-file-attachment-local-fixed/`
- 更新检测：**发送时必做一次**，`更新 ⟳` 常驻
- 重试上限 4 次（立即 → +2s → +5s → +15s），超出判失效
- 文件被修改：重新落盘替换，**保持选中**
- 总量上限 100 个文件（按文件数计，整批拒收）
- 「不选」状态持久化，重新上传时按路径恢复

### 10.3 尚未实现的待办

| # | 事项 |
|---|---|
| 1 | 底座：`setEntryPaths` 统一入口、双路径（`sourcePath` + `copyPath`）、闸门 |
| 2 | 接入 indexd 子进程（宿主侧，浏览器没有 `child_process`） |
| 3 | 索引根渐进扩展 |
| 4 | 文件夹卡与第二排渲染 |
| 5 | 模型投影换表达（`@C:/deep/src/{a,b,c}`，估省 65% token） |
| 6 | chip 可点击性与投影**解耦**（聊天区别反解析模型文本） |
| 7 | 「更新 ⟳」常驻 + 失效变「重试 ⟳」 |
| 8 | 智能寻回（indexd 按文件名搜） |

> **注意：文件夹能力目前是「零代码」状态。**
> 2026-12-11 已核实：`grep -rn "setEntryPaths\|sourcePath\|copyPath\|indexd\|kind:'folder'\|included" src/ lib/`
> 只命中注释与无关匹配，**没有任何实现**。不要以为有半成品可接着改。
>
> 另外注意设计文档 §2 讲"零拷贝 vs 复制"时用的是旧语境；
> **B1 已明确"没有零拷贝模式，永远复制"**，但 `src/` 里 `attachMode` 的
> `zero-copy | copy` 开关仍在（`03-state.js:92`、`04-native-attach.js:121`），
> 两者存在**语义冲突**，实现底座时必须先统一（见 `docs/adr/ADR-0004`）。

---

## 11. 长期计划（**不要丢**）

> 用户特别提醒：这些是长期项，别在做文件夹时忘掉。

### 11.1 Markdown 能力

调研报告在仓库内：
- [`docs/design/markdown库选型报告.md`](docs/design/markdown库选型报告.md)（28 KB）
- [`docs/design/markdown调研报告.md`](docs/design/markdown调研报告.md)（5 KB）

**尚未实施。** 当前聊天区渲染是插件手工 `react.createElement` 拼的，不支持 Markdown。

### 11.2 未动的结构性债

完整报告：[`docs/design/系统性审查报告.md`](docs/design/系统性审查报告.md)（718 行）

| 编号 | 内容 | 位置 |
|---|---|---|
| **P1-5** | `syncReferencedCards` 从草稿反推附件，抽象错误 | `08-icons.js:662` |
| **P1-6** | 官方渲染器被整体 shadow，插件重写 `@` 语法 | `11-apply.js:83` |
| **P1-7** | 三处各判一次「还有没有人用」 | `05-intake.js` |
| **P2-11** | `catch { /* 忽略 */ }` 遍地（05 有 7、06 有 11、08 有 10） | 全库 |
| P2-9 | `knownRefSize` 依赖跨文件声明顺序 | 已部分缓解 |
| P2-10 | 宿主 API 调用散落，无契约层 | 降级全静默 |
| P3-13 | `uploadBusy` 是无效防护 | `04-native-attach.js:11` |
| P3-15 | 宿主 `refCounts` 死代码（6 处） | `lib/index.js` |
| P3-16 | 主题包 3.9MB 打进构建目录 | `themes/` |

### 11.3 其他

- 视频 / 音频播放（官方渲染器清单里没有）
- 上传队列 + 暂停（现在串行等待，没有可暂停的中间态）
- 零拷贝原文件被移动后自动重定位（索引可解决）

---

## 12. 已废弃的设计（不要再做）

| 项 | 原因 |
|---|---|
| 软删除到 `.trash` | 既不释放空间，又给缺陷正名 |
| `.dfa-cancelled` 磁盘墓碑 | 在用户工作区留不可读文件 |
| 用 `phase` 判断是否发送 | 普通发送恒为 `plain` |
| 改 `aria-label` 标记上传态 | 下一轮认不出按钮 |
| 永久缓存失效标记 | 文件恢复后仍显示"已失效" |
| `ctx.remote.path.open` | 该命名空间不存在 |
| 用 `openWorkspacePath` 当"点击打开" | 那是系统默认程序 |
| 只加属性 + CSS `::after` 做发送键接管 | 是叠一层不是接管 |
| `btn.innerHTML=''` 做接管 | 抹掉官方内容，还原不回 |
| 快照 HTML 回填还原 | 上传期间官方已换图标 |
| 字符串精确比较判路径相同 | 四种写法都得归一 |
| `sentPaths` 存原始字符串 | 存取形态不一致就误删 |
| `if (statInFlight) return` 丢请求 | size 永远补不上 |
| 用文本正则反推附件路径 | 中文紧邻 `@` 就丢 |
| `items[i]` 配 `files[i]` | 下标会错位 |
| 依赖 `appendChild` 的隐式移除 | 不同环境行为不一致 |
| **`z.number().int()`** | **schemastery 没有这方法，整个插件会挂** |
| **发送目录路径代替文件集合** | 用户去掉的文件仍会被模型读到 |
| 第二排用删除线+文字表达"不选" | 有了勾选框后是三重重复 |

---

## 13. 提交规矩（用户要求）

- **每过一个大版本才提交 git，且需用户同意**
- 治理类改动（文档、CI、元数据）**可以分阶段提交**（2026-12-11 用户确认）
- 写 HANDOFF 也要用户授意 —— 只在他主动要求时写
- 不要自作主张 `--force` 推共享分支

---

## 14. 开工检查清单

接手后第一天，按顺序做这几件事：

1. **跑测试确认基线**
   ```sh
   cd ~/.dsh/plugins/dsh-file-attachment-local-fixed
   npm run gate        # 应 18 套全绿
   ```

2. **确认仓库状态**
   ```sh
   git status -sb     # 应干净且与 origin 同步
   git log --oneline -3
   ```

3. **确认已安装版本**
   ```sh
   node -e "console.log(require('C:/Users/user/.dsh/profiles/desktop/node_modules/dsh-file-attachment-local-fixed/package.json').version)"
   node tools/test-installed-artifact.mjs
   ```

4. **读文档**
   - `docs/README.md`（总索引）
   - `docs/adr/`（**为什么**这么设计，一条一个决策）
   - 如果要做文件夹：`docs/design/底座接口设计.md`

5. **改代码前自问**（§2 和 §3 的教训）：
   - 这个改动会让**整份 client.js 加载失败**吗？跑 `test-client-loadable`
   - 这个改动会让**宿主 import 失败**吗？跑 `test-host-import`
   - 我加的 schema 用的是 schemastery，**方法存在吗**？
   - 我按路径比对的地方，**走 `canonicalPath` 了吗**？
   - 我写的测试，**对照实验能转红吗**？

---

## 15. 最后：三条最重要的教训

1. **验证要打在真实产物上，不是打在推理上。**
   本轮两次栽跟头（schema 事故、错误的作用域判断）都是因为"看起来对"就下了结论。

2. **测试全绿不等于功能正常。**
   八套测试全绿 + 语法通过，仍然可以是插件整体消失。
   必须有"整份加载"这一层测试。

3. **用户说得对的时候要认，并且立刻改。**
   他的直觉（图片特殊、chip 多不是问题）多次比我的分析更准。
   他说「你以为是问题所在，但实际可能只是表面」——这是对的。
