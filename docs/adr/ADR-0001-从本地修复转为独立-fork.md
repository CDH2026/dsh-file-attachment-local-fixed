# ADR-0001 从「本地修复」转为「独立 fork」

- **状态**：accepted
- **日期**：2026-12-11
- **决策者**：仓库所有者（CDH2026）

## 背景

本仓库起源于对上游 [`@wszhoho/dsh-file-attachment`](https://github.com/wszhoho/dsh-file-attachment)
**0.6.2** 的本地修复：上游在 DSH 0.2.1-rc.2 上有两处缺陷（`settings.register` 不存在导致启动报错、
webServer 路由不随 fiber 释放导致"duplicate prefix route"启用失败）。

修复之后，本仓库继续扩展：零拷贝引用、图标主题、占位式上传、附件回收、剪贴板文本卡片、
引用失效提示、VLM 识图回填、审计通道。版本推进到 **0.29.5**，累计 36 个 commit。

此时出现三个事实：

1. **规模已不是"打补丁"**：`lib/client.js` 5314 行、`lib/index.js` 1437 行、`src/` 5335 行 13 个模块。
2. **上游无法接受这些改动**：包名与 npm scope 归 `wszhoho` 所有，不能冒用发布；
   且本仓库的形态（单 `client.js` 拼接、shadow 官方渲染器）与上游设计方向不同。
3. **包名已经改了**：`@wszhoho/dsh-file-attachment` → `dsh-file-attachment-local-fixed`，
   否则 loader 解析不到。

## 决策

**本仓库定位为独立 fork，不再向上游回并。**

- 包名 `dsh-file-attachment-local-fixed`，发布到本仓库自己的 scope。
- `repository` / `homepage` / `bugs` 指向本仓库；上游信息仅保留在 README 的「上游」一节与 LICENSE。
- 上游 issue 与 PR **不再跟踪**，也不再提交回并。
- 不追求与上游 API 兼容；升级 DSH 内核时按本仓库的需要自行适配。

## 备选方案与为什么不选

| 方案 | 不选的原因 |
|---|---|
| 继续作为本地 patch，随上游升级 rebase | 上游 0.6.2 之后没有跟进本仓库需要的功能；rebase 成本随规模增长已经不可承受，且每次冲突都可能引入新事故 |
| 向上游提 PR 回并 | 包名/scope 不归本仓库所有；本仓库的架构选择（单产物拼接、shadow 官方渲染器）与上游方向不同，回并等于要求上游接受一套不同的架构 |
| fork 但保持包名不变 | loader 按 `package.json` 的 `name` 从 profile 的 `node_modules` 解析插件模块；不改名会与上游包冲突，且不能发布 |

## 后果

**正面**：
- 可以自由改造内部结构，不必为兼容上游而保留已知有问题的抽象。
- 包元数据归位后，issue 有地方上报（此前 `bugs` 指向上游仓库，本仓库的问题无处上报）。

**负面**：
- 上游的修复不会自动流入。**需要主动关注上游 CHANGELOG**，评估是否有值得移植的修复。
- 许可义务仍在：LICENSE 为 MIT（随上游），必须保留原始版权声明。

## 何时该重新审视

- 上游重新活跃、且愿意接受本仓库的架构方向。
- DSH 官方自己提供了附件能力，本插件失去存在必要。

## 相关

- [ADR-0002](ADR-0002-包名三处同步的强约束.md)（包名改动的三处同步约束）
- README「package 改名说明」一节
