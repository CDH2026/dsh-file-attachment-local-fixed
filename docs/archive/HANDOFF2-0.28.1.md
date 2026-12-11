# 接手文档 2（HANDOFF2）

> 给下一个 agent。只写「现在是什么样」「为什么这么改」「还剩什么」。
> **最后更新：2026-12-07，版本 0.28.1**，分支 `experiment/polling-to-subscription`
>
> **不要基于旧的 `HANDOFF.md` 改**——那份停在 0.22.1，描述的机制已被本轮的
> 结构性改造覆盖（路径规范化、单卡去重、发送键真接管、日志双通道）。
> 旧文档仍有价值的部分是 §6「踩过的坑」里的历史事故，但**判据与实现都已变**，
> 读它时必须对照本文。

---

## 1. 这是什么

`dsh-file-attachment-local-fixed` —— DeepSeek Harness 的文件附件插件。
基于上游 `@wszhoho/dsh-file-attachment` 0.6.2，修掉两处上游缺陷后大幅扩展。

**仓库**：`git@github.com:CDH2026/dsh-file-attachment-local-fixed.git`
**本地源码**：`C:\Users\user\.dsh\plugins\dsh-file-attachment-local-fixed`
**已装到**：`~/.dsh/profiles/desktop`（profile 名 `desktop`）
**打包件目录**：`~/.dsh/plugins/pkg/`
**调试日志**：`~/.dsh/file-attachment-audit.log`
**dsh 应用包**：`D:/dsh/resources/app.asar`（读法见 §9）
**当前工作区**：`C:\Users\user\.dsh\dsh-temptask\2026-12-05-13-15-17`

---

## 2. 本轮（0.23 → 0.28.1）到底改了什么

这一轮不是打补丁，是**四次结构性改造**。按时间顺序：

| 版本 | 改动 | 触发原因 |
| --- | --- | --- |
| 0.23.0 | chip / 文件卡点击改为**侧边栏预览** | 点 html 弹外部 Edge |
| 0.25.0 | 客户端审计通道（`/audit` 路由 + 批量上报） | 三次 bug 查不清因为没有客户端日志 |
| 0.26–0.28 | 发送键**真接管**（三次迭代才对） | 对话中按钮被改坏 |
| 0.27.0 | `canonicalPath()` + 附件表**双索引** + 卡去重 | 一张图两张卡 |
| 0.27.1 | size 回填**双频道通知** | 大小要等一会才出现 |
| 0.28.0 | 合并后 **id 别名重定向** | 图片显示破损缩略图 |
| 0.28.1 | 目录识别（名字配对 + 宿主 `dirs` 兜底） | Ctrl+C 文件夹变 0 字节孤儿 |

---

## 3. 客户端模块地图（src/，按文件名顺序拼接）

| 文件 | 行数 | 职责 | 风险 |
| --- | --- | --- | --- |
| `00-platform.js` | 47 | `isDesktop()` / `hostPathOf()` | 低 |
| `00-text-name.js` | 125 | 粘贴文本命名 | 低 |
| `01-themes.js` | 66 | 主题加载 | 低 |
| `02-adapters.js` | 204 | **自动生成**，勿手改 | — |
| `03-state.js` | 65 | 共享状态、`inject` 声明、阈值 | **中**（inject 错则整体失效） |
| `04-native-attach.js` | 165 | 劫持原生 📎 | 中 |
| `05-intake.js` | 807 | **卡片登记/回收/路径规范化/审计埋点** | **最高** |
| `06-image.js` | 1015 | 上传主流程 `runBatch`、粘贴、拖放、目录展开 | **最高** |
| `07-attachment-ui.js` | 77 | CSS（含发送键接管样式） | 低 |
| `08-icons.js` | 985 | 附件条、发送键接管、延迟清扫 | **高** |
| `09-chat-render.js` | 849 | 聊天区渲染、chip、失效探测、目录探测 | **高** |
| `10-settings.js` | 259 | 设置页 | 低 |
| `11-apply.js` | 165 | 生命周期入口、槽位注册 | 中 |

