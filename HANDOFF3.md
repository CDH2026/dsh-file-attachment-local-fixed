# 接手文档 3（HANDOFF3）

> 给下一个 agent。只写「现在是什么样」「为什么这么改」「还剩什么」。
>
> **最后更新：2026-12-11，版本 0.29.5**，分支 `experiment/polling-to-subscription`
> 提交 `66339f9`（已推送）
>
> **不要基于 `HANDOFF.md`（停在 0.22.1）或 `HANDOFF2.md`（停在 0.28.1）改。**
> 前两者的机制描述已被 0.29.x 覆盖。仍然有效的只有历史事故记录那一块，但
> **判据与实现都已变**，读时必须对照本文。

---

## 0. 最重要的一件事：用户画像

> 用户明确要求，务必遵守。

### 0.1 三条铁律

1. **不要猜。** 不清楚 / 不确定的地方，用**问题卡片**问。
2. **能自己决策的不要问。** 有依据、影响可控的细节，自己定并写进文档备查。
3. **实现途径有分歧时，先问。**

### 0.2 判定标准

| 情形 | 做法 |
|---|---|
| 需求本身含糊 | **问**（配示意图更好） |
| 视觉 / 交互有多种合理解法 | **问**，用 `show_html` 画出来让他挑 |
| 技术细节（API、缓存、原子写） | **自己定** |
| 已有明确依据的取舍 | **自己定**，写进文档 |
| 涉及删除 / 数据安全 | **问** |

### 0.3 他会怎么验证你

- 连续传 12 个同名文件测去重
- 全选删除测孤儿清理
- 发消息后回来检查文件还在不在
- 粘贴文件夹测边界
- **盯着日志看 `reason` 字段**
- **明确指出你理解错了，并给出正确方向**

### 0.4 汇报方式

干练、先结论后依据、有偏差主动承认。不要长篇大论。

---

## 1. 这是什么

`dsh-file-attachment-local-fixed` —— DeepSeek Harness 的文件附件插件。
基于上游 `@wszhoho/dsh-file-attachment` 0.6.2，修掉两处上游缺陷后大幅扩展。

| 项 | 值 |
|---|---|
| 仓库 | `git@github.com:CDH2026/dsh-file-attachment-local-fixed.git` |
| 本地源码 | `C:\Users\user\.dsh\plugins\dsh-file-attachment-local-fixed` |
| 已装到 | `~/.dsh/profiles/desktop`（profile 名 `desktop`） |
| 打包件目录 | `~/.dsh/plugins/pkg/` |
| 调试日志 | `~/.dsh/file-attachment-audit.log` |
| dsh 应用包 | `D:/Program Files/dsh/resources/app.asar`（**路径已变，旧文档写 `D:/dsh/`**） |
| 当前工作区 | `C:\Users\user\.dsh\dsh-temptask\2026-12-05-13-15-17` |

---

## 2. 0.29.x 这一轮改了什么

### 2.1 【最严重】0.29.0 事故：插件整体消失

**根因：`lib/index.js` 的 schema 里写了 `z.number().int()`，
而 `z` 是 schemastery，没有 `.int()` 方法。**

```js
// 错误（0.29.0）
pasteTextThreshold: z.number().int().min(0).default(2000),
// 正确（0.29.1+）
pasteTextThreshold: z.number().min(0).default(2000),
```

`FaAttachmentSchema` 是**模块顶层常量**，import 时立即求值并抛错：

```
import 抛错 → 宿主插件加载失败 → 所有 /dsh-file-attachment/* 路由未注册
→ 客户端每次请求 404 → 插件整体消失 → 官方原生拖放遮罩层重新出现
```

**三个症状（无卡片、无 chip、缩略图无限叠加）全部由这一个错字解释。**

**为什么第一轮没发现**：当时所有测试都是「从产物里抽单个函数再求值」，
没有任何一条真的把整个 `index.js` import 一遍。

**已补两道防线**：

| 测试 | 抓什么 |
|---|---|
| `test-host-schema.mjs` | 用**真实 schemastery** 求值 schema + 禁用方法链扫描 |
| `test-host-import.mjs` | **真实 import 整个 index.js**，验证顶层不抛错 |

两者都做了对照实验（把 `.int()` 加回去 → 精确转红）。

