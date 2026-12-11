# ADR-0003 schema 层强制 schemastery，禁用 zod 专属方法

- **状态**：accepted
- **日期**：2026-12-11
- **触发事故**：0.29.0「插件整体静默消失」

## 背景

本插件所有 schema 用的都是 **`@deepseek-ai/schemastery`**，不是 `zod`：

```js
// lib/index.js:16
import { Schema as z } from '@deepseek-ai/schemastery'
```

两者 API 长得很像，但**方法集合不同**。0.29.0 写了：

```js
pasteTextThreshold: z.number().int().min(0).default(2000),
```

`schemastery` **没有 `.int()`**。而 `FaAttachmentSchema` 是**模块顶层常量**，
`import` 时立即求值 → 抛错 → 宿主插件加载失败 → 所有路由没注册 → 客户端每次 404
→ **插件整体消失**，官方原生拖放遮罩层重新出现。

当时的 8 套测试全绿、语法检查通过 —— 因为**所有测试都是"从产物里抽单个函数再求值"**，
没有任何一条真的把整个 `index.js` import 一遍。

## 决策

**schema 层只允许使用 schemastery 真实存在的方法。**

可用：

```
.min()  .max()  .default()  .step()  .required()  .description()
z.natural()  z.dict()  z.object()  z.union()  z.const()  z.string()  z.number()  z.boolean()
z.transform()
```

禁用（schemastery 没有，写了会让插件整体消失）：

```
.int()  .integer()  .nonempty()  .positive()  .negative()
```

## 强制手段（两道防线，均已做对照实验）

| 测试 | 抓什么 |
|---|---|
| `tools/test-host-schema.mjs` | 用**真实 schemastery** 求值 schema；并扫描禁用方法链（`.int(` `.integer(` `.nonempty(` `.positive(`） |
| `tools/test-host-import.mjs` | **真实 import 整个 `lib/index.js`**，验证顶层不抛错、`apply`/`inject` 导出正常 |

对照实验：把 `.int()` 加回去 → 两套测试精确转红。

## 备选方案与为什么不选

| 方案 | 不选的原因 |
|---|---|
| 换成 `zod` | DSH 宿主的配置系统直接消费 schemastery schema，换 zod 需要一层适配，且丢失宿主内置的校验/描述能力。**「不要自己造体系而忽略官方 API」** |
| 只在代码注释里提醒 | 已经试过了 —— 注释挡不住下一个 agent 手滑。必须是**机器可验证的门禁** |
| 只做 import 测试，不做方法链扫描 | import 测试只能抓到"已经被写到会求值路径上"的错误；方法链扫描能在**写的时候**就抓到，且能覆盖尚未被 import 的分支 |

## 后果

- 写 schema 前必须确认方法存在。查不到就去读 schemastery 的 d.ts。
- `test-host-schema` 的禁用列表是**保守**的：加新方法前先验证它在 schemastery 里真实存在，
  验证过就把它从禁用列表移除，并在本 ADR 记录。

## 何时该重新审视

- DSH 把配置系统换成 zod 或别的 schema 库。
- schemastery 补上了这些方法（届时更新禁用列表，本 ADR 标 superseded）。

## 相关

- HANDOFF §2（完整事故复盘）
- [ADR-0005](ADR-0005-src构建期拼接为单一产物.md)（同为"整包加载失败"类风险）
