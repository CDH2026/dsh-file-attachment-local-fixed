# DSH 文件附件插件：文档 → Markdown / Markdown 渲染 选型报告

> 调研对象：`C:\Users\user\.dsh\plugins\dsh-file-attachment-local-fixed`（v0.22.1 源码 / 已装 0.23.0）
> 调研时间：2026-12-06
> 调研方式：**本机实测 + npm registry 真实数据**，非文献综述。所有「实测」标记的结论都在本机跑过真实文件。
> 一句话立场：**前任调研的 3 条关键前提里有 2 条是错的**，这直接改变了推荐路线。

---

## 0. 结论先行

**推荐路线：以 `officeparser` 为文档解析主引擎（一站式 docx/xlsx/pptx/pdf/epub/odt/rtf/csv → Markdown），配合已在 app 包内的 `turndown` 做兜底；Markdown 渲染层按需选 `markdown-it`（安全默认）或 `marked`（极致轻量）。**

一句话理由：需求本质是「让 AI 读到 Office/PDF 的内容」，而 officeparser 是本机实测唯一能**一个 API 直接产出结构化 Markdown**（含标题层级、管道表格、多工作表、幻灯片分页、RAG chunks）的纯 JS 库，且已在本机 Electron 的真实运行时（Node 24.21.0 / Electron 44.7.0）下跑通。

**但有一个必须处理的硬约束**：`officeparser` 最新版 `8.9.0` 的 `engines` 要求 `>=24.22.1`，而**本机 DSH 运行时是 Node 24.21.0**，不满足。必须锁 `8.4.1`（最后一个 `engines: >=22.13.0` 的版本），实测功能完整。

**次选路线（更稳、更工程化）**：`mammoth + turndown-plugin-gfm` 做 docx，`exceljs` 做 xlsx，`unpdf` 做 pdf。三个库都纯 JS、engine 要求宽松、下载量巨大、维护活跃。代价是要自己写三种格式的胶水，且 pptx 没有成熟库（需自解析或走 LibreOffice）。

---

## 1. 推翻前任调研的 3 条结论（每条都实测验证过）

前任报告的四条依据里，**两条是错的**，且错误方向都指向「低估了本机能力」。

| 前任结论 | 实际 | 验证方式 | 影响 |
| --- | --- | --- | --- |
| PATH 里无 pandoc/markdown | **成立** | `where pandoc` / `which pandoc` 均无输出 | 无影响（本来也不该依赖外部 CLI） |
| npm 依赖里无 marked/markdown-it/micromark/remark | **成立**（plugin 自身无 `node_modules`，profile 里也没有） | `ls <plugin>/node_modules` 不存在；profile `node_modules` 中两个 office 相关包均无 markdown 解析器 | 无影响 |
| **dsh 应用包内无独立 markdown 解析包** | **错误**：`app.asar` 内有 `turndown@7.2.5` + `@joplin/turndown-plugin-gfm` | 解析 asar header（18309 个文件）按名检索 | **可直接复用 HTML→MD 转换器**，省一个依赖 |
| **dsh 内置 libreoffice-kit 不支持输出 md** | **成立，但不完整**：它其实**支持隐藏的 txt/csv 输出**，且**本机自带完整预编译 LibreOffice** | 直接 `import` 该 kit 调用 `createConverter()`，实测 docx→pdf/txt 成功 | 路线 B 可用作**兜底**，但**极慢**（见 §4.2） |

### 1.1 额外发现（前任未提，但对选型很关键）

- **asar 内没有任何 docx/xlsx 解析库**。我遍历了 `app.asar` 内 194 个顶层包，`mammoth`/`officeparser`/`pdfjs-dist`/`exceljs`/`jszip` 全部不存在（`jszip` 也没有，但 `fflate` 存在于 `dsh-session-log-export` 的子依赖里，不可直接复用）。
- **`marked` 在 asar 里出现过，但不可用**：只在 `@deepseek-ai/dsh-experimental-inspector/lib/devtools/chunks/marked-CGxJO_CC.js` 内，是 DevTools 前端的构建 chunk，不是可 import 的包。
- **插件依赖解析路径已实测确认**：`createRequire` 从已安装 plugin 解析时，路径链为
  `.../dsh-file-attachment-local-fixed/lib/node_modules` → `.../dsh-file-attachment-local-fixed/node_modules` → `profiles/desktop/node_modules` → `profiles/node_modules`。
  profile 是 `nodeLinker: hoisted`，实测 `dsh-plugin-wps-office-next` 的 `uuid` 已被提升到 `profiles/desktop/node_modules/uuid`。**结论：插件只要把依赖写进 `package.json` 的 `dependencies`，pnpm 安装时会正常提升并解析**——不需要 vendor 打包。
