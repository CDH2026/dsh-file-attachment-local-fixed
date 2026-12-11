# dsh-file-attachment-local-fixed

[![CI](https://github.com/CDH2026/dsh-file-attachment-local-fixed/actions/workflows/ci.yml/badge.svg)](https://github.com/CDH2026/dsh-file-attachment-local-fixed/actions/workflows/ci.yml)

**DeepSeek Harness（DSH）文件附件插件**：拖入 / `Ctrl+V` 粘贴 / 📎 按钮上传任意文件（不限扩展名、支持多文件），
图片与文档统一落盘到 `.dsh-file-attachment/` 并以 `@绝对路径` 引用发送；输入框附件条与聊天区附件卡复刻官方样式，
图片内联缩略图、聊天区可点击放大；非多模态模型下图片可走可配置的 VLM 识图回填中文描述。

当前版本 **0.29.5**。测试与构建由 CI 门禁，本地一条命令复现：

```sh
npm run gate     # build + 全部 17 套回归测试，失败即非 0 退出
```

> [!NOTE]
> 本仓库已从"上游本地修复分支"转为**独立 fork**（见 [ADR-0001](docs/adr/ADR-0001-从本地修复转为独立-fork.md)）。
> `experiment/polling-to-subscription` 的探索性工作已合入 `main`；
> 文件夹支持、Markdown 渲染等能力仍在规划/设计阶段（见文末「未实现 / 进行中」）。

> [!TIP]
> **接手本项目请先读 [`HANDOFF.md`](HANDOFF.md)**，文档总索引见 [`docs/README.md`](docs/README.md)，
> 架构决策见 [`docs/adr/`](docs/adr/README.md)。

## 功能一览

- **多入口上传**：拖拽入窗、剪贴板粘贴（截图 / 长文本 / 文件夹）、原生 📎 按钮；文件夹递归平铺（上限 500）。
- **零拷贝与落盘**：桌面端可直接引用原路径（zero-copy，可切 copy）；浏览器端强制落盘副本，按 `工作区根 + sha256 + 文件名` 去重。
- **附件卡片与 chip**：附件条横向翻页、64×64 缩略图 / 240×64 文件卡 / 28px 类型图标 / 悬停移除按钮；
  移除单个引用按 Lexical chip 的 detect span 精确删除，不拍平其余 `@` chip。
- **生命周期管理**：占位式上传 + 失败重试、并发上传与删除解耦、失效探测与「已失效」标记、孤儿副本回收、会话切换保留判断。
- **图标主题**：内置 material / vscode / seti 三套主题与多套变体，适配器驱动，未知类型回退扩展名徽标。
- **VLM 识图**：非多模态模型下，图片自动调用可配置的 OpenAI 兼容 VLM 生成中文描述回填草稿。
- **可打开文件**：已发出的 chip 单击用系统默认程序打开，Ctrl/⌘+单击在文件管理器定位；侧边栏打开文本卡片。
- **审计与可观测**：可开关审计日志（配置项或环境变量），`/audit` 路由读最近记录；客户端审计通道攒批上报。
- **跨端**：支持 PC 与移动端浏览器。

## 修复的上游缺陷

1. **settings 服务 API 变更导致启动报错**：DSH 0.2.1-rc.2 的 settings 改为 `SettingsForms`，
   不再有 `register(ns, schema, options)`。改为能力探测，无 `register` 时静默跳过。
   （此版本「设置 → 文件附件」卡片不出现，其余功能不受影响；配置文件位于 `~/.dsh/file-attachment.json`。）
2. **路由不随 fiber 释放导致启用失败**：`webServer.register()` 返回的 disposer 原先被丢弃，
   禁用后重启用抛 `duplicate prefix route "/dsh-file-attachment"`。改用 `ctx.effect()` 包裹。
3. **鲁棒性加固**：`apply()` 内各子系统独立 `safeCall` 降级，单点失败只告警跳过，不拖垮整插件；
   路由守卫同时拦截 `null` 与缺少 `register` 方法的情况。

## 安装

```sh
dsh plugin --profile <profile> add github:CDH2026/dsh-file-attachment-local-fixed
```

或本地路径：

```sh
dsh plugin --profile <profile> add <本目录绝对路径>
```

安装后需重启 DeepSeek Harness 桌面应用。

## 配置

配置文件：`~/.dsh/file-attachment.json`。主要字段：

```json
{
  "iconTheme": "material",
  "iconVariant": "default",
  "attachMode": "zero-copy",
  "pasteTextThreshold": 2000,
  "auditLog": false,
  "vlm": {
    "baseURL": "...",
    "apiKey": "...",
    "model": "...",
    "thinkingType": "disabled",
    "timeout": 60
  }
}
```

审计日志也可用环境变量临时开启：`DSH_FILE_ATTACHMENT_AUDIT=1`（优先级高于配置）。

## 仓库结构

```
lib/
  index.js            宿主半（Node ESM）：HTTP 路由、文件落盘、VLM
  client.js           客户端半（浏览器），由 src/ 模块拼接而成（**产物，勿手改**）
  icon-adapters.js    图标适配器
src/                  客户端源码（按职责拆分，构建期拼回 client.js）
themes/               三套图标主题数据（catalog / material / vscode / seti）
tools/                构建脚本与 17 套回归测试（tools/test-all.mjs 是总入口）
.github/workflows/    CI 门禁（跑 npm run gate）
docs/
  README.md           文档总索引
  adr/                架构决策记录（为什么这么做）
  design/             设计稿与审查报告（文件夹/索引/Markdown）
  archive/            历史接手文档（不要据此改代码）
HANDOFF.md            唯一的接手入口
ChangeLog.md          从首个提交起的完整变更记录
```

## 兼容性

- DSH 内核：`>=0.2.0-rc.1 <0.3.0-0`（实测 0.2.1-rc.2）
- Node.js：`>=18`
- `@deepseek-ai/schemastery`：`^3.18.1`

> [!WARNING]
> 本插件所有 schema 用的是 **schemastery，不是 zod**。schemastery 没有
> `.int()` / `.integer()` / `.nonempty()` / `.positive()` / `.negative()`；
> 可用 `.min()` / `.max()` / `.default()` / `.step()` / `z.natural()` / `z.dict()`。

## 未实现 / 进行中

- **文件夹支持**：`indexd` 索引引擎接入、渐进索引根、文件夹卡、模型投影紧凑表达、智能寻回（设计已定，未实现）。
- **Markdown 渲染**：聊天区当前为手工节点渲染，Markdown 解析/渲染尚未实施。
- **结构性债与其他**：见 [`HANDOFF.md`](HANDOFF.md) §11；含音视频播放、上传队列 + 暂停、原文件移动后自动重定位等。

## 版本与变更

完整历史见 [`ChangeLog.md`](ChangeLog.md)。最早基线为上游 0.6.2，本地修复基线 0.6.3，
当前发布版本 0.29.5。

## package 改名说明

包名由 `@wszhoho/dsh-file-attachment` 改为 `dsh-file-attachment-local-fixed`，
原因：上游包名与 npm scope 归 `wszhoho` 所有，不能冒用发布。改名连带同步三处（**勿单独修改**，
见 [ADR-0002](docs/adr/ADR-0002-包名三处同步的强约束.md)）：

- `package.json` → `name`
- `cordis.patch.yml` → `insert[].name`（loader 按此名从 profile 的 `node_modules` 解析）
- `lib/client.js` → `window.__ModuleLoader__.load({ id })`

`lib/index.js` 导出的 `name = 'dsh-file-attachment'` 保持原值，它是插件实例标识而非包名。

## 上游

本项目起源于 [`@wszhoho/dsh-file-attachment`](https://github.com/wszhoho/dsh-file-attachment) **0.6.2**
的本地修复，现已发展为**独立 fork**（见 [ADR-0001](docs/adr/ADR-0001-从本地修复转为独立-fork.md)）：
不再向上游回并，上游 issue 与 PR 也不在此跟踪。

保留了上游的两项修复作为起点：
1. `settings.register` 缺失导致的启动报错；
2. `webServer` 路由不随 fiber 释放导致的 `duplicate prefix route` 启用失败。

上游的后续变更**不会自动流入**，需要主动关注其 CHANGELOG 并评估是否值得移植。

## 许可

MIT，随上游。原项目：https://github.com/wszhoho/dsh-file-attachment
