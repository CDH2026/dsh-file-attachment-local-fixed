# ADR-0006 VLM 识图回填的降级路径

- **状态**：accepted
- **日期**：2026-12-11

## 背景

图片附件要在**文本模型**下也能用。做法：非多模态模型下，图片自动调用可配置的
OpenAI 兼容 VLM 生成中文描述，回填草稿（`POST /describe` 路由 + `describe_image` 工具）。

但这里有**三层不确定**：

1. **不知道当前模型是否支持图片** —— DSH 的 `llm.resolveModelInfo(provider, model)`
   可能返回不含 `inputModalities` 的信息。
2. **不知道 VLM 是否配好** —— `apiKey` 可能为空（当前实测就是空）。
3. **不知道 VLM 是否响应** —— 网络、超时、模型名错误都可能失败。

## 决策

**三态能力判定 + 双工具互斥限制（`createVisionGate`）。**

### 能力判定：`vision` / `text` / `unknown`

```js
// lib/index.js:1240
const mods = info && info.inputModalities
if (!Array.isArray(mods)) return 'unknown'          // 缺失 = unknown，不是"不支持"
return mods.includes('image') ? 'vision' : 'text'
```

**关键点：信息缺失一律判 `unknown`，不判 `text`。** 把"无从得知"当成"不支持"
会让支持图片的模型被错误地禁掉读图工具。

### 双工具互斥

| 能力 | deny 的工具 | 理由 |
|---|---|---|
| `vision` | `describe_image` | 模型自己能看图，再调 VLM 是浪费且可能描述失真 |
| `text` | `read_image`（`READ_TOOL`） | 模型读不了图，给它工具只会失败 |
| `unknown` | **都不 deny** | 不确定就都留着，让模型自己试 |

实现用 `agent.ctx.tools.restrict({ deny })`，返回 disposer。
`appliedKey` 记录当前生效的 deny 集，**目标集变化时先释放旧限制再施加新的**（disposer 幂等管理）。

### 路由优先级（这是踩过的坑）

```
sel（来自 durable 的 model/selection 事件）
  > agent.session.requestHeader().config（最近一次请求实际路由）
  > agent.options（创建快照）
```

**`agent.options` 不随模型切换更新** —— 切换场景必须传 `sel`，否则按旧模型误判。

### 失败降级

| 失败点 | 行为 |
|---|---|
| `llm` 服务不存在 / 无 `resolveModelInfo` | 返回 `unknown`，两个工具都留 |
| `resolveModelInfo` 抛错 | `unknown` + `console.warn`，**不中断** |
| `tools.restrict` 不存在 | 静默返回（该 agent 不加限制） |
| `restrict` 抛错 | `console.warn`，不中断 |
| VLM 未配 key / 超时 / 非多模态模型 | `/describe` 返回错误，客户端把失败标在卡片上，**不阻断上传** |

**核心原则：能力门控是优化，不是依赖。任何一环失败都必须让插件继续可用。**

## 备选方案与为什么不选

| 方案 | 不选的原因 |
|---|---|
| 只用一个工具，让模型自己判断 | 模型不知道自己是不是多模态，会浪费一次调用 |
| 信息缺失时判 `text`（保守） | 会把支持图片的模型误禁，用户看到"模型说它看不了图" |
| 信息缺失时判 `vision`（乐观） | 会让纯文本模型拿到读图工具并失败 |
| 用配置项让用户手选模型能力 | 用户不知道自己的模型支持什么，且切换模型时要手动改，必然忘记 |
| VLM 失败就阻断上传 | 图片上传是主功能，VLM 是增强。反了 |

## 后果

- `unknown` 是**常见状态**（DSH 的模型信息未必齐全），此时两个工具都在，
  模型可能选错工具并失败一次。这是**刻意选择的保守方向**：宁可多一次失败调用，
  也不错误地禁用能力。
- `state` Map（`sessionId → { appliedKey, release, seq }`）需要 `dispose` 闭环。
  已核实：`ctx.on('agent/disposed', ...)` 会调用 `gate.dispose(agent.id)`（`lib/index.js:1408`）。
  **但"是否在所有会话结束路径上都稳定触发"未核实**（P1-2，见 HANDOFF §8.2b）。
- `seq` 用于丢弃过期异步结果：评估是 `await` 的，期间可能有更新的评估或 agent 已销毁。

## 未覆盖的测试（已知缺口）

`createVisionGate` 的三态判定、deny 集合、`dispose` 释放 **完全没有测试**。
这是目前**唯一"纯空白且可测"**的区域（需要桩 `fetch` + 假 config，不影响本体），
HANDOFF §8.2b 已列为下一轮优先项。

## 何时该重新审视

- DSH 提供可靠的模型能力查询（不再有 `unknown`）。
- 出现新的输入模态（音频、视频）。

## 相关

- HANDOFF §9.2（`vlm` 配置项）、§8.2b（测试缺口）
- issue #2 的 P1-2（会话状态销毁闭环）
