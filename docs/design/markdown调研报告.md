# 本机 Markdown 解析能力调研

> 调研时间：2026-12-06
> 目的：确认插件能否把 Office/PDF 文档转成 Markdown 交给模型阅读
> 结论：**没有现成的 Markdown 解析程序可调用**（如实汇报，未做勉强拼凑）

---

## 一、结论先行

| 检查项 | 结果 |
| --- | --- |
| PATH 里有 `pandoc` / `markdown` | ❌ 无 |
| 常见安装目录（Program Files / AppData） | ❌ 无 |
| npm 依赖里有 `marked` / `markdown-it` / `micromark` / `remark` | ❌ 无 |
| dsh 应用包内有独立 markdown 解析包 | ❌ 无 |
| dsh 内置 `libreoffice-kit` 支持输出 md | ❌ 不支持（只支持 pdf/xlsx/ods/png/pptx/odt/docx/csv/txt） |

**没有找到可以直接调用的 Markdown 解析器。**

---

## 二、排查过程（供复核）

### 1. 系统级工具
```
which pandoc markdown     → 均不存在
Program Files / AppData   → 无 Pandoc、无 Markdown 安装
```

### 2. npm 依赖
在 `~/.dsh/profiles/desktop/node_modules` 下搜索：
```
marked / markdown / markdown-it / remark / micromark / commonmark / showdown / turndown
→ 全部无匹配
```

### 3. dsh 应用包（app.asar，18303 个文件）
搜索包目录名含 markdown/marked/remark/micromark 的：
```
→ 无
```

按文件内容搜索（排除 >8MB 的巨型 bundle）：
```
mdx-Cmh6b_Ma.js                    140 处  ← 这是 Shiki 语法高亮语言定义里的 mdx，不是解析器
client.pdf.js                       78 处  ← 逐条核对后确认：全部是 Apache License 文本里的
                                            "marked"/"marked or otherwise" 一词，属误报
formatter_worker-entrypoint.js      46 处  ← Prettier 的 markdown 格式化，不是解析入口
其余（session-query-sqlite / session）几处均为零散字符串
```

**特别说明 `client.pdf.js`**：它 7.1 MB，是文档预览组件，一度以为内含 `marked`。
逐条核对后发现 78 处全是许可协议正文（"marked" 作形容词），
`marked.parse` / `import('marked')` / `require("marked")` 等真实调用一个都没有。

### 4. `libreoffice-kit` 的输出格式
它确实在包内（`app.asar.unpacked/dsh/node_modules/@deepseek-ai/libreoffice-kit`，
配套原生引擎 `libreoffice-kit-win32-x64`，含 `bin/`、`program/`），
API 是 `createConverter().convert/renderImages/recalculate`。

支持的后缀（从 `lib/index.js` 统计）：
```
pdf  xlsx  ods  png  pptx  odt  docx  csv  txt
```
**没有 markdown**。（`md` 出现 5 次，逐条核对是韩文字体名 `md솔체`/`md개성체`，误报。）

---

## 三、可行的替代方案（供决策）

按成本从低到高：

### 方案 A：Office → txt（现成能力，零新增依赖）
`libreoffice-kit.convert({ input: 'x.docx', output: 'x.txt' })`
- ✅ 立即可用，无需装任何东西
- ⚠️ 丢失结构（标题、表格、列表全部退化为纯文本）
- ⚠️ 对表格类文档（xlsx）效果差

### 方案 B：Office → PDF → 提取文本层
两步：先 `convert` 成 pdf，再用 PDF 文本提取（需引入 pdfjs 或宿主已有能力）
- ✅ 结构保留得比 txt 好
- ❌ 需要额外的 PDF 解析依赖，插件目前没有

### 方案 C：自带一个轻量 Markdown 解析器（推荐）
注意方向：**这里要的是"生成 markdown"，不是"解析 markdown"**。
插件的实际需求是「把文档变成模型能读的 markdown」，
那需要的是 **文档 → markdown 的转换器**，而不是 markdown → HTML 的解析器。

可选：
- `mammoth`（docx → html/markdown，纯 JS，约 200KB）
- `xlsx` / `exceljs`（xlsx → 结构化数据 → 自行拼 markdown 表格）
- 自己写：docx/xlsx 本质是 zip + XML，用 `fflate` 解压 + 简单 XML 解析即可提取段落/表格
  （`create_1mb_ExcelFile.py` 那个测试文件就是手写 OOXML 的，结构很规整）

### 方案 D：接入外部 pandoc（需用户安装）
- ✅ 质量最好
- ❌ 需要用户自己装，不能开箱即用

---

## 四、我的建议

**不做"调用本机 markdown 程序"这件事，因为那个程序不存在。**

如果目标是「让模型能读 Office 文档」，正确的技术路线是：

1. **先做 docx / xlsx 的自解析**（方案 C 的自写版本）
   - 它们就是 zip + XML，`node:zlib` 就能解，不需要任何新依赖
   - 插件的宿主侧已经在 Node 里跑，直接读文件即可
   - 产出结构化 markdown（标题/段落/表格）

2. **PDF 另算**：需要文本层提取，建议复用 dsh 是否已有 pdfjs
   （待确认，本轮没查到）

3. **pptx / epub** 优先级低，可后续

---

## 五、未验证项（如实标注）

- dsh 前端是否有内联的 markdown **渲染器**（用于聊天气泡）——
  有的话也只解决"显示"，不解决"文档转 markdown"
- PDF 文本提取能力是否存在，本轮未系统排查
- `libreoffice-kit` 能否从插件直接调用（它需要 Node ≥22.19，
  而插件声明的是 ≥18；且它是 `@deepseek-ai/` 包，插件目录内解析不到，
  可能需要经宿主路由代理）—— 这一点在 HANDOFF §7 B 里也标为待验证
