# 接手文档（HANDOFF）

> 给下一个 agent 或未来自己看。只写「现在是什么样」「怎么改」「还剩什么」，不写心路历程。
> 最后更新：2026-12-05，版本 0.11.1，分支 `feat/zero-copy-and-paste`

---

## 1. 这是什么

`dsh-file-attachment-local-fixed` —— DeepSeek Harness 的文件附件插件。
基础是 `@wszhoho/dsh-file-attachment` 0.6.2，修掉了它在 DSH 0.2.1-rc.2 上的两处上游缺陷，
之后自行扩展了图标主题、零拷贝、附件回收、剪贴板文本卡片等。

**仓库**：`git@github.com:CDH2026/dsh-file-attachment-local-fixed.git`
**本地源码**：`C:\Users\user\.dsh\plugins\dsh-file-attachment-local-fixed`
**已装到**：`~/.dsh/profiles/desktop`（profile 名 `desktop`）
**打包件目录**：`~/.dsh/plugins/pkg/`

---

## 2. 目录结构

```
dsh-file-attachment-local-fixed/
├── src/                 客户端源码，按职责拆成 13 个模块（见 §3）
├── lib/
│   ├── client.js        构建产物：src/ 拼接而成，约 110 KB
│   ├── index.js         宿主半：webServer 路由、文件落盘、配置读写
│   └── icon-adapters.js 图标适配器（ES 模块，构建时内联进 client.js）
├── themes/              图标主题资源，随包发布，宿主按需下发
│   ├── catalog.json     主题目录（名称/版本/变体/图标数）
│   ├── material.json    637 图标 · 1393 扩展名 · 3 变体
│   ├── vscode.json      1777 图标 · 573 扩展名
│   └── seti.json        169 图标 · 197 扩展名
├── tools/               构建链 + 一个回归测试（见 §4）
├── build/               构建中间产物，**不进版本库**
├── cordis.patch.yml     插件挂载行
└── package.json
```

---

## 3. 客户端源码模块（src/，按文件名数字顺序拼接）

| 文件 | 职责 | 改动风险 |
| --- | --- | --- |
| `00-platform.js` | `isDesktop()` / `hostPathOf()`，读 preload 的 `__DSH_HOST_PATHS__` | 低 |
| `00-text-name.js` | 粘贴文本的命名规则（标题提取/清洗/截断） | 低，有测试 |
| `02-adapters.js` | **自动生成**，源自 `lib/icon-adapters.js`，勿手改 | — |
| `03-state.js` | 模块级共享状态（bridge、`attachMode`、阈值常量） | 中 |
| `04-native-attach.js` | 接管原生 📎、`applyConfig()` | 中 |
| `05-intake.js` | 附件登记/移除/回收、`pruneAttached`、`removeDraftRefs` | **高**，见 §6 |
| `06-image.js` | 图片缩放、`runBatch` 上传主流程、`onPaste` | **高** |
| `07-attachment-ui.js` | 附件条 CSS（`.dfa-*` 类） | 低 |
| `08-icons.js` | 附件条组件、图标渲染、文本卡片 | 中高 |
| `09-chat-render.js` | 聊天区消息渲染、`@路径` chip、灯箱 | 中 |
| `10-settings.js` | 设置页（主题/落盘方式/VLM） | 中 |
| `11-apply.js` | 生命周期入口、槽位注册 | 中 |

> **为什么还拼成一个文件**：客户端模块系统只能加载 `/plugins/<id>/client.js` 一个入口，
> 无法 import 同包兄弟文件。拆分只改善可维护性，运行时形态不变。

---

## 4. 构建链

```sh
# 改完 src/ 下任意模块后重建
node tools/build-client.mjs

# 重建图标主题（需要先准备 build/vendor 下的 4 个上游包，见 .gitignore 注释）
node tools/build-themes.mjs build/vendor build/themes
node tools/emit-themes.mjs build/themes themes

# 命名规则回归测试
node tools/test-text-name.mjs

# 宿主去重/回收回归测试（落盘去重、引用计数、路径校验）
node tools/test-host-dedupe.mjs

# 客户端卡片生命周期测试（填入/叉掉/删chip 三条路径 + 去重）
node tools/test-card-lifecycle.mjs
```

`tools/` 里保留的都是长期需要的；此前 20+ 个一次性重构脚本已删除。

> `test-host-dedupe.mjs` 不 import `lib/index.js`（它依赖 `@deepseek-ai/dsh-tools`，
> 插件目录里解析不到），而是从源码里抽出被测函数在本进程求值——测的仍是随包发布的代码。
> `test-card-lifecycle.mjs` 用最小 DOM/React 桩求值拼接产物，并插入探针取到闭包内部函数。

**打包安装**：
```sh
cd ~/.dsh/plugins/dsh-file-attachment-local-fixed
pnpm pack && mv dsh-file-attachment-local-fixed-<ver>.tgz ~/.dsh/plugins/pkg/
dsh plugin --profile desktop add file:<tgz 绝对路径>
```
版本号**必须递增**，否则 pnpm 会跳过重装。

---

## 5. 已完成能力

