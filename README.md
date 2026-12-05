# dsh-file-attachment-local-fixed

DeepSeek Harness 文件附件插件的**本地修复分支**，基于 `@wszhoho/dsh-file-attachment` **0.6.2**。

原插件功能完整、体验好，但在 **DSH 0.2.1-rc.2** 上存在两处上游缺陷导致启动报错与启用失败。
本分支在不改变原有交互（拖入 / `Ctrl+V` 粘贴 / 📎 按钮、`@绝对路径` 引用、内联缩略图、
聊天区可点击放大、可配置 VLM 识图）的前提下修复了这些问题，并补了一层鲁棒性防护。

## 修复内容

### 1. `settings` 服务 API 变更导致启动报错

**症状**（每次启动一条红色 error）：

```
TypeError: scopedCtx.settings.register is not a function
    at .../lib/index.js (apply() 末尾 settings 注入处)
```

**根因**：DSH 0.2.1-rc.2 的 `settings` 服务改为 `SettingsForms` 实现
（`static inject = ['configEditor','profileContext']`），只暴露
`configure / describe / update / replace / mutate / write / schema / importLegacyDocument`，
**不再有 `register(ns, schema, options)`**。插件仍调用旧 API。

**修复**：能力探测后再登记；无 `register` 时静默跳过。
副作用是「设置 → 文件附件」卡片在本版 DSH 上不出现，其余功能不受影响。
配置文件此时位于 `~/.dsh/file-attachment.json`。

> 上游同类问题：`wszhoho/dsh-file-attachment` issue #1。

### 2. 路由不随 fiber 释放导致「启用失败」

**症状**（禁用后重新启用时）：

```
启用失败：1 entry did not activate dsh-file-attachment
Error: webserver: duplicate prefix route "/dsh-file-attachment"
```

**根因**：`dsh-host-webserver` 的 `register()` 契约写明
「**@returns the disposer removing the route**」，路由表以 `(kind, path)` 为键，
重复即抛。插件直接调用并**丢弃返回值**，旧 fiber 卸载时路由不释放，
重新启用时新 fiber 注册同一 path 必然冲突。

**修复**：改为 `ctx.effect(() => webServer.register({...}), 'label')`，
与同生态的 `dsh-plugin-image-tools`、`dsh-mineru`、`dsh-disk-doctor` 写法一致。

### 3. 鲁棒性加固（本分支新增）

原 `apply()` 无整体保护：`registerTools` / `registerRoutes` / 能力门控 / settings
任一环节抛错都会使整个条目 `did not activate`，连带客户端半也不注册。

本版为每个子系统加独立降级：

```js
safeCall('registerTools', () => registerTools(ctx))
safeCall('registerRoutes', () => registerRoutes(ctx))
```

任一子系统失败只 `console.warn` 并跳过该项，其余功能照常工作。

实测六种恶劣环境均不再整体失败：

| 场景 | 结果 |
| --- | --- |
| 全部服务可用 | PASS |
| `webServer` 缺失 | PASS |
| `tools` 缺失 | PASS |
| `settings` 缺失 | PASS |
| 全部服务缺失 | PASS |
| `settings` 无 `register` 方法 | PASS |

另外 `registerRoutes` 的守卫由「仅测 `undefined`」加强为同时拦截
`null` 与缺少 `register` 方法的情况。

## 0.10.2：补全图标覆盖 + 移除自定义绑定 + 预览只读

### 15. 补全两套图标库的常用类型

审计发现上游的关联表严重不全，不是我们的转换出错：

| 主题 | 修复前 | 修复后 | 说明 |
| --- | --- | --- | --- |
| material | 1393 | 1393 | 本来就完整 |
| vscode | 420 | **573** | npm 版 vscode-icons-js 只有 420 条，`md`/`py`/`js`/`ts`/`jsx` 全缺 |
| seti | 97 | **197** | 靠文件名推导，而占位名是 `Excell.xlsx` 这类人类标签 |