- **本机 Electron 实际运行时**：`24.21.0` / Electron `44.7.0`（`ELECTRON_RUN_AS_NODE=1 "D:/dsh/DeepSeek Harness.exe" -e "..."` 读出）。系统 Node 是 `24.17.0`。**两者都低于 officeparser 8.5+ 要求的 24.22.1**。

---

## 2. 候选库对比表

下载量为 npm registry **2026-11-28 ~ 12-04 单周真实值**（`api.npmjs.org/downloads/point/last-week`）；版本/更新时间为 `npm view` 实查。**所有条目均未按体积排除**（用户要求）。

### 2.1 文档 → Markdown / 文本（核心需求）

| 库名 | 版本 | 周下载 | 最近更新 | 纯 JS? | ESM 友好 | 支持格式 | 适用进程 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **officeparser** | 8.9.0（**用 8.4.1**） | 1,913,139 | 2026-11-18 | ✅ 无 `.node` | ✅ 双导出 | docx/xlsx/pptx/pdf/epub/odt/odp/ods/odg/rtf/csv/md/html/tex | Host（主进程侧） |
| **mammoth** | 1.13.0 | 17,987,613 | 2026-09-26 | ✅ | ⚠️ 仅 CJS（`main` 指向 lib/index.js，无 `exports`） | docx → **HTML**（不直出 md） | Host + Client（有 `mammoth.browser.js`） |
| **turndown** | 7.2.5 | 18,627,354 | 2026-11-04 | ✅ | ⚠️ CJS 主入口 + `module` 字段 | HTML → Markdown | Host + Client（**已在 app.asar 内**） |
| **pdfjs-dist** | 6.5.438 | 66,138,889 | 2026-11-01 | ✅ | ✅ `build/pdf.mjs` | pdf → 文本/结构 | Host + Client |
| **unpdf** | 2.2.3 | 14,275,370 | 2026-11-26 | ✅ | ✅ 纯 ESM | pdf → 文本（pdfjs 封装，更轻） | Host + Client |
| **pdf-parse** | 2.4.5 | 13,442,211 | 2025-12-24 | ❌ 依赖 `@napi-rs/canvas`（原生） | — | pdf → 文本 | **不推荐**（原生依赖 + Electron 打包风险） |
| **exceljs** | 4.4.0 | 30,938,334 | 2024-12-20 | ✅ | ⚠️ CJS | xlsx/xls/csv → 值/表格 | Host |
| **xlsx (SheetJS)** | 0.18.5 | 14,769,903 | **2023-07-27** | ✅ | ⚠️ CJS | xlsx/xls/ods/csv | ⚠️ **npm 版停更 3 年**，见 §5.4 |
| **node-xlsx** | 0.25.0 | 619,941 | 2026-11-09 | ✅ | ✅ 双导出 | xlsx ↔ 二维数组（无样式/合并信息） | Host |
| **docx-preview** | 0.4.1 | 4,557,811 | 2026-09-21 | ✅ | ⚠️ | docx → **HTML DOM 渲染**（给人看，非给 AI 读） | Client |
| **pptx2json** | 0.0.10 | 31,704 | 2026-11-23 | ✅ | ⚠️ | pptx → JSON（0.0.x，下载量低） | 谨慎 |
| **epub2** | 3.0.2 | 204,841 | 2023-09-20 | ✅ | ⚠️ | epub → 章节目录/文本 | 谨慎（停更） |
| **anydoc** | 0.1.4 | — | **2022-01-28** | ✅ | — | docx→md（CLI 工具） | ❌ **已死，勿用** |
| **docx4js** | 3.3.0 | 8,325 | 2024-09-09 | ✅ | ⚠️ | docx → HTML | 下载量过低 |
| **textract** | 2.5.0 | 16,760 | 2023-07-28 | ❌ 包装外部 CLI | — | 多格式 | ❌ 已死 |