> ⚠️ **避免同类事故的通用做法**：见到 `z.xxx()` 先确认 `z` 是 zod 还是 schemastery。
> 本插件的 `z` 是 **schemastery**（`import('@deepseek-ai/schemastery')`）。
> 它没有 `.int()` / `.integer()` / `.nonempty()` / `.positive()`。

### 2.2 日志刷屏（P3-12）

`prune.enter` 占日志 **80%（1944/2416 行）**。

**根因**：用 1500ms 的 `ca()` 时间窗去重，去对付 200ms 的周期性轮询——
状态一动不动，窗口一过就再记一条。

**修法**：改为**状态签名去重**（`lastPruneSig`），签名相同直接不记。

> 教训：时间窗去重对周期性轮询天然无效。

### 2.3 卡片与 chip 生命周期

| 缺陷 | 根因 | 修法 |
|---|---|---|
| 一张图两张卡 / 破损缩略图 | 合并方向由「谁先建卡」决定，引用卡抢先；且继承了 `/api/file` 占位 url | 按**身份**判定（`existing.referenced===true && entry.referenced===false`）；上传卡 url 留空等 fill 回填 base64 |
| 叉掉卡片 chip 不同步、删空格后卡片"复活" | 卡片路径是正斜杠、chip 是反斜杠，精确比较永远对不上 | 改用 `canonicalPath` 比对 |
| 切换会话卡片消失 | 只按 `bridge.sessionId` 过滤，切会话瞬间它是旧值 | 改为「草稿是否仍引用该路径」 |
| `sending` 死参数（P2-8） | 0.18.x 用 phase 判发送的残留 | 已移除 |

### 2.4 路径统一（用户要求）

**目标**：模型收到绝对路径，减少「为找文件耗上下文」。

**做法：发送前接力，不动官方插入。**

所有发送路径最终汇聚到 `shell.deps.defaultSink(text, ...)`，
在这里把正文里的相对 `@路径` 补成绝对。

```js
// src/06-image.js
function rewriteRefsToAbsolute(text, sid)
function installAbsoluteSink(shell, sid)   // 幂等，标记在 shell.deps 上
```

**只改**看起来像工作区相对路径的 token；绝对路径 / 会话引用 / URL / `../` 一律原样。

> ⚠️ **这两个函数必须在模块作用域，不能插进 `FaBridge` 的 `useEffect` 里。**
> 第一版插错了位置（缩进 4 层），虽语法合法但功能异常。
> `test-client-loadable.mjs` 会检查它们的声明位置。

### 2.5 `scanRefTokens` 的边界缺陷（重要）

旧正则 `(^|\s)(@"..."|@[^\s]+)` 要求 `@` 前是行首或空白。

**中文紧邻 `@` 时匹配失败** —— 这正是 §6.2 `image-6.png` 被真删的同源缺陷。

```js
// 新：@ 前不能是标识符字符
const re = /(?<![A-Za-z0-9_.+\-])(@"[^"\n]*"?|@[^\s]+)/gu
```

这样 `a@b.com` 仍被排除（邮箱不是引用），而 `但有6张文件卡@C:/x` 能匹配。

### 2.6 订阅改造

**此前注释说「官方没有草稿订阅能力」是错的。**
`shell.state` 是 `createSnapshotStore(compose())` 的产物，
而 `createSnapshotStore` 返回 `{ getSnapshot, subscribe, update, set }`。

它当年没生效的真正原因是**挂载顺序**：
`useEffect([])` 首次挂载时 `bridge.shell` 还是 null。

现在：**订阅优先 → 失败则 120ms 重试（最多 25 次）→ 订阅成功立即停轮询（防双跑）**。
`test-subscription-switch.mjs` 覆盖三种时序，对照实验能抓「双跑」。

### 2.7 硬编码收敛

| 项 | 修法 |
|---|---|
| 路由前缀两端各写死（28 处） | 客户端 `ROUTE_PREFIX` + `route()`；宿主同名常量 |
| `stamp()` 用 UTC | 改**本地时区**（东八区 00–08 点会落到前一天目录，日志已实证） |
| 图片扩展名只 6 种 | 扩到浏览器可解码的 17 种（heic 例外，Chromium 不解码） |
| `PASTE_TEXT_THRESHOLD` 写死 | 可配 `pasteTextThreshold`，**`0` 是合法值**（不能被当成未设置） |
| `VARIANT_LABELS` 只 3 键 | `variantLabel()`，未知变体回退可读名 |