**vscode 的根因**：npm 上 `vscode-icons-js` 的 `FileExtensions1ToIcon` 只覆盖 420 个扩展名，
热门项恰好不在其中。而 iconify 集合有 1775 个图标。解法是
[`tools/vscode-ext-map.mjs`](tools/vscode-ext-map.mjs)：按**真实图标 stem** 反推扩展名
（`typescript`→`ts`、`reactts`→`tsx`、`reactjs`→`jsx`、`dartlang`→`dart`、`debian`→`deb`），
每条都在构建时校验图标存在，不存在就跳过。

**seti 的根因**：`file-types/` 里的占位文件名是人类标签而非图标名，slug 匹配命中率极低。
解法是 [`tools/seti-ext-map.mjs`](tools/seti-ext-map.mjs)：显式扩展名 → seti 图标 stem 表。

实测 50 个高频扩展名：**material 50/50、vscode 49/50（仅缺 `lock`）、seti 41/50**。
seti 缺口多是因为该库本身就是 169 个图标的精简集合，它按族归类（config/audio/video/zip），
没有的类型走备选徽标——这是它的设计风格，不是缺陷。

### 16. 移除「自定义图标绑定」功能

之前设置页允许点预览格给扩展名指定任意图标。这打开了需求蔓延的口子：
换库、导入 SVG、清理孤儿绑定……用户要的其实是**三套足够完善的库**，不是一套图标编辑器。

本版移除：

- 预览格的 `onClick` 与 `cursor:pointer` → **点击无反应，纯展示**
- 绑定对话框、`setBinding`、`bindings` 状态、保存时的 `bindings` 字段

配置里残留的 `bindings` 会被宿主规范化函数丢弃，不影响已有配置文件。

### 17. 图标缺失时的备选徽标

主题未收录某扩展名时不再渲染空白方块，改为**透明背景 + 淡蓝色扩展名文字**，
系统深色模式自动换色：

```css
.dfa-fallback{color:var(--dfa-fallback-fg,#4a86e8)}
@media (prefers-color-scheme:dark){.dfa-fallback{color:var(--dfa-fallback-fg-dark,#5b9bf8)}}
```

判定规则是**精确命中**：适配器新增 `resolveExact()`，只有文件名或扩展名真正出现在主题映射里
才算「有图标」。仅靠主题兜底图标（`default`）返回的，视为该库没有此类型，渲染徽标。

## 0.10.0：主题数据移出文件 + 客户端源码拆分

0.9.0 把三套主题内联进 `lib/client.js`，文件涨到 **4.21 MB**。这是把「自包含」理解错了：
自包含应当指**插件包内自带资源**，而不是把所有资源压进一个文件。本版改正两件事。

### 13. 主题改为插件内资源，运行期按需下发

```
dsh-file-attachment-local-fixed/
├── lib/client.js        112 KB  ← 只有代码
├── lib/index.js          37 KB
└── themes/              3.8 MB  ← 主题作为独立资源存在
    ├── catalog.json            供货目录（名称/版本/许可/变体/图标数）
    ├── material.json           637 图标 · 1393 扩展名 · 3 变体
    ├── vscode.json            1777 图标 ·  420 扩展名
    └── seti.json               169 图标 ·   97 扩展名
```

宿主新增只读路由 `GET /dsh-file-attachment/theme[?id=<id>]`：

- 返回目录 + 指定主题体（缺省为 `catalog.json` 的 `defaultTheme`）
- 只服务目录里存在的 id，**拒绝路径穿越**（`../package` 之类的 id 直接不匹配）
- 主题体按 id 缓存，重启后首次读取才走磁盘

客户端首次渲染图标时 `fetch` 一次，之后走内存缓存。主题到达后通过订阅机制
通知已挂载视图重渲染，因此历史消息里的图标也会补上。

**收益**：`client.js` 从 4.21 MB 降到 112 KB；主题可单独替换而不必重新打包 JS；
用户导入第三方主题只需往 `themes/` 放文件并登记目录。