产物 `lib/client.js` ≈ 237 KB。客户端模块系统**只能加载一个 `client.js`**，
无法 import 同包兄弟文件 —— 所以 `src/` 只是可维护性拆分，运行时是**一个巨大闭包**，
所有函数共享同一作用域（`let faSeq` 被 4 个文件共用就是这原因）。

---

## 4. 核心机制（改之前必须读懂）

### 4.1 路径规范化 —— 一切身份的基准

**`canonicalPath(p)`**（`05-intake.js:109`）是整个 0.27+ 改造的地基。

同一文件至少有四种写法，以前用字符串精确比较去重，任一处不同就判成两个文件：

```
C:\ws\a.png      宿主返回的反斜杠绝对路径
C:/ws/a.png      正斜杠
a.png            官方 @ 补全插入的工作区相对路径
C:\ws\a.png      盘符小写
```

规范化只做**不改变指向**的变换：反斜杠→正斜杠、去 `./`、折叠分隔符、
盘符大写、去尾斜杠。**不做** `realpath`（要同步 IO 且文件不存在会失败）。
相对路径与绝对路径**不合并**（语义不同，相对路径要会话根才能解析）。

**任何新增的"按路径查卡/比对"逻辑，都必须走 `canonicalPath`。**
这是本轮最容易被后来者破坏的约定。

### 4.2 附件表双索引

```
attached        Map<cardId, entry>            按 id
attachedByKey   Map<`${sid}\0${canonical}`, cardId>   按路径（O(1) 去重）
aliasIds        Map<旧id, 保留id>             合并后的悬空 id 重定向
```

`aliasIds` 解决的坑（0.28.0）：上传卡被合并掉之后，`fill` 完成时仍用**旧 id**
调用 `setEntryStatus(旧id, {url: base64})` —— 旧 id 已不在表里，回填静默落空，
缩略图永远写不进去，界面显示**破损图标**。
所以 `setEntryStatus` / `detachFile` 都必须先过 **`resolveId()`**。

### 4.3 建卡只有一条路：`attachFile`（带去重守卫）

`attachFile`（`05-intake.js:230`）在 0.27.0 补上了去重守卫。
在此之前只有 `attachReferencedPath` 有守卫，于是两条建卡路径顺序一对调
（`syncReferencedCards` 抢跑在上传建卡之前）就会建出两张卡 —— 日志实证
`fa3` 与 `fa4` 相隔 6ms，`total` 从 3 跳到 5。

**合并方向：以上传卡为准**，因为它的信息更全（url 是本地 base64 缩略图、
size 是真实字节数、status 有上传态）。合并时 `referenced` 降级为 `false`。

`referenced: true` 的语义是「用户 @ 引用的外部文件，**永远不删**」，
`requestRelease` / `pruneAttached` / `queueSweep` 三道闸门都认这个标记。

### 4.4 并发探测不能丢请求

`probeMissingRefs` 旧实现开头是 `if (statInFlight) return` —— **直接丢弃**。
以前只有聊天区渲染调用，频率低看不出问题；现在每次建卡都要探测拿 size，
一丢就等于 size 永远补不上。

现在：飞行中把路径攒进 `pendingProbe`，`.finally` 里继续发。
另有 `STAT_INFLIGHT_MAX_MS`(15s) 卡死自愈，防止某次 fetch 不 settle 永久堵住。

`force` 参数（建卡时传 `true`）绕过 TTL —— TTL 的本意是省掉"重复确认存在性"
的请求，而建卡补的是**已知缺失的 size**，目的不同。

### 4.5 size 回填必须通知两条频道

```
attachedListeners   输入框附件条 FaAttachments 订阅
statSubscribers     聊天区 chip 失效标记订阅
```

旧实现 size 回填只调 `emitMissingChange()`（聊天区频道），附件条收不到，
只能等下一次 `emitAttached` 顺带刷新 —— 用户看到的就是"大小过一会儿才蹦出来"。
**现在两个都调。**

### 4.6 发送键：真接管，且是临时的

这是本轮**返工三次**的地方，务必看清每一版为什么错：