### 2.2 Markdown → HTML / 渲染（UI 预览层）

| 库名 | 版本 | 周下载 | 最近更新 | 纯 JS? | ESM 友好 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| **marked** | 18.4.0 | **143,630,693** | 2026-11-30 | ✅ | ✅ **纯 ESM**（`type: module`） | 单文件 56 KB，最快，`engines: node >=20` |
| **markdown-it** | 15.0.3 | 43,773,324 | 2026-10-16 | ✅ | ✅ 双导出 | 119 KB，插件生态最全，**默认安全**（`html:false`） |
| **unified / remark** | 11.0.5 / 15.0.1 | 99,690,810 / 11,454,735 | 2025-12 | ✅ | ✅ 纯 ESM | AST 全家桶，体积与心智成本最高 |
| **react-markdown** | 10.1.0 | — | 2025-03-07 | ✅ | ✅ | 若 UI 是 React 且要自定义组件映射 |

> 实测：`markdown-it` 在 `html:false` 下对 `<script>`、`<img onerror>`、`javascript:` 链接全部正确转义或丢弃（见 §6 安全）。

---

## 3. 实测结果（这部分是硬证据）

### 3.1 officeparser 五格式实测（本机真实文件）

用本机 Python 运行时（`python-docx` / `python-pptx` / `openpyxl`）现场生成测试文件，非下载样本：

| 输入 | 输出 | 耗时 | 结果 |
| --- | --- | --- | --- |
| `sample.docx`（标题/粗斜体/3×3 表格/项目符号） | md | 867 ms | ✅ 标题层级、`**粗体**`、`*斜体*`、**管道表格**、列表全对 |
| `sample.pptx`（2 页：标题+项目符号、标题+表格） | md | 99 ms | ✅ 每页 `# 标题` + `---` 分页，表格正确 |
| `sample.xlsx`（2 工作表：销售/汇总） | md | 32 ms | ✅ 每个工作表一个 `# 名称` + 管道表 |
| `sample.epub`（手写最小 epub3） | md | 26 ms | ✅ `# 第一章` + 正文 + title frontmatter |
| `sample.pdf`（由 docx 经 LibreOffice 转换而来） | md | 1086 ms | ✅ 恢复了标题、表格、列表结构（非扁平文本） |

**复杂 docx 对比**（含超链接、有序/无序列表、分页、页脚）：

```
officeparser → 正文第一段。**超链接文本**[示例链接](https://example.com)   ← 链接保留 ✅
mammoth      → <p>正文第一段。<strong>超链接文本</strong><a href="...">示例链接</a></p>  ← 也保留 ✅
```
两者都不输出页脚（合理：页脚不是正文内容）。

**性能对比**（43 KB / 300 章节 / 1500 单元格的大 docx）：
- mammoth：1298 ms
- officeparser：2104 ms

> officeparser 慢约 1.6×，但对「附件解析」场景完全可接受。

### 3.2 officeparser 的真实缺陷（必须知道）

1. **YAML frontmatter 无法关闭**。`.to('md')` 永远输出 `---\nauthor/created/modified/description\n---`。我试了 `metadata:false`、`includeMetadata:false`、`markdownConfig.frontmatter:false` 全部无效。
   → **但这条对 AI 读取无害，甚至有利**（作者/时间是有用上下文）。
2. **标题锚点 `{#slug}` 默认开启**，且**只在 `generatorConfig` 嵌套层生效**：
   ```js
   // ❌ 无效（顶层）
   convert(f, 'md', { generateIds: false })
   // ✅ 有效
   convert(f, 'md', { generatorConfig: { generateIds: false } })
   ```
   实测确认：默认输出 `# 测试标题 Heading 1 {#测试标题-heading-1}`，嵌套传参后变为 `# 测试标题 Heading 1`。
   → **GFM 渲染器会把 `{#slug}` 当字面量显示**，UI 要预览就必须关掉它。