| 能力 | 说明 |
| --- | --- |
| 拖拽/粘贴/📎 上传 | 不限文件类型，目录拒绝 |
| 附件条 | 64px 缩略图 / 240×64 文件卡，滚轮横滑 + 边缘箭头 |
| 图标主题 | 三套内置，设置页切换，缺图标时显示扩展名徽标 |
| 零拷贝 | 桌面端直接 `@原路径`，不复制；默认开启，可切拷贝 |
| 附件回收 | `POST /release`，**软删除**：移入 `.dsh-file-attachment/.trash/`，**永不 unlink**；带引用计数 |
| 落盘去重 | 内容 sha256 + 文件名 + 工作区根相同 → 复用同一副本，不再堆 `a-1.txt` |
| 附件去重 | 同一路径已在附件条里 → 不再重复建卡（零拷贝与拷贝统一） |
| 剪贴板长文本 | >2000 字符转文本卡片；**落盘成工作区 .txt**，点填后卡片消失并回收 |
| 删除同步 | 叉卡片 / 点填入 / 删草稿 chip → 卡片消失并回收副本（**发送不回收**） |
| 静默成功 | 卡片出现在附件条就是反馈，成功路径不再弹 toast |
| 备选徽标 | 透明背景 + 淡蓝扩展名文字，深色模式换色 |

---

## 6. 已知坑（改代码前必读）

0. **删除是真删除；不要用「软删除」逃避设计缺陷**
   `handleRelease` 直接 `unlink`。回收存在的唯一目的就是**释放已上传但不再需要的
   附件所占的空间**。曾有一版改成「移到 .trash」，结果是：既不释放空间，
   又给一个判定缺陷正了名——用户当场指出这是错的，已撤销。

   如果出现"文件被误删"，正确做法是修判定逻辑（见下面第 1 条），
   而不是把删除改成移走。日志/审计可以是调查手段，但不能替代修正设计。

1. **「草稿里 chip 清空」有两种含义，必须靠 phase 区分（0.15.0 修过）**
   发送后草稿清空、`occurrences` 为空，但**那条已发出的消息里仍是一个 `@绝对路径`**，
   删了它聊天记录就留下永久死链。反过来，用户手动把 chip 全删光时，文件成了孤儿，
   不删就永久占着工作区（就是用户报的「附件池残留」）。

   早期实现只看 `occ.length === 0` 就一律当"发送"处理，于是第二条路永远不回收。
   现在 `pruneAttached(sid, occ, sending)` 多一个 `sending` 参数，由调用方判定：
   - `phase === submitting/adjudicating`，或"刚经历过提交"的锁存 → `sending = true`
     → `clearAttachedFor` 只摘卡片，**绝不回收文件**
   - 否则 → 落到回收分支，清理孤儿副本

   同时把 400ms 轮询升级为 `shell.state.subscribe()` 事件驱动（轮询保底）：
   发送瞬间的 phase 变化可能整个落在两次轮询之间，靠轮询会漏掉。

2. **`pruneAttached` 的 `seen`/`misses` 是防误杀护栏**
   刚 `insertReference` 的条目在下一帧投影里可能还看不见。因此：
   - `seen=false` 时永不判死（等它至少被看见一次）
   - 要连续 3 轮（约 1.2s）都见不到才移除，容忍编辑器投影抖动
   去掉这两层，就会出现「刚拖进去的卡片闪一下就没」。

3. **文本卡片的生命周期只由两个用户动作终结**
   文本卡片**不插 `@引用`**（草稿保持干净），所以它不能按「草稿里还有没有引用」判定存活。
   `pruneAttached` / `clearAttachedFor` 里都有 `if (e.kind === 'text') continue`。
   它的消亡只有两条路：**点「填入到输入框」**与**叉掉卡片**（都是 `releaseEntry(e,false)`）。
   发送消息**不会**清掉它——草稿清空不代表用户想丢内容。
   **新增任何无路径/无引用条目类型，必须同步加分支。**

4. **`releaseEntry` 的顺序是硬约束**
   先 `removeDraftRefs` → 再 `detachFile` → 最后 `requestRelease`。
   `requestRelease` 靠遍历 `attached` 判断「是否还有其它条目共用同一路径」，
   若不先摘除自己，检查恒为真，回收永远不触发。

5. **成功路径不要弹 toast**
   拖入成功、文本卡片加入、点填入成功——这些都有可见的界面反馈（卡片出现/消失、
   文字进了输入框）。再弹一个「已插入 1 个」「已填入输入框」只会变成噪音，
   多个文件时还会连成一串。只有「用户以为成了、实际没成」才值得说话。

6. **`setDraft` 会清空所有 Lexical 节点**
   写入草稿一律走 `shell.insertText(text, span)`（`span` 用 `caretSpan()` 的 detect 坐标），
   `setDraft` 只在宿主没有 `insertText` 时兜底。移除引用走 `shell.insertText('', span)` 按 chip 的 detect span 精确删除，
   **不要用 `setDraft` 重写全文**，否则其余 chip 全被拍平。
   文本卡片「填入」同样受此约束——它插进去的是纯文本，但草稿里可能已有别人的 chip。