| 版本 | 做法 | 错在哪 |
| --- | --- | --- |
| ≤0.25 | `btn.innerHTML=''` + 塞 spinner | 抹掉官方内容，官方换成「停止生成」后还原不回 |
| 0.26–0.27 | 只加 `data-dfa-uploading` 属性，CSS `::after` 画圈 | **不是接管，是叠一层**：官方箭头还在，视觉上箭头+圈重叠 |
| **0.28** | 官方子节点**挪进** `.dfa-takeover-held`（隐藏不删），插入 `.dfa-takeover-visual` 放弧线；交还时原样放回 | 正确 |

**弧线而非缺口圆环**：SVG `stroke-dasharray: 9.4 22`（圆周 31.42，弧占 30%）。
缺口圆环（`border-top-color`）视觉上仍是整圈细线，不是弧。

三条硬规则：
1. **只有 `countUploading() > 0` 才接管**，归零立刻交还
2. **上传中不接管「停止生成」**——那是另一套交互，占位会打断用户中断生成
3. **残留标记必须能被扫回**：`isPatchedSendButton` 的检查要排在
   `isSendLikeButton` **之前**，否则带着标记的「停止生成」按钮会被身份判定否掉，
   残留 `pointer-events:none` 永远清不掉

`isSendLikeButton` 的第一判据是**元素身份**（`sendBtnPatched.has(btn)`），
aria-label 只在"首次发现新按钮"时用。旧实现只靠 label，官方一换文案就认不出。

**教训**：`appendChild` 在真实 DOM 会隐式从原父节点移除，但**不能依赖这个隐式行为**。
本地代码一律显式 `removeChild` + `appendChild` —— 第一版依赖隐式语义，
在测试桩上直接死循环。

---

## 5. 宿主路由（lib/index.js，1394 行）

| 路由 | 作用 |
| --- | --- |
| `POST /save` | 一次性落盘（含内容去重） |
| `POST /reserve` | **占位**：建空文件 + `.dfa-pending` 标记，立刻返回路径 |
| `POST /fill` | 把内容写进占位，清标记、登记索引 |
| `POST /release` | **真删除**（unlink）+ 引用计数 + 取消墓碑（内存） |
| `POST /stat` | 批量探测：回 `present` / `missing` / `sizes` / **`dirs`** |
| `POST /audit` | **新增**：接收客户端事件，写进同一份日志 |
| `POST /pending` | 查询哪些占位尚未填充 |
| `GET/POST /config` | 读写 `~/.dsh/file-attachment.json` |
| `GET /theme[?id=]` | 下发图标主题 |
| `POST /describe` | VLM 识图 |
| `GET /audit?limit=N` | 读取审计日志 |

**`checkReferencePaths(baseRoot, paths)`**（`lib/index.js:437`）是 `/stat` 的实现，
已抽成独立函数以便测试直接驱动。它做三件事：解析相对路径、判存在、回大小与目录。

---

## 6. 踩过的坑（按事故严重程度）

### 6.1 草稿清空 ≠ 可以删文件（三次数据丢失事故）

`occurrences` 变空有两种成因，语义完全相反：
- **发送** → 文件已被消息引用，**绝不能删**
- **手动全选删除** → 文件成孤儿，**应该删**

**关键事实（读 dsh composer 源码确认）**：
> 普通发送走 `SubmitMachine.beginDetached()`，把 `phase` 直接设成 `"plain"`。
> 只有命令型消息（`/xxx`）才经过 `submitting` / `adjudicating`。
> 已发布快照只有 `draftRev / phase / occurrences / queue`，**没有任何"刚发送过"的标记**。

所以任何基于 `phase` 的判据在普通发送路径上**必然失败**（0.18.0、0.18.1 两次栽这里）。

**现行方案**：用「这条引用有没有在聊天区出现过」判定。
```
发送成功 → 消息渲染 → markSentPath 登记该路径
手动删光 → 不产生新消息 → 路径从未登记

草稿清空时：
  1. 先摘卡片、保留文件 → queueSweep 记进 pendingSweepState
  2. CONFIRM_MS(3s) 后 runPendingSweep 判定：
       曾发送过 → 文件保留
       没发过   → 回收副本
```