### 14. 客户端源码拆分（解决上帝文件）

`lib/client.js` 之前是 4000+ 行的单体文件。现在源码按职责拆到 `src/`：

| 文件 | 职责 | 大小 |
| --- | --- | --- |
| `01-themes.js` | 主题加载、订阅、预热 | 3.4 KB |
| `02-adapters.js` | 图标适配器（provider 接口） | 7.1 KB |
| `03-state.js` | 模块级共享状态 | 2.4 KB |
| `04-native-attach.js` | 接管 dsh 原生 📎 上传入口 | 8.8 KB |
| `05-intake.js` | 拖放/粘贴入口与通知广播 | 7.6 KB |
| `06-image.js` | 图片缩放、base64、宿主保存 | 26 KB |
| `07-attachment-ui.js` | 附件条样式与组件 | 4.4 KB |
| `08-icons.js` | 图标渲染（只依赖适配器） | 11.8 KB |
| `09-chat-render.js` | 聊天区用户消息渲染 | 16.5 KB |
| `10-settings.js` | 设置页（主题/变体/预览/绑定） | 16.7 KB |
| `11-apply.js` | 生命周期入口、槽位注册 | 7.4 KB |

`tools/build-client.mjs` 按文件名数字顺序把它们拼回单一模块——因为**客户端模块系统
只能加载一个文件**，无法 import 同包兄弟文件。拆分改善的是可维护性，不改变运行时形态。

改任意一个功能只需动对应的一个文件：

```sh
# 改完 src/ 下某模块后
node tools/build-client.mjs
```

## 0.8.0：图标适配器 + 三套变体 + 不限类型 + 绑定额外图标

### 9. 图标层抽象为适配器（换库不再改渲染代码）

渲染代码此前直接认识 material-icon-theme。现在中间多了一层
[`lib/icon-adapters.js`](lib/icon-adapters.js)，只暴露一套接口：

| 接口 | 作用 |
| --- | --- |
| `createThemeProvider(data, meta)` | 用一份主题数据构造 provider |
| `provider.resolve(fileName, variantId)` | 文件名 → 图标几何 `{ box, body }` |
| `provider.buildIndex(variantId)` | 设置页预览用的 `[{ ext, icon, box, body }]` |
| `resolveWithBindings(provider, bindings, …)` | 在 provider 之上叠加用户绑定 |

`FaFileIcon` 只调用 `resolveWithBindings`，因此**换主题或换图标库＝换一个 provider
实现**，渲染、设置页、预览网格都不需要改。新增图标库时要做的事：
写一个满足上述接口的 provider，在内联数据里加一份主题，然后在 `faCurrentProvider()`
里按 `iconTheme` 分派。

### 10. 三套变体全部内置

| 变体 | 说明 | 覆盖情况 |
| --- | --- | --- |
| `default` | 上游默认配色 | 590 图标 / 1393 扩展名 / 2158 文件名 |
| `light` | 上游浅色专用图标 | 覆盖 32 条扩展名 + 179 条文件名（如 `toml` → `toml_light`） |
| `highContrast` | 上游高对比度 | 上游该表为空，与 default 等价，保留接口以便上游补充 |

变体在**构建期**合并进各自的映射表，运行时不做任何变体判断逻辑。

### 11. 上传不再限制扩展名

设置页原来的「文档 / 代码 / 配置文件」三张白名单已整体删除：
`DEFAULT_TYPES`、`allowedTypes`、`allowedExts`、`rebuildAllowed`、`pickTypes`、
`normalizeList`、`addExt`、`removeExt`、`FaExtGroup` 全部移除。现在任何文件
（视频、音频、压缩包、字体、未知类型…）都能拖入，图标按扩展名/文件名匹配，
未知类型回退通用 `file` 图标。目录仍然拒绝（浏览器无法可靠枚举其内容）。

### 12. 设置页改为图标主题 + 预览网格 + 绑定