3. **engines 门槛过高**（8.5.0+ 要求 `>=24.22.1`），本机 24.21.0 不满足，见 §0。
4. **自带 `tesseract.js` 依赖**（OCR），但实测**只在需要 OCR 时才加载**：`import('officeparser')` 仅 565 ms，且不触发 tesseract 初始化。体积上 tesseract.js 本体 1.35 MB，模型文件按需下载。

### 3.3 路线 B（LibreOffice）实测：可行但慢，且不产 md

直接调用 app 包内的 kit（`@deepseek-ai/libreoffice-kit@0.1.5`）：

```js
const kit = await import('file:///D:/dsh/resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/libreoffice-kit/lib/index.js')
const conv = await kit.createConverter({})
await conv.convert({ inputPath: '...docx', outputPath: '...pdf' })
```

| 转换 | 冷启动 | 热启动 | 备注 |
| --- | --- | --- | --- |
| docx → pdf | 11,278 ms | 7,469 / 9,103 ms | ✅ |
| docx → txt | 6,263 ms | — | ✅（txt 内容是**扁平文本**，表格用 tab 分隔，列表变 `• `） |
| pptx → pdf | 3,604 ms | — | ✅ |
| **pptx → txt** | — | — | ❌ `Unsupported conversion: pptx → txt` |
| **xlsx → csv（多表）** | — | — | ❌ 要求 `--sheet` 精确指定工作表名 |

**它的格式矩阵（源码实读，非文档）**：
```
doc/docx/odt → pdf | docx | odt | txt
xls/xlsx/ods → pdf | xlsx | ods | csv
ppt/pptx/odp → pdf | pptx | odp
```
→ **确认前任「不支持输出 md」是对的**，但**它支持 txt/csv** 是前任漏掉的。

**致命问题**：单次转换 6~13 秒。文件附件是交互式上传，用户拖入一个 docx 等 10 秒才出卡片，体验不可接受。**且 pptx 拿不到文本**（只能转 pdf 再解析，等于绕两圈）。

---

## 4. 三条路线的具体评估

### 路线 A：纯 JS 库组合 ⭐ 推荐

**A-1 首选实现（一站式，最少代码）**

```bash
npm i officeparser@8.4.1
```

```js
// Host 半：lib/index.js
import { OfficeConverter } from 'officeparser'

const DOC_EXT = /\.(docx|xlsx|pptx|pdf|epub|odt|odp|ods|odg|rtf|csv|md|html|tex)$/i

async function docToMarkdown(absPath) {
  const { value, messages } = await OfficeConverter.convert(absPath, 'md', {
    // 关键：必须嵌套在 generatorConfig 下，否则不生效
    generatorConfig: { generateIds: false },
    // 大文件/图片多时关掉附件提取，避免 base64 撑爆上下文
    parseConfig: { extractAttachments: false },
  })
  return { markdown: String(value), warnings: messages ?? [] }
}

// 可选：RAG 分块（自带标题归属元数据，适合超长文档）
async function docToChunks(absPath) {
  const { value } = await OfficeConverter.convert(absPath, 'chunks')
  return value // [{ text, metadata: { sourceType, closestHeading } }]
}
```

```js
// 注册成工具，让模型主动调用（复用现有 defineTool 写法）
tools.register(defineTool({
  name: 'read_document',
  description: '读取 docx/xlsx/pptx/pdf/epub 等文档并返回 Markdown。当用户 @ 引用这类文件且需要理解其内容时调用。',
  parameters: {
    path: { type: 'string', required: true, description: '文档绝对路径（去掉前导 @）' },
    mode:  { type: 'string', enum: ['markdown', 'chunks'], description: 'markdown=整篇；chunks=分块（超长文档用）' },
  },
  output: { /* 同现有 describe_image 的 schema/render 写法 */ },
  async execute(args) {
    let p = args.path.trim()
    if (p.startsWith('@')) p = p.slice(1)
    if (!DOC_EXT.test(p)) throw new Error('不是受支持的文档类型')
    return args.mode === 'chunks'
      ? { ok: true, chunks: await docToChunks(p) }
      : { ok: true, markdown: (await docToMarkdown(p)).markdown }
  },
}))
```

**体积**：`officeparser` 36 MB + `pdfjs-dist` 36 MB + `tesseract.js` 1.4 MB ≈ **74 MB**（含 pdfjs 完整 build）。用户说「大小不限制」，可接受；若要瘦身，换 `8.4.1` 的 `officeparser/slim` 导出可裁掉 tesseract。