**但 0.27.0 修了这个判据的实现**：`sentPaths` 现在存**规范键**（`canonicalPath`），
不再存原始字符串。因为旧实现是"渲染时看到的形态"与"建卡时存的形态"各存一份、
字符串比对 —— 形态不一致就永久判错误删。

### 6.2 【已修】判据依赖一枚脆弱正则 → 文件被真删

这是 **image-6.png 消失事故**的根因，也是前任 HANDOFF 完全没记录的一条。

`markSentPath` 的唯一调用点是 `projectTextWithImages` 里的
`scanRefTokens(text)`，而那枚正则要求 **`@` 前是行首或空白**：

```
/(^|\s)(@"[^"\n]*"?|@[^\s]+)/gu
```

用户真实发出的消息是：`但有6张文件卡@C:\...\image-6.png` —— **中文紧邻 `@`**。
匹配失败 → 路径没登记 → 3 秒后判"从没发过" → **真删**。

实证（`test-reference-boundary.mjs` 有对应用例）：

| 正文形态 | 正则是否认出 |
| --- | --- |
| `看这个 @C:\...\image-6.png` | 认出 |
| `但有6张文件卡@C:\...\image-6.png` | **丢失** |
| `文件卡，@C:\...\image-6.png` | **丢失** |

**教训**：文件确实发出去了，是插件自己的正则没认出来。
「判据不依赖 dsh 内部状态机」这个方向是对的，但**用文本正则反推路径**是错的。

### 6.3 绝不能改 `aria-label` 来标记发送键状态

0.17.0 的"一直转圈"：把发送键的 `aria-label` 改成"正在上传"，
下一轮扫描用 `isSendLikeButton` 读 label 判断 → 认不出 → 永远走不到还原分支。

**规则**：
- 上传态只用 `data-dfa-uploading` 属性标记
- **绝不改 `aria-label`**
- `SEND_UPLOAD_MAX_MS`(120s) 超时强制还原 —— 宁可早还原，不可永久禁用
- `countUploading()===0` 时**无条件还原**，不做二次判断

### 6.4 `pointer-events:none` 挡不住回车

上传中禁用发送键的鼠标点击，但回车走输入机键盘提交，**不经过按钮**。
必须由 `onKeyDownCap`（capture 阶段）独立拦截：
- 只拦 `Enter`/`NumpadEnter` 且无修饰键（`Shift+Enter` 是换行，放行）
- `isComposing === true` 时放行（否则中文输入法选词的回车被吃掉）
- 只在 `[data-composer-card]` 内生效

### 6.5 失效标记的缓存必须会过期

0.20.0 之前用 `probedRefs`（Set）永久记住"探过了"。后果：
上一轮文件被删 → 缓存成 missing → 重新上传同名文件（路径相同）
→ 因为已探过，永远不再重探 → **文件明明存在却一直显示"已失效"**。

现在用 `probedAt`（Map 存时间戳）+ 两级 TTL：
- 存在的路径 60s 内不重复问
- **失效的路径 5s 后就重验**（让"恢复"立即可见）

### 6.6 打开文件踩了两层坑：API 名字错 ≠ 语义对

**第一层（0.22.0）**：写成 `ctx.remote.path.open(...)`，运行时 toast："remote.path 不可用"。
正确调用面在 session 作用域：
```js
ctx.remote.session.openWorkspacePath({ path, action? })  // → { ok }
ctx.remote.session.canOpenWorkspacePath()                // → { ok, value }
```
且 `inject` 必须同时声明 `"remote"` 和 `"remote.session"`。

**第二层（0.23.0）**：API 调对了，语义调错了。
`openWorkspacePath` 是「用**系统默认程序**打开」，点 `aaa.html` 弹出外部 Edge。

**用户说"打开这个文件"时，默认指的是侧边栏预览，不是外部程序。**
正确入口：
```js
ctx.sidebarRight.openResource(fileAddressFor(sessionId, cwd, path))
```
地址格式 `dsh-resource://file/session/<sid>/<相对路径>`，三个易错点：
1. 工作区内绝对路径要收敛成相对路径
2. 按 `/` 分段 `encodeURIComponent`，**不能整串编码**
3. `%3A` 要还原成字面冒号 —— 否则同一文件开出两个 tab