新设置页内容：

- **主题信息**：当前 provider 名称、版本、来源（material-icon-theme，MIT）
- **变体切换**：默认 / 浅色 / 高对比度，即时预览
- **图标网格**：按扩展名列出全部映射，支持搜索过滤；点击任一格为该扩展名指定图标
- **绑定**：`{ ext, name }` 两级覆盖，优先于主题映射，保存在配置文件里

配置结构（`~/.dsh/file-attachment.json`）：

```json
{
  "iconTheme": "material",
  "iconVariant": "default",
  "bindings": { "ext": { "qqq": "python" }, "name": {} },
  "vlm": { "baseURL": "...", "apiKey": "...", "model": "...", "thinkingType": "disabled", "timeout": 60 }
}
```

自定义绑定也支持内联 SVG（`custom:` 前缀存 `{ box, body }`），这样某个扩展名没有
合适图标时可以直接贴一个自己的 SVG，换机器时随配置一起带走。

## 0.6.6：自包含类型徽标 + 附件条翻页 + 草稿删除同步

### 6. 类型徽标改为自包含实现

0.6.4/0.6.5 的图标直接取自 `app.asar` 内的官方路径数据，等于把插件的显示效果
绑在宿主内部实现上：宿主一升级，路径与配色就可能对不上。本版改为**插件内自带**
一张「扩展名 → 徽标」表，不再读取宿主任何资源：

- 形态：28×28 圆角方块，浅色底 + 同色系深色缩写（`MD` / `PY` / `PDF` / `XLS` …）
- 代码类文件按真实扩展名显示（`app.ts` → `TS`，`main.rs` → `RS`），未知类型回退 `FILE`
- 配色按语义分组：Markdown/代码蓝、Python 靛蓝、JSON 琥珀、YAML 紫、PDF 红、
  PPT 橙、Excel 绿、图片紫、压缩包棕、音频青、其它灰

### 7. 附件条支持滚轮横向翻页与边缘箭头

此前附件条只有 `overflow: auto` + 隐藏滚动条，滚轮不做横向映射，也没有翻页控件，
卡片一多就无法访问。本版补齐：

- 垂直滚轮转为横向平移（`{ passive: false }` 才能 `preventDefault`，
  `deltaMode` 像素/行/页三档换算与官方 `AttachmentRail` 一致）
- 按滚动几何渲染两端圆形箭头，仅在对应方向仍有内容时出现；点击按可视宽度翻页，
  尊重 `prefers-reduced-motion`
- `ResizeObserver` 跟随侧栏/面板尺寸变化重算箭头
- 新增条目自动滚到末尾

### 8. 草稿内删除 chip 时卡片同步消失

此前附件卡只在「发送完成」与「点卡片 ×」两条路径上移除。用户直接在输入框删掉蓝色
`@引用`（退格 / 选中删除 / `Ctrl+A` 删除）时，卡片会残留。

本版新增 `pruneAttached`：每 400ms 读取输入机快照的 `occurrences`，把卡片路径与
当前草稿中仍存在的 chip 投影（`@路径` / `@"路径"`）逐一比对，草稿里已无对应引用的
卡片立即移除。发送完成仍走原有的整条清空分支，两条路径互不干扰。

## 0.6.5：修复拖拽失败（光标显示红色禁止符）

**症状**：把文件从系统拖入窗口，光标变成红色禁止符，松手没有任何反应。

**根因**：插件以 `priority: -100` 覆盖了官方的 `conversation.input.attachments`
槽（官方组件为 `ComposerAttachments`）。官方的拖放处理——包括让浏览器**允许投放**
所必需的 `dragover` → `preventDefault()` 与 `dropEffect` 设置——正是安装在该组件里。
组件被覆盖后不再挂载，而插件自身只监听了 `dragenter` 与 `drop`，于是 `dragover`
无人处理：浏览器拒绝投放，`drop` 事件永不派发。0.6.3 可用是因为当时该槽仍由官方
组件占位。