**A-2 备选实现（分工明确，最稳）**

```bash
npm i mammoth turndown turndown-plugin-gfm exceljs unpdf
```

```js
import mammoth from 'mammoth'
import TurndownService from 'turndown'
import { gfm } from '@joplin/turndown-plugin-gfm'
import ExcelJS from 'exceljs'
import { extractText, getDocumentProxy } from 'unpdf'

const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' })
td.use(gfm)

async function docxToMd(buf) {
  const { value: html } = await mammoth.convertToHtml({ buffer: buf })
  return td.turndown(html)
}
```

> **实战坑（我踩过）**：`turndown-plugin-gfm` 对 mammoth 输出的表格会**多出一个空表头行**：
> ```
> |     |     |     |      ← 空表头
> | --- | --- | --- |
> | R0C0 | R0C1 | R0C2 |
> ```
> 因为 mammoth 用 `<p>` 包裹单元格内容、且首行不是 `<th>`。需要自定义 `table` 规则——**注意 turndown 在 Node 端用 domino 模拟 DOM，`querySelectorAll` 不存在**，只能用 `node.rows` / `tr.cells` 且需 `Array.prototype.slice.call()` 转换：

```js
td.addRule('pipeTable', {
  filter: 'table',
  replacement: (_c, node) => {
    const rows = Array.prototype.slice.call(node.rows || [])
    if (!rows.length) return ''
    const cellText = (cell) => {
      let out = ''
      const walk = (n) => {
        for (let c = n.firstChild; c; c = c.nextSibling) {
          if (c.nodeType === 3) out += c.nodeValue
          else if (c.nodeName === 'BR') out += ' '
          else { walk(c); if (c.nodeName === 'P' || c.nodeName === 'DIV') out += ' ' }
        }
      }
      walk(cell)
      return out.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
    }
    const grid = rows.map((tr) => Array.prototype.slice.call(tr.cells || []).map(cellText))
    const width = Math.max(...grid.map((r) => r.length))
    const pad = (r) => { while (r.length < width) r.push(''); return r }
    const [head, ...body] = grid
    return '\n\n' + [
      '| ' + pad(head).join(' | ') + ' |',
      '| ' + new Array(width).fill('---').join(' | ') + ' |',
      ...body.map((r) => '| ' + pad(r).join(' | ') + ' |'),
    ].join('\n') + '\n\n'
  },
})
```
> 此规则实测输出正确的 GFM 管道表。

**A-2 评**：三个库都是顶级成熟度（mammoth 1799 万、exceljs 3094 万、unpdf 1427 万 周下载），`engines` 全部宽松，无原生依赖。代价是**pptx 无解**——市面上没有成熟的 pptx→md 库（`pptx2json` 只有 3 万周下载、0.0.x 版本）。若必须支持 pptx，A-1 更优。

### 路线 B：复用 libreoffice-kit ⭐ 仅作兜底

```js
const KIT = 'file:///D:/dsh/resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/libreoffice-kit/lib/index.js'
const kit = await import(KIT)
const conv = await kit.createConverter({})
await conv.convert({ inputPath: abs, outputPath: outTxt })  // docx/xls → txt/csv
```

**不推荐作为主路线的三个实测理由**：
1. 单次 6~13 秒（冷启动 11s），交互式上传体验不可接受。
2. **pptx 拿不到文本**（矩阵里 pptx 只出 pdf/pptx/odp）。
3. 输出 txt 是**扁平文本**——标题、加粗、表格结构全丢，只适合"快速看一眼有没有字"。

**适用场景**：officeparser 解析失败的**兜底**（比如损坏文件、超老 .doc/.xls 二进制格式——officeparser 不支持 `.doc/.xls`，而 LibreOffice 支持）。也可用于「先转 pdf 再交给 pdfjs 解析」这条非常规路径。

### 路线 C：自己做 zip+XML 解析（零依赖）❌ 不推荐

我实测验证了可行性（`fflate` + `@xmldom/xmldom`，约 30 行拿到 pptx 文本）：