### 6.7 `setDraft` 会清空所有 Lexical 节点

写草稿一律走 `shell.insertText(text, span)`（span 用 `caretSpan()` 的 detect 坐标）。
`setDraft` 只在宿主没有 `insertText` 时兜底。移除引用走 `shell.insertText('', span)`。

### 6.8 删除是真删除，不要用软删除逃避

回收的唯一目的是**释放空间**。曾改成"移到 .trash"，既不释放空间、
又给判定缺陷正名，被用户当场指出并撤销。

**出现误删要修判定逻辑，不是把删除改成移走。**

### 6.9 成功路径不要弹 toast

卡片出现/消失、文字进输入框本身就是反馈。只有「用户以为成了、实际没成」才说话。

### 6.10 其他

- `src/02-adapters.js` 是生成文件，改 `lib/icon-adapters.js`
- 构建脚本会剥离 `export` 关键字，产物里不能有
- 回收路由的路径前缀校验必须带分隔符（`base + sep`，防 `.dsh-file-attachment-evil` 绕过）
- 剪贴板截图的 `File.type` 常为空，必须回退到 `DataTransferItem.type` + 扩展名兜底
- `readEntries` 每次最多返回 100 项，**必须循环读到空数组**
- `attachFile` 与 `attachReferencedPath` 各自 `++faSeq`，合并时记得登记 `aliasIds`
- **`items[i]` 配 `files[i]` 是脆弱假设**：`DataTransferItemList` 可能混入
  `text/plain` 等非文件项导致错位。现在按 `name` 配对，下标只作兜底。

---

## 7. 测试与构建

```sh
cd ~/.dsh/plugins/dsh-file-attachment-local-fixed

# 改完 src/ 任意模块后重建（必须）
node tools/build-client.mjs

# 八套回归测试（共 164 项）
node tools/test-text-name.mjs          # 9 项  粘贴文本命名
node tools/test-host-dedupe.mjs        # 18 项 宿主：落盘/去重/占位/回收/并发
node tools/test-card-lifecycle.mjs     # 21 项 客户端：卡片生命周期/延迟清扫
node tools/test-send-button.mjs        # 16 项 发送键接管/回车拦截/真接管结构
node tools/test-open-in-sidebar.mjs    # 18 项 chip/文件卡打开：地址构造+分支
node tools/test-reference-boundary.mjs # 42 项 引用边界/目录探测/下标错位
node tools/test-audit-pipeline.mjs     # 21 项 日志链路端到端
node tools/test-card-dedupe.mjs        # 19 项 双卡/路径归一/size/破损缩略图
```

**打包安装**（版本号必须递增，否则 pnpm 跳过重装）：
```sh
npm pack
mv dsh-file-attachment-local-fixed-<ver>.tgz ~/.dsh/plugins/pkg/
# 改 profiles/desktop/package.json 里的 file: 指向新 tgz
cd ~/.dsh/profiles/desktop && pnpm install
# 安装后必须重启桌面端
```
**验证安装一致性**：`md5sum` 比对仓库 `lib/*.js` 与 `profiles/desktop/node_modules/.../lib/*.js`，
四个哈希应两两相同。

### 测试的写法约定（本轮血泪）

1. **不要断言源码文本**。曾有一批 `/root:\s*currentWorkspaceRoot/.test(源码)` 的断言，
   改个变量名就假红、改坏逻辑却可能假绿。现在一律"真调用一遍，看结果"。
2. **加测试后必须做对照实验**：把修复还原成旧写法，确认测试**转红**。
   本轮多次出现"测试全绿但 bug 仍在"，都是因为测试绑定了错误实现或桩不真实。
3. **桩必须够真实**：
   - `appendChild` 要真维护 `children`（否则"真接管"测不到）
   - `setTimeout` 桩**不能立即执行**（否则测不到攒批去重）
   - `createElementNS` 要有 `getAttribute`（否则认不出自己的 spinner）
4. **注意测试间污染**：`statInFlight` / `probedAt` 这类模块级状态要显式复位，
   否则前一个用例的残留会让后一个用例假红或假绿。