### 2.8 UI 调整

- 文本卡片点击 → **侧边栏打开**（与其他文件卡一致），不是浮层
- 「填入到输入框」与已发送 chip：悬停出现**蓝色虚线下划线**
- 「填入到输入框」点击区：`align-self: flex-start`（否则被 column flex 拉满整行）
- 侧边栏打不开时**静默排队等待**（订阅优先、轮询兜底、8s 超时、连点只开最后一张）

---

## 3. 模块地图

按文件名顺序拼接（`tools/build-client.mjs`）。产物 `lib/client.js` ≈ **205 KB**。

| 文件 | 行数 | 职责 | 风险 |
|---|---|---|---|
| `00-platform.js` | 47 | `isDesktop()` / `hostPathOf()` | 低 |
| `00-text-name.js` | 125 | 粘贴文本命名 | 低 |
| `01-themes.js` | 66 | 主题加载 | 低 |
| `02-adapters.js` | 204 | **自动生成**，勿手改 | — |
| `03-state.js` | 90 | 共享状态、`inject`、阈值、`ROUTE_PREFIX` | **中** |
| `04-native-attach.js` | 165 | 劫持原生 📎 | 中 |
| `05-intake.js` | 900+ | **卡片登记/回收/路径规范化/审计** | **最高** |
| `06-image.js` | 1020+ | 上传主流程、粘贴、拖放、目录展开、**绝对路径接力** | **最高** |
| `07-attachment-ui.js` | 92 | CSS | 低 |
| `08-icons.js` | 1074 | 附件条、发送键接管、tick | **高** |
| `09-chat-render.js` | 940+ | 聊天区渲染、chip、失效探测、侧边栏打开 | **高** |
| `10-settings.js` | 259 | 设置页 | 低 |
| `11-apply.js` | 175 | 生命周期入口、槽位注册 | 中 |

**客户端模块系统只能加载一个 `client.js`**，无法 import 同包兄弟文件。
`src/` 只是可维护性拆分，运行时是**一个巨大闭包**，所有函数共享作用域。

---

## 4. 核心机制

### 4.1 路径规范化（地基）

`canonicalPath(p)`（`05-intake.js`）：反斜杠→正斜杠、去 `./`、折叠分隔符、
盘符大写、去尾斜杠。**不做 realpath**。

`absolutePath(p, root)`：把工作区相对路径拼成绝对。无法解析时原样返回。

> **任何新增的「按路径查卡/比对」逻辑，都必须走 `canonicalPath`。**
> 这是本插件最容易被后来者破坏的约定。

### 4.2 附件表双索引

```
attached        Map<cardId, entry>
attachedByKey   Map<`${sid}\0${canonical}`, cardId>
aliasIds        Map<旧id, 保留id>
```

`setEntryStatus` / `detachFile` 都必须先过 `resolveId()`（合并后的悬空 id 重定向）。

### 4.3 建卡只有一条路：`attachFile`（带去重守卫）

合并方向**按身份**：

```js
if (existing.referenced === true && entry.referenced === false) {
  // 保留上传卡，引用卡退出并重定向 id
}
```

`referenced: true` 的语义是「用户 @ 引用的外部文件，**永远不删**」，
`requestRelease` / `pruneAttached` / `queueSweep` 三道闸门都认这个标记。

### 4.4 回收判据

**不依赖 dsh 状态机**，用「这条引用有没有在聊天区出现过」：

```
发送成功 → 消息渲染 → 登记该路径（规范键）
手动删光 → 不产生新消息 → 从未登记 → 3s 后回收
```

### 4.5 发送键接管三条硬规则

1. 只有 `countUploading() > 0` 才接管，归零立刻交还
2. 上传中**不接管「停止生成」**
3. `isPatchedSendButton` 的检查要排在 `isSendLikeButton` **之前**

---

## 5. 宿主路由（`lib/index.js`，1431 行）

| 路由 | 作用 |
|---|---|
| `POST /save` | 一次性落盘（含内容去重） |
| `POST /reserve` | 占位：建空文件 + `.dfa-pending`，立刻返回路径 |
| `POST /fill` | 把内容写进占位，清标记、登记索引 |
| `POST /release` | 真删除 + 引用计数 + 取消墓碑（内存） |
| `POST /stat` | 批量探测：`present` / `missing` / `sizes` / `dirs` |
| `POST /audit` | 接收客户端事件 |
| `POST /pending` | 查询未填充的占位 |
| `GET/POST /config` | 读写 `~/.dsh/file-attachment.json` |
| `GET /theme[?id=]` | 图标主题 |
| `POST /describe` | VLM 识图 |
| `GET /audit?limit=N` | 读审计日志 |