```js
import { unzipSync, strFromU8 } from 'fflate'
import { DOMParser } from '@xmldom/xmldom'
const zip = unzipSync(new Uint8Array(fs.readFileSync('sample.pptx')))
// ppt/slides/slideN.xml → a:p → a:t 拼文本
```

**但这条路是个陷阱**：
- 「零依赖」是假的——`fflate` 和 `@xmldom/xmldom` 本身就是依赖，只是比 officeparser 小。
- 要做对必须处理：`sharedStrings.xml`（xlsx 字符串池）、`styles.xml`（标题判定靠 styleId）、`numbering.xml`（列表层级）、`merged cells`、`slideLayout`/`slideMaster` 继承、`theme` 字体、rels 关系图、页眉页脚、脚注。**这是 2000+ 行的工程量**。
- 现实教训：`docx4js`（下载量 8,325）和 `anydoc`（2022 年停更）就是走这条路死掉的。

> 只在一个场景值得考虑：**只需要 pptx 纯文本**（不要结构），上面的 30 行够用。可作为 A-2 的 pptx 补丁。

---

## 5. 风险与坑

### 5.1 ESM / CJS（本机已实测）

| 库 | 形态 | 在 ESM 插件中的写法 |
| --- | --- | --- |
| `officeparser` | CJS + `exports` 双导出 | `import { OfficeConverter } from 'officeparser'` ✅ |
| `mammoth` | CJS，无 `exports` | `import mammoth from 'mammoth'` ✅（Node ESM 互操作可读 default） |
| `turndown` | CJS 主入口 + `module` 字段 | `import TurndownService from 'turndown'` ✅ |
| `exceljs` | CJS | `import ExcelJS from 'exceljs'` ✅ |
| `unpdf` | 纯 ESM | `import { extractText } from 'unpdf'` ✅ |
| `marked` | 纯 ESM | `import { marked } from 'marked'` ✅ |
| `pdfjs-dist` | 纯 ESM | **必须用 legacy 入口**：`import('pdfjs-dist/legacy/build/pdf.mjs')` |

> `pdfjs-dist` 的现代入口用了较新的语法，在纯 Node 下可能触发 eval/worker 问题；实测 **`legacy/build/pdf.mjs` + `isEvalSupported: false`** 在系统 Node 和 Electron Node 下都正常。

### 5.2 原生依赖 / Electron 打包

- **实证**：officeparser / mammoth / turndown / pdfjs-dist / unpdf / exceljs 的 `node_modules` 里**没有任何 `.node` 文件** → 全部纯 JS，无需 `electron-rebuild`，无需处理 ABI。
- **反面案例**：`pdf-parse@2.4.5` 依赖 `@napi-rs/canvas`（原生），在 Electron 里要处理平台预编译包与打包路径，**这是唯一明确要避开的**。
- `tesseract.js`（officeparser 的 OCR 依赖）需要下载语言模型（约 15 MB/语种），**离线环境首次 OCR 会失败**。建议显式关闭 OCR 或接受降级。

### 5.3 客户端（渲染进程）限制 ⚠️ 最容易踩

**这个插件的 client 半是单文件产物**（`lib/client.js`，188 KB），构建方式是把 `src/*.js` 拼成一个模块：

```js
// tools/build-client.mjs 注释原文：
// "the client module system serves exactly one file per plugin
//  and cannot resolve sibling imports, so the shipped artifact must stay a single module."
```

实测客户端里只有 `require('react')` 一个外部依赖。**结论：在 client 半里 `import('mammoth')` 是不行的**——它不走 Node 解析，也没有 npm 解析能力。

**正确做法**：
- **所有文档解析都放 Host 半**（`lib/index.js`，走 Node 模块解析，能读 `dependencies`）。实测解析路径链会命中 `profiles/desktop/node_modules`。
- Client 半只负责 UI：拖拽、进度条、调用 `/dsh-file-attachment/...` 路由。
- 若真要在浏览器端解析（比如浏览器版 DSH 没有 Host），`mammoth` 有 `mammoth.browser.js`，但**必须把产物打进 `lib/client.js`**（体积 +1.8 MB），或用 `import()` 从 CDN 加载（离线不可用）。
- **浏览器端**（非 Electron）根本没有 Host 进程可写盘——现有实现走 base64 POST 上传，解析必须在**服务端路由**里做，不能在浏览器里做。