---

## 8. 配置与调试

### 审计日志（可开关）

默认关闭，两种打开方式：
```jsonc
// ~/.dsh/file-attachment.json
"auditLog": true          // 持久开关
```
```sh
export DSH_FILE_ATTACHMENT_AUDIT=1   # 临时排查，优先级更高
```

**本轮新增客户端上报**：客户端用 `ca(action, data, dedupeKey)` 攒批，
800ms 后 POST 到 `/dsh-file-attachment/audit`，宿主写进同一份日志。
- 事件名前缀 `client.`
- 同键 1.5s 去重（`tick` 每 200ms 跑，不去重会瞬间刷满）
- 队列上限 200 条，超了丢最旧的
- 每条日志带自增 `seq`（同毫秒也能排序）

**埋点全表**：

| 事件 | 位置 | 抓什么 |
| --- | --- | --- |
| `card.attach` | 05-intake | 上传建卡：url/size/referenced/total |
| `card.attach-ref` | 05-intake | 引用建卡：含 canonical 形态 |
| `card.merge-upload` | 05-intake | 合并：keptId/droppedId |
| `prune.enter` | 05-intake | 草稿里的 live 集合 + 卡片 seen 状态 |
| `sweep.queue` | 08-icons | 谁进待删队列、谁被 referenced 挡下 |
| `sweep.keep-sent` | 08-icons | 保留原因 |
| `sweep.release` | 08-icons | **最终判决点**：删谁、等多久、sentPaths 多大 |
| `release.request` / `release.skip-*` | 05-intake | 真删除 + 调用栈 / 被哪道闸门拦下 |
| `send.apply` | 08-icons | 发送键接管（aria + heldChildren） |

**排查用法**：按时间对齐现象。
`prune.enter` 里不能直接看到路径（只给 liveCount 与卡片名），
要看路径请查 `sweep.*` 与 `card.*`。

### 其他配置项

`~/.dsh/file-attachment.json`：`iconTheme` / `iconVariant` / `attachMode`(
`zero-copy`|`copy`) / `bindings` / `vlm` / `auditLog`

附件落盘：`<工作区>/.dsh-file-attachment/<日期>/<文件名>`
占位期间同名 `.dfa-pending` 标记

---

## 9. 读 dsh 源码的方法（别猜 API）

```js
const fs = require('fs')
const b = fs.readFileSync('D:/dsh/resources/app.asar')
const hdrSize = b.readUInt32LE(12)
const head = b.slice(16, 16 + hdrSize).toString('utf8')
const json = JSON.parse(head.slice(head.indexOf('{'), head.lastIndexOf('}') + 1))
const dataStart = 16 + hdrSize
// 递归 json.files 找到目标 → 读 dataStart+offset .. +size
```

**关键包**：

| 包 | 用途 |
| --- | --- |
| `dsh-client-ui-conversation` | 输入机 shell、occurrences 投影、草稿状态 |
| `dsh-client-ui-chat` | 聊天区渲染、`openFile`、ChatNode 槽 |
| `dsh-client-ui-reference` | 官方 `@` 补全（文件/文件夹/对话） |
| `dsh-client-ui-input-trigger` | `@` 触发管线 |
| `dsh-client-ui-attachment` | 官方附件卡样式（本插件复刻它） |
| `dsh-client-ui-open-in-app` | 用系统程序打开文件 |
| `dsh-file-reference-local` | `@` 索引（**插的是工作区相对路径**） |
| `dsh-session-reference` | 会话引用 wire 格式 `@[label](dsh-session:...)` |

### 已核实的宿主 API 契约

**输入机 shell**（`conversation.input.for(actx)` 返回）：
```js
shell.snapshot            // { draft, draftRev, phase, occurrences }，每次新对象
shell.state               // createSnapshotStore(...)，**有 subscribe/getSnapshot**
shell.insertText(text, span)       // span.draftRev 不匹配则 false
shell.insertReference(ref, span)
shell.setDraft(text)               // ⚠ 清空所有 Lexical 节点，仅兜底
shell.caretSpan()
```