`checkReferencePaths(baseRoot, paths)` 是 `/stat` 的实现（已抽出便于测试）。

---

## 6. 踩过的坑（按严重程度）

### 6.1 草稿清空 ≠ 可以删文件（三次数据丢失事故）

`occurrences` 变空有两种成因，语义相反：**发送**（文件已被引用，不能删）
vs **手动删光**（孤儿，应该删）。

`phase` 判据在普通发送路径上**必然失败**（普通发送走 `beginDetached`，phase 恒为 `plain`）。

### 6.2 判据依赖脆弱正则 → 文件被真删

`@` 前是中文 → 匹配失败 → 路径没登记 → 判「从没发过」→ 真删。
**已在 0.29.5 修复**（见 §2.5），但**同类问题可能还在别的正则里**。

### 6.3 绝不能改 `aria-label` 标记发送键状态

下一轮扫描认不出按钮 → 永远走不到还原分支。

### 6.4 `pointer-events:none` 挡不住回车

必须由 `onKeyDownCap`（capture 阶段）独立拦截；
`isComposing === true` 时放行（中文输入法选词）。

### 6.5 失效标记的缓存必须会过期

存在 60s、失效 5s 重验（`probedAt` + 两级 TTL）。

### 6.6 打开文件踩了两层坑

API 名对 ≠ 语义对。
`openWorkspacePath` 是**系统默认程序**；「打开这个文件」默认指**侧边栏预览**：

```js
ctx.sidebarRight.openResource(fileAddressFor(sessionId, cwd, path))
```

地址格式 `dsh-resource://file/session/<sid>/<相对路径>`，三个易错点：
绝对路径要收敛成相对、按 `/` 分段编码、`%3A` 要还原成冒号。

### 6.7 `setDraft` 会清空所有 Lexical 节点

写草稿一律走 `shell.insertText(text, span)`。

### 6.8 删除是真删除

不要用软删除逃避。**出现误删要修判定逻辑，不是把删除改成移走。**

### 6.9 成功路径不要弹 toast

### 6.10 其他

- `src/02-adapters.js` 是生成文件，改 `lib/icon-adapters.js`
- 回收路由的路径前缀校验必须带分隔符（`base + sep`）
- 剪贴板截图的 `File.type` 常为空，必须回退到扩展名
- `readEntries` 每次最多 100 项，**必须循环读到空数组**
- `items[i]` 配 `files[i]` 是脆弱假设，按 `name` 配对
- **`appendChild` 的隐式移除不能依赖**，一律显式 `removeChild` + `appendChild`

---

## 7. 测试与构建

```sh
cd ~/.dsh/plugins/dsh-file-attachment-local-fixed

# 改完 src/ 任意模块后重建（必须）
node tools/build-client.mjs

# 18 套回归测试（全部应通过）
for t in tools/test-*.mjs; do node "$t"; done
```

| 套件 | 抓什么 |
|---|---|
| `test-host-schema` | **schema 能否被真实 schemastery 求值** |
| `test-host-import` | **整个 index.js 能否 import** |
| `test-client-loadable` | 整份 client.js 求值 + factory 跑通 + 函数作用域位置 |
| `test-installed-artifact` | **对已安装产物**做上述验证 |
| `test-absolute-relay` | 相对路径 → 绝对；例外放行 |
| `test-subscription-switch` | 订阅优先 / 轮询兜底 / 不双跑 |
| `test-chip-remove-sync` | 叉卡片 chip 同步（反斜杠 vs 正斜杠） |
| `test-session-switch-visible` | 切会话卡片不消失 |
| `test-action-hitbox` | 「填入」点击区不被拉伸 |
| `test-sidebar-queue` | 侧边栏排队等待 |
| 其余 8 套 | 卡片生命周期、发送键、引用边界、审计链路等 |

### 测试约定（血泪）

1. **不要断言源码文本**（改个变量名就假红）
2. **加测试后必须做对照实验**：把修复还原，确认测试**转红**。
   本轮多次出现「测试全绿但 bug 仍在」，都是测试绑定了错误实现。