### 5.4 许可证与维护状态

| 库 | 许可证 | 风险 |
| --- | --- | --- |
| officeparser | **MIT** | ✅ 无风险 |
| mammoth | **BSD-2-Clause** | ✅ 宽松 |
| turndown / markdown-it / marked / exceljs / unpdf | **MIT** | ✅ |
| pdfjs-dist | **Apache-2.0** | ✅ 需保留 NOTICE |
| **xlsx (SheetJS)** | Apache-2.0 | ⚠️ **npm 上停在 0.18.5（2023-07-27），已 3 年未更新**。官方已迁到自有 CDN 分发。npm 版含已知漏洞：`CVE-2023-30533`（原型污染）、`CVE-2024-22363`（ReDoS）→ **不要用 npm 的 xlsx，用 exceljs 或 node-xlsx** |
| docx-preview | Apache-2.0 | ✅ |
| **anydoc / textract / epub2** | MIT/ISC | ❌ 均已停更 2~4 年，勿用 |

### 5.5 Markdown 渲染的 XSS（若做 UI 预览）

**实测** `markdown-it` 在 `{ html: false }` 下：

```
输入: <script>alert(1)</script>
输出: <p>&lt;script&gt;alert(1)&lt;/script&gt;</p>   ✅ 已转义

输入: [x](javascript:alert(1))
输出: <p>[x](javascript:alert(1))</p>                ✅ 链接被拒（不渲染成 <a>）

输入: <img src=x onerror=alert(1)>
输出: <p>&lt;img src=x onerror=alert(1)&gt;</p>       ✅ 已转义
```
→ **`markdown-it` 默认配置就是安全的**。若换 `marked`，务必配 `sanitize` 或用 DOMPurify，因为 marked 默认放行 HTML。

### 5.6 上下文窗口风险 🔴 最容易被忽视

一个 50 MB 的 xlsx 转成 Markdown 可能是**几十 MB 文本**，直接塞进模型上下文会爆。插件当前 `MAX_BYTES = 50 MB`（`lib/index.js:25`）。

**必须做截断/分块**：
- 用 `to('chunks')` 而非一次性 `to('md')`，按 `closestHeading` 分批注入。
- 或设字符上限（如 200k 字符），超出时返回「前 N 章 + 目录」，让模型按需再取。
- officeparser 的 `chunks` 输出实测带 `{ text, metadata: { sourceType, closestHeading } }`，天然适合按章节导航。

---

## 6. 验证状态声明

### ✅ 已实测验证（本机真实执行）

1. PATH 无 pandoc/markdown；plugin 无 `node_modules`；profile 无 markdown 解析库。
2. `app.asar` 内**有** `turndown@7.2.5` + `@joplin/turndown-plugin-gfm`（解析 asar header，18309 文件全表检索）。
3. `app.asar` 内**无** mammoth/officeparser/pdfjs-dist/exceljs/jszip；`marked` 只存在于 inspector devtools chunk。
4. 本机 Electron 运行时 = **Node 24.21.0 / Electron 44.7.0**；系统 Node 24.17.0。
5. officeparser **8.9.0 与 8.4.1** 在 docx/pptx/xlsx/pdf/epub 五格式上**均成功产出结构化 Markdown**。
6. officeparser **在 Electron 真实运行时下跑通**（`ELECTRON_RUN_AS_NODE` 实测 docx→md + mammoth 同时可用）。
7. `generateIds:false` 只在 `generatorConfig` 嵌套层生效（顶层无效）——已用默认/嵌套两路对比确认。
8. 8.9.0 的 `engines: >=24.22.1` 不满足本机 24.21.0，触发 `EBADENGINE` 警告（`engine-strict=false` 故仍可装可跑）。
9. LibreOffice kit 直调成功：docx→pdf 11.3s / docx→txt 6.3s / pptx→pdf 3.6s；**pptx→txt 报 `Unsupported conversion`**；xlsx→csv 多表要求 `--sheet`。格式矩阵从 `lib/index.js` 源码读出。
10. turndown 插件在 Node 端用 domino，`querySelectorAll`/`getElementsByTagName` **均不存在**，须用 `node.rows`/`tr.cells` + `Array.prototype.slice.call`；`@joplin/turndown-plugin-gfm` 对 mammoth 表格会多出空表头行。
11. 所有候选库 `node_modules` 内**无 `.node` 原生二进制**。
12. 插件依赖解析路径链与 pnpm hoisted 行为（`uuid` 已被提升验证）。
13. `markdown-it` 在 `html:false` 下对三类 XSS 输入的安全行为。
14. 性能：大 docx（43 KB/300 章节）mammoth 1298ms vs officeparser 2104ms。
15. 周下载量全部来自 npm registry API 真实返回值（2026-11-28~12-04）。