**`shell.state` 是标准 store**（`conv.js:14981` 的 `createSnapshotStore(this.compose())`），
`compose()` 返回 `{ draft, draftRev, phase, occurrences, ... }`。
所以**理论上草稿变化可以订阅**——旧 HANDOFF 说"没有订阅入口、只能轮询"是**错的**。
但 08-icons 里那个 `st.subscribe(tick)` 分支目前仍未生效（tick 依赖 `shell.state`，
而 `readShellSnapshot` 优先走 `state.getSnapshot`；值传递链路待重新核对）。

**occurrence 结构**：
```js
{ source, ref, offset, length, label, clipboardText, appearance?, invalid? }
// appearance: 'file' | 'folder' | 'session'
// ref 形如 "@C:/a/b.md" 或 "@[标签](dsh-session:...)"; clipboardText 是发送用的文本
```

**`@` 补全插入的是工作区相对路径**（如 `src/a.md`），不是绝对路径。
这是历史上"文件明明存在却显示已失效"的根因。

---

## 10. 当前未解决 / 待推进

### 10.1 【最优先】文件夹支持（第三点，需先定方案）

用户要求：**文件夹颗粒度的收展虚拟容器**。当前行为是**递归平铺成 N 个文件**
（`DIR_FLATTEN_LIMIT=500`），文件多则 chip 多，淹没输入框。

**官方已有能力**（已查证）：

| 能力 | 位置 |
| --- | --- |
| `appearance: "folder"` | `client-ui-reference` 的 `onPick` |
| `key: 'folder'` 渲染器 | `conversation.user.text.node`，`FolderReference`，priority 100 |
| 目录 drill | `formatFileMention` 对目录返回 `@"path`（**无收尾引号**，好让补全下钻） |

**设计上的关键矛盾（尚未解决）**：
- 平铺：每个文件一个 chip，可单独删除、单独引用
- 文件夹卡：一个夹一个卡，内部文件在卡内展开

**待确认**：改成文件夹卡后，"往里追加文件"和"只引用其中某一个"怎么办？
这影响数据模型，不是 UI 层能解决的。

**一个未验证的思路**（下次接手时先和用户对齐）：
文件夹卡持有 `children: [cardId]`，内部文件仍是独立卡片（保留删除/引用粒度），
只是 UI 上折叠显示；发送时仍按平铺的 `@path` 展开。这样数据模型不变、
只改展示层，风险最低。**但依赖"附件条能渲染树形结构"这个没验证过的前提。**

### 10.2 `@` 语法交还官方（第二点，用户要求谨慎）

现状：插件用 `key: 'user'` **整体 shadow** 了官方 ChatNode 渲染器
（`11-apply.js:83`），于是被迫自己实现 `@` 语法（`scanRefTokens`）。

问题：
- 官方 `@` 插入的引用也被插件接管渲染
- 插件的正则认不出"中文紧邻 `@`"（§6.2 的事故根因）

用户原话：「先放一点权，看看能不能找到更稳定的平衡」。

**可能的渐进路径**（未实施）：
把「聊天区已发出消息的渲染」交还官方，保留「输入框附件条」由插件管。
这两块独立：输入框附件条是插件自己的 UI，与 `@` 语法无关。

**但建议等文件夹方案定了再动** —— 两者都涉及聊天区渲染与 chip 语义。

### 10.3 200ms `tick` 轮询

`08-icons.js` 的 `tick` 每 200ms 读草稿 occurrences，驱动 prune/sweep。
它**没有**有效的订阅源（`shell.state` 的 subscribe 分支待重新核对，见 §9）。

**不建议轻易改**：tick 是回收判定的唯一输入，漏一次就是数据丢失。
成本很低（每轮读一个快照 + 比较几个字段）。

### 10.4 其他小项

- 视频/音频播放（官方渲染器清单里没有）
- 上传队列 + 暂停（现在串行等待，没有可暂停中间态）
- 零拷贝原文件被移动后没有自动重定位
- `pruneAttached` 的 `sending` 参数是恒定 `true` 的死参数（审查报告 P2-8）
- 宿主 `refCounts` 是死代码，`saveIndex` 重启即失（审查报告 P3-15）