3. **桩必须够真实**：
   - `appendChild` 要真维护 `children`
   - `setTimeout` 桩**不能立即执行**（否则测不到攒批去重）
   - `createElementNS` 要有 `getAttribute`
4. **注意测试间污染**：`statInFlight` / `probedAt` 这类模块级状态要显式复位

### 打包安装

```sh
npm pack                                    # 版本号必须递增
mv dsh-file-attachment-local-fixed-<ver>.tgz ~/.dsh/plugins/pkg/
# 改 profiles/desktop/package.json 的 file: 指向新 tgz
cd ~/.dsh/profiles/desktop && pnpm install
# 安装后必须重启桌面端
```

**验证安装一致性**：`tools/test-installed-artifact.mjs`
（比对仓库 `lib/*.js` 与 `profiles/desktop/node_modules/.../lib/*.js` 哈希）

---

## 8. 配置与调试

### 审计日志

```jsonc
// ~/.dsh/file-attachment.json
"auditLog": true
```
```sh
export DSH_FILE_ATTACHMENT_AUDIT=1   # 临时排查，优先级更高
```

客户端用 `ca(action, data, dedupeKey)` 攒批，800ms 后 POST 到 `/audit`。

**埋点全表**：

| 事件 | 位置 | 抓什么 |
|---|---|---|
| `card.attach` | 05 | 上传建卡 |
| `card.attach-ref` | 05 | 引用建卡 |
| `card.merge-upload` / `card.merge-ref-into-upload` | 05 | 合并 |
| `prune.enter` | 05 | 状态签名变化时才记 |
| `sweep.queue` / `sweep.keep-sent` / `sweep.release` | 08 | 待删队列与最终判决 |
| `release.request` / `release.skip-external` | 05 | 真删除 + 拦截原因 |
| `send.apply` | 08 | 发送键接管 |

### 读 dsh 源码（**别猜 API**）

asar 路径：`D:/Program Files/dsh/resources/app.asar`

```js
const b = fs.readFileSync('D:/Program Files/dsh/resources/app.asar')
const pickleSize = b.readUInt32LE(4)
const jsonLen = b.readUInt32LE(12)          // 注意：不是从 8 开始
const json = JSON.parse(b.slice(16, 16 + jsonLen).toString('utf8'))
const dataStart = 16 + jsonLen
// 递归 json.files 找到目标 → 读 dataStart + Number(f.offset) .. + f.size
// 注意 f.offset 是**字符串**，必须 Number()
```

图表复杂，用脚本抽取，不要肉眼找。

---

## 9. 下一步：文件夹支持（设计已定，未实现）

### 9.1 设计文档

**两份，都在工作区根**：

| 文档 | 内容 |
|---|---|
| `文件夹支持-临时设计.md` | 早期草案，部分已被覆盖 |
| **`底座接口设计.md`（922 行）** | **权威，24 节，含全部已定决策** |

### 9.2 核心结论速览

**地基**：只对外两个消费者（用户看 UI、模型看文本）；
对齐的是**信息**不是数据。

**架构**：单一事实来源 `selection` + 两个派生投影。

**索引**：内置 `dsh-locator` 的 `indexd.exe`（**已实测可用**）。

```
package/bin/win32-x64/indexd.exe  4.6MB
spawn(indexd, ['serve','--state',<私有目录>,'--root',<工作区>,'--memory-limit-mb','512'])
协议：NDJSON  {"id":1,"method":"search","params":{...}} → {"id":1,"result":{...}}
```

**四个必须照抄的坑**：

1. 启动要等 `ready` 事件，不能 spawn 后立刻发请求
2. **Windows 会锁定运行中的 exe** → 先复制到 `stateDir/engine/<version>/` 再启动
3. `--memory-limit-mb` 必须传（物理内存 1/4，夹在 384–1024）
4. 请求要带超时

**布局**（已用示意图确认）：

- 第二排勾选框在**卡片右侧独立 20px 列**（图片卡 64→84px，文件卡 240→260px）
- 未选态：勾选框空 + **整体变暗 0.5**，**不要**删除线和"不选"文字
- 第二排**没有 ×**（只有勾选框）；第一排保持 ×=移除

### 9.3 未落地的待办