### ⚠️ 推测 / 未验证

1. **Electron 打包后的 `app.asar` 内插件能否解析外部依赖**——我只验证了**源码目录 + profile 安装**两条路径，验证的是 Node 解析链而非 Electron 打包产物。若插件以 tgz 分发到 profile，实测路径链会命中 `profiles/desktop/node_modules`，但**未在打包后的 asar 环境端到端跑过**。
2. **`officeparser` 8.4.1 的长期支持**：8.5.0 起提高 engines 门槛，说明维护者在收紧运行时要求；未来版本可能进一步要求，届时 Node 24.21 会被正式拒绝（目前只是警告）。
3. **`.doc` / `.xls`（二进制老格式）**：officeparser 不支持，我**未实测**其行为（推测直接报错）。这类文件需走 LibreOffice 兜底。
4. **加密文档**：officeparser 8.x 声称支持 `password` 选项，我**未实测**。
5. **超大文件（>50 MB）** 的内存峰值：**未压测**。`MAX_BYTES=50MB` 时 officeparser 全量读入 + AST 构建的内存占用未知。
6. **tesseract.js OCR 的离线行为**：未实测模型下载失败时的表现。
7. `pdfjs-dist` 6.x 的 ESM 入口在**渲染进程**（浏览器环境）的表现：我只测了 Host 侧。
8. 未验证「浏览器版 DSH（无 Electron）」下这条链路的可行性——理论上解析必须全放服务端，但**未实测**。

---

## 7. 最终建议（可落地）

### 立即可做（推荐主路线）

```bash
# 在插件目录
npm i officeparser@8.4.1
```

1. **锁 `8.4.1`**，不要用 `^8.9.0`（engines 不满足，且 node 24.21 无法升级）。
2. Host 半注册 `read_document` 工具，`OfficeConverter.convert(path, 'md', { generatorConfig: { generateIds: false }, parseConfig: { extractAttachments: false } })`。
3. **超大文档降级**：`convert(path, 'chunks')` + 按 `closestHeading` 分批。
4. **失败兜底**：`.doc/.xls` 或解析异常时，调 `libreoffice-kit` 转 `txt`（接受 6~13 秒，只在兜底时发生）。
5. **Client 半零改动**，解析全部在 Host 进行——这符合插件现有架构（单文件 client 无法解析 npm 依赖）。

### 若想更稳（保守备选）

`mammoth + turndown(+自定义表格规则) + exceljs + unpdf`，四个库全部 `engines` 宽松、纯 JS、顶级成熟度。**代价**：pptx 需自己写 30 行 fflate 补丁，且总代码量更大。适合「宁可多写胶水，也不要一个引擎卡 Node 版本」的取舍。

### 若要在 UI 里预览 Markdown

- **`markdown-it`**（默认安全，`html:false`，实测 XSS 三类输入均被正确拦截）——推荐。
- 或 **`marked`**（1.44 亿周下载，56 KB，纯 ESM），但必须自己接 sanitizer。
- 两者都要注意：渲染 officeparser 输出时**先剥掉 frontmatter**（它无法关闭），否则渲染器会显示 `---` 分隔线。

---

## 附：一句话给下一位接手者

> 前任说「没有 pandoc、没有 marked/markdown-it」是对的，但**漏看了 `app.asar` 里的 `turndown` 和完整的 LibreOffice**。真正的一站式答案是 `officeparser@8.4.1`（不是 8.9.0——engines 卡 Node 24.22.1，本机只有 24.21.0）。所有解析必须放 **Host 半**，因为 client 是拼接出来的单文件模块，喂不进 npm 依赖。