### 10.5 审查报告里尚未处理的高优先级项

完整报告在 `C:\Users\user\.dsh\dsh-temptask\2026-12-05-13-15-17\系统性审查报告.md`（718 行）。
除本轮已修的 P0-1/2/3/4 与 P1 部分外，还有：

- **P1-5** `syncReferencedCards` 是"把草稿文本反向解析回附件"的错误抽象
- **P1-6** 官方渲染器被整体 shadow，插件被迫重写 `@` 语法
- **P1-7** `findAttachedByPath` / `requestRelease` / `pruneAttached` 三处各判一次"还有没有人用"
- **P2-11** `catch (err) { /* 忽略 */ }` 遍布主链路，失败不可观测

---

## 11. 已废弃的设计（不要再做）

| 项 | 原因 |
| --- | --- |
| 软删除到 `.trash` | 既不释放空间，又给缺陷正名（§6.8） |
| `.dfa-cancelled` 磁盘墓碑 | 在用户工作区留不可读文件，改内存 Set |
| 用 `phase` 判断是否发送 | 普通发送恒为 `plain`（§6.1） |
| 改 `aria-label` 标记上传态 | 下一轮认不出按钮（§6.3） |
| 永久缓存失效标记 | 文件恢复后仍显示"已失效"（§6.5） |
| `ctx.remote.path.open` | 该命名空间不存在（§6.6） |
| 用 `openWorkspacePath` 当"点击打开" | 那是系统默认程序，点 html 弹 Edge（§6.6） |
| **只加属性 + CSS `::after` 做发送键接管** | **是叠一层不是接管，官方图标与转圈重叠**（§4.6） |
| **用 `btn.innerHTML=''` 做接管** | 抹掉官方内容，还原不回（§4.6） |
| **快照 HTML 回填还原** | 上传期间官方已换图标，回填的是旧图标（§4.6） |
| 字符串精确比较判路径相同 | 四种写法都得归一，用 `canonicalPath`（§4.1） |
| `sentPaths` 存原始字符串 | 存取形态不一致就误删（§6.1） |
| `if (statInFlight) return` 丢请求 | size 永远补不上（§4.4） |
| 用文本正则反推附件路径 | 中文紧邻 `@` 就丢（§6.2） |
| `items[i]` 配 `files[i]` | 下标会错位（§6.10） |
| 依赖 `appendChild` 的隐式移除 | 不同环境行为不一致，显式 `removeChild`（§4.6） |

---

## 12. 给下一个 agent 的建议

### 12.1 先读 §4 与 §6，再动手

本轮所有事故都集中在「路径身份」与「发送/删除」两块。
不要在没读懂 §4.1（canonicalPath）、§4.2（aliasIds）、§6.1（判据）之前
改 `attachFile` / `pruneAttached` / `releaseEntry` / `markSentPath`。

### 12.2 这个用户会验证得很细

他会：
- 连续传 12 个同名文件测去重
- 全选删除测孤儿清理
- 发消息后回来检查文件还在不在
- 粘贴文件夹测边界
- 盯着日志看 `reason` 字段
- **明确指出你理解错了，并给出正确方向**（本轮发送键返工三次都是他纠正的）

**所以：改完先自己用日志验证一遍，再交付。**

### 12.3 不要空等子智能体

它会自己发消息回来。等它的时候去做别的事，或者直接结束这一轮。

### 12.4 提交规矩（用户明确要求）

- **每过一个大版本才提交 git，且需用户同意**
- 写 HANDOFF 也要用户授意 —— 只有上下文过长时他才主动要求
- 不要自作主张 `--force` 推共享分支

### 12.5 关于"补丁堆成屎山"

用户原话。这句批评是对的：同一类 bug（卡片重复/文件消失/发送键）
反复出现，说明之前一直在打补丁而没有建立系统观。

本轮的应对是**先做系统性审查**（`系统性审查报告.md`），再按报告的结构性方案改
（路径规范化 → 单卡去重 → 判据换规范键），而不是继续修表象。

**如果下次又出现新 bug，先问"这是哪个结构性缺陷的表现"，不要直接改现场。**