| # | 事项 |
|---|---|
| 1 | 实现底座（`setEntryPaths` 统一入口、双路径、闸门） |
| 2 | 接入 indexd 子进程 |
| 3 | 索引根渐进扩展（L0 工作区 → L1 拖入父目录 → L2 邻近 → L3 手动） |
| 4 | 文件夹卡与第二排渲染 |
| 5 | 模型投影换表达（`@C:/deep/src/{a,b,c}`，估省 65% token） |
| 6 | chip 可点击性与投影**解耦**（聊天区别反解析模型文本） |
| 7 | 「更新 ⟳」常驻 + 失效变「重试 ⟳」 |
| 8 | 智能寻回（indexd 按文件名搜） |

---

## 10. 长期计划（**不要丢**）

### 10.1 Markdown 能力

调研报告：`markdown库选型报告.md` / `markdown调研报告.md`（工作区根）。
**尚未实施**。当前聊天区渲染是手工 `react.createElement`，不支持 Markdown。

### 10.2 未动的结构性债

| 编号 | 内容 | 位置 |
|---|---|---|
| **P1-5** | `syncReferencedCards` 从草稿反推附件，抽象错误 | `08-icons.js:629` |
| **P1-6** | 官方渲染器被整体 shadow，插件重写 `@` 语法 | `11-apply.js:83` |
| **P1-7** | 三处各判一次「还有没有人用」 | `05-intake.js` |
| **P2-11** | `catch { /* 忽略 */ }` 遍地（05 有 7、06 有 11、08 有 10） | 全库 |
| P3-13 | `uploadBusy` 是无效防护 | `04-native-attach.js:11` |
| P3-15 | 宿主 `refCounts` 死代码 | `lib/index.js` |
| P3-16 | 主题包 3.9MB 打进构建目录 | `themes/` |

完整报告：`系统性审查报告.md`（718 行，工作区根）。

### 10.3 其他

- 视频 / 音频播放（官方渲染器清单里没有）
- 上传队列 + 暂停（现串行等待）
- 零拷贝原文件被移动后自动重定位（索引可解决）

---

## 11. 已废弃的设计（不要再做）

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
| 字符串精确比较判路径相同 | 四种写法都得归一 |
| `sentPaths` 存原始字符串 | 存取形态不一致就误删 |
| `if (statInFlight) return` 丢请求 | size 永远补不上 |
| 用文本正则反推附件路径 | 中文紧邻 `@` 就丢 |
| `items[i]` 配 `files[i]` | 下标会错位 |
| 依赖 `appendChild` 的隐式移除 | 不同环境行为不一致 |
| **`z.number().int()`** | **schemastery 没有这个方法，整个插件会挂** |
| **发送目录路径代替文件集合** | 用户去掉的文件仍会被模型读到 |
| 第二排用删除线+文字表达"不选" | 有了勾选框后是三重重复 |

---

## 12. 提交规矩（用户要求）

- **每过一个大版本才提交 git，且需用户同意**
- 写 HANDOFF 也要用户授意
- 不要自作主张 `--force` 推共享分支

---

## 13. 给下一个 agent 的建议

### 13.1 先读什么

1. **本文档 §0（用户画像）** —— 决定了你怎么和他打交道
2. **§2（0.29.x 改了什么）** —— 避免重蹈覆辙
3. **§4（核心机制）** —— 改动前的必修
4. **`底座接口设计.md`** —— 如果继续做文件夹

### 13.2 改代码前先问自己

- 这个改动会不会让**整份 client.js 加载失败**？跑 `test-client-loadable`
- 这个改动会不会让**宿主 import 失败**？跑 `test-host-import`
- 我加的正则会不会漏掉中文紧邻 `@`？
- 我按路径比对的地方，**走 canonicalPath 了吗**？
- 我写的测试，**对照实验能转红吗**？

### 13.3 补充教训

**本轮最大的三个失误**：

1. **把 `.int()` 这种库方法差异当小事** —— 它让整个插件静默消失。
2. **作用域插错位置还编了一套解释** —— 当时看 `tab=4` 就下了结论，
   **没有验证真实产物**。用户原话：「你以为是问题所在，但是实际可能只是表面」。
3. **测试写成"有 X 或 不是 Y"** —— 删掉 X 条件照样通过（假绿）。
   对照实验才发现。

**结论：验证要打在真实产物上，不是打在推理上。**