7. **同一路径 = 同一个附件（去重的唯一判据）**
   拷贝模式下宿主按「sha256 + 文件名 + 工作区根」去重并复用同一路径，零拷贝模式下路径就是原文件。
   两条路殊途同归：**路径相同即重复**，由 `findAttachedByPath` 判定。
   不要去算内容哈希——客户端拿不到一致的文件字节（图片会先缩放）。

8. **回收路由的路径前缀校验必须带分隔符**
   `base + sep` 而非 `base`，否则 `.dsh-file-attachment-evil` 能绕过。

9. **`src/02-adapters.js` 是生成文件**
   改 `lib/icon-adapters.js`，不要改它；下次构建会覆盖。

10. **构建脚本会剥离 `export` 关键字**
   `src/` 下模块可写成 ES 模块便于单测，但拼接产物里不能有 `export`。


---

## 7. 未完成的工作

按收益排序。

### A. 文件夹拖入平铺（收益高，难度中低）
桌面端 `webkitGetAsEntry()` 可拿目录句柄递归展开；浏览器端拿不到（官方文案也承认桌面端限制）。
重名已有处理（`handleSave` 自动加 `-1`、`-2` 后缀）。
**注意**：平铺后每个文件都零拷贝，收益被放大，应先做这个。

### B. Office/PDF → Markdown 解析工具（收益最高，难度最高）
做成 `parse_document(path) -> markdown` 工具，AI 按需调用，与现有 `read` 同型。

关键事实：
- **`libreoffice-kit.exe`（178 MB）已在应用包内**，`@deepseek-ai/libreoffice-kit` 是官方包
- 但它是宿主侧二进制，插件能否直接调需验证（可能要经宿主路由代理）
- OCR 是唯一需额外调研的：`tesseract.js` 纯 JS 精度有限；PaddleOCR 更强但要 Python 环境

建议分工：docx/pptx/xlsx → LibreOffice；PDF 文本层 → pdfjs 或 LibreOffice；扫描件 OCR → 待定。

测试文件（用户已备好，13 个，20KB~20MB）：
```
F:\Program Files\VScodeMyCodes\python工作台\测试文件夹行不行\
  sample_20kb.xlsx  sample_100kb.docx  sample_200kb.epub
  sample_1mb.xlsx   sample_5mb.pptx    sample_20mb.docx
  create_*.py（对应的生成脚本）
```

### C. 拖放遮罩文案（难度中，有冲突）
官方 `DropOverlay` 文案是「文件或图片拖动到此处即可添加」（locale key `attachment.dropTitle`）。
当前插件在 capture 阶段**拦截**了它。
要做需先定：覆盖官方文案，还是让官方文案直接显示。涉及与官方组件争用，需实测。

### D. 上传队列 + 暂停（难度中）
现在上传是串行等待，没有可暂停的中间态。
用户要的「暂停上传」语义是：**拷贝模式 + 正在上传中**才有效（已传完的无效）。
需要先改成并发队列 + 可中断状态机。

### E. 视频/音频播放（已搁置）
已查明：官方 `documentpreview` 的渲染器清单里**没有**视频音频，`sidebar-browser` 只接受 HTTP(S) URL。
所以「用 dsh 自带浏览器播放」走不通。将来要做必须自建播放器（`<video>`/`<audio>` + 灯箱扩展）。
**技术风险**：视频拖进度条需要宿主 `/api/file` 支持 Range（206），未验证。

### F. 引用失效提示（小）
零拷贝的原文件被移动/删除后引用会失效，目前**无任何提示**。
考虑：灰化 + 红色波浪线，或加载失败时提示。

---

## 8. 已废弃的设计（不要再做）

| 项 | 原因 |
| --- | --- |
| 自定义图标绑定（点预览格换图标） | 需求蔓延；已改为三套完善主题 + 备选徽标 |
| 图标数据内联进 client.js | 曾让 client.js 涨到 4.21 MB；已改为 `themes/` + 宿主路由下发 |
| 用 `setDraft` 清理草稿引用 | 会拍平所有 chip |
| 「点击卡片切换删除线表示暂不发送」 | 判定为假需求（等价于直接删 chip） |

---

## 9. 配置与状态位置

| 项 | 路径 |
| --- | --- |
| 用户配置 | `~/.dsh/file-attachment.json`（iconTheme / iconVariant / attachMode / vlm） |
| 附件落盘 | `<工作区>/.dsh-file-attachment/<日期>/<文件名>` |
| 插件安装 | `~/.dsh/profiles/desktop/node_modules/dsh-file-attachment-local-fixed` |
| 打包件 | `~/.dsh/plugins/pkg/dsh-file-attachment-local-fixed-*.tgz` |

**宿主路由**（`lib/index.js`）：
- `POST /dsh-file-attachment/save` 落盘
- `POST /dsh-file-attachment/release` 回收
- `GET  /dsh-file-attachment/config` 读配置
- `POST /dsh-file-attachment/config` 写配置
- `GET  /dsh-file-attachment/theme[?id=]` 下发图标主题
- `POST /dsh-file-attachment/describe` VLM 识图