**修复**：补登 document 级 capture 监听 `dragover`，回调内 `preventDefault()`，
并按输入桥可用性设置 `dropEffect`（可接受为 `copy`，否则 `none`），行为与官方
`drop-events.js` 对齐。

## 0.6.4：附件卡片换成官方样式 + 修复移除引用连带失效

### 4. 附件条与文件卡改为复刻官方 UI

样式来源是本机 `app.asar` 内的 `@deepseek-ai/dsh-client-ui-attachment`：

| 官方位置 | 复刻内容 |
| --- | --- |
| `FileCard` 模块（类前缀 `GjTS2W_`） | 240×64 文件卡、`.5px` 描边、`--dsw-radius-lg` 16px 圆角、14px/500 文件名、12px 三色 meta |
| `AttachmentRail`（类前缀 `Mrat-G_`） | 横向单行、10px 间距、滚动条隐藏、64×64 缩略图、18px 圆形移除按钮（悬停出现，触摸设备常显） |
| `FileTypeIcon` + 主题令牌 | 28px 文档图形（官方 `AA`/`z8` 路径），按扩展名取色：代码/HTML/Markdown 蓝 `#4176e6`、Word `#5686fe`、PDF 红 `#ec1313`、PPT 琥珀 `#f59e0b`、Excel 绿 `#22c55e`、图片紫 `rgb(139,118,246)` |

实现方式：CSS 原文复制进 `lib/client.js`（类前缀改 `dfa-`）并在 `apply()` 中幂等注入
`<style data-plugin-css="dsh-file-attachment-local-fixed">`；组件仍用 `react.createElement`，
不依赖 dsh 内部包。文件卡 meta 采用官方 `fileSizeText` 格式（`1.5KB`，单位无空格）。

### 5. 修复：移除一个附件卡导致其余 @引用 chip 失效

**症状**：草稿里有多个蓝色 @引用 chip 时，点任意卡片的 ×，其余 chip 全部变成不可用。

**根因**：旧实现用 `shell.setDraft(去掉子串的全文)` 清理引用，而 `setDraft` 的实现是
`root.clear()` 后按行重建纯文本段落——所有 chip 节点被拍平为普通文本。

**修复**：改为按 chip 的 detect span 精确删除。每个 chip 在 detect 文本中只占 1 个字符
（`U+FFFC`），投影偏移与 detect 偏移的换算为
`detect = clip − Σ(此前 chip 的 (clipLength−1))`；据此调用 `shell.insertText('', span)`，
走编辑器 `replaceText` 只删该节点，其余 chip 不受影响。无 chip 可匹配（纯文本 @路径）时
同样用 span 替换；仅当宿主没有 `insertText` 才回退到 `setDraft`。

## 安装

```sh
dsh plugin --profile <profile> add github:CDH2026/dsh-file-attachment-local-fixed
```

或本地路径：

```sh
dsh plugin --profile <profile> add <本目录绝对路径>
```

安装后需重启 DeepSeek Harness 桌面应用。

## package 改名说明

包名由 `@wszhoho/dsh-file-attachment` 改为 `dsh-file-attachment-local-fixed`，
原因：上游包名与 npm scope 归 `wszhoho` 所有，不能冒用发布。

改名连带变动的三处（已同步，勿单独修改）：

- `package.json` → `name`
- `cordis.patch.yml` → `insert[].name`（loader 按此名从 profile 的 `node_modules` 解析）
- `lib/client.js` → `window.__ModuleLoader__.load({ id })`

`lib/index.js` 导出的 `name = 'dsh-file-attachment'` 保持原值，它是插件实例标识而非包名。

## 兼容性

- DSH 内核：`>=0.2.0-rc.1 <0.3.0-0`（实测 0.2.1-rc.2）
- Node.js：`>=18`
- `@deepseek-ai/schemastery`：`^3.18.1`

## 许可

MIT，随上游。原项目：https://github.com/wszhoho/dsh-file-attachment
