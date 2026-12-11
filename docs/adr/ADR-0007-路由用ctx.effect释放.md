# ADR-0007 webServer 路由用 `ctx.effect()` 释放

- **状态**：accepted
- **日期**：2026-12-11
- **修复版本**：0.6.4

## 背景

`dsh-host-webserver` 的 `register()` 契约写明：

> **@returns the disposer removing the route**

路由表以 `(kind, path)` 为键，**重复注册同一 path 即抛错**：

```
Error: webserver: duplicate prefix route "/dsh-file-attachment"
```

原代码直接调用 `webserver.register({...})` 并**丢弃返回值**。后果：

- 插件被禁用后重新启用（或热重载）时，旧 fiber 的路由**不会被释放**；
- 新 fiber 再注册同一 path → 必然冲突；
- 表现为「启用失败：1 entry did not activate dsh-file-attachment」。

## 决策

**路由注册必须包在 `ctx.effect()` 里，让 disposer 随 fiber 自动释放。**

```js
ctx.effect(() => webserver.register({
  kind: 'prefix',
  path: ROUTE_PREFIX,
  handler: async (req, res) => { /* ... */ },
}))
```

`ctx.effect(fn)` 的契约是：`fn` 的返回值（若为函数）作为 cleanup，
在 fiber 销毁时调用。因此 `register()` 返回的 disposer 会被自动收走。

## 备选方案与为什么不选

| 方案 | 不选的原因 |
|---|---|
| 自己存 disposer，在 `ctx.on('dispose')` 里调用 | 需要自己管理生命周期，且 `ctx.effect` 就是官方为此提供的机制。**「不要自己造体系而忽略官方 API」** |
| 注册前先判断路由是否已存在 | `webServer` 没有暴露"路由是否存在"的查询接口；且这是在用轮询掩盖生命周期问题 |
| 捕获 `duplicate prefix route` 错误并忽略 | 旧 fiber 的路由仍然指向旧闭包，会读到过期的 `ctx`/状态。**静默吞掉比崩溃更糟** |
| 用 `exact` 而非 `prefix`，逐条注册 | 仍是同一批路由，只是冲突粒度更细；不解决释放问题 |

## 实现细节

- `registerRoutes(ctx)` 在 `apply()` 里调用一次（`lib/index.js:956`）。
- 注册前做**能力探测**：`webserver` 为 `undefined` / `null` / 缺 `register` 方法都优雅跳过并告警，
  而不是直接调用抛 `TypeError`。
- 同一 profile 的 `dsh-plugin-image-tools`、`dsh-mineru`、`dsh-disk-doctor` 都是这个写法。

## 后果

- 禁用/重启用不再报"duplicate prefix route"。
- 热重载时旧路由随旧 fiber 一起释放，不会读到过期闭包。
- **这是本插件唯一一处 `ctx.effect` 用法**；新增路由必须同样包裹。

## 顺带确认的外部事实（2026-12-11 取证）

从 asar 源码读了 `dsh-host-webserver/lib/index.js`，确认：

- **它不做任何鉴权** —— 只有路由表 + 最长前缀匹配，没有 peer/Origin/token 校验。
- 它**强制 `host` 必须是非通配的具体地址**，拒绝绑定 `0.0.0.0` / `::`，
  理由是"绑所有接口等于把 RCE 暴露到网络"。因此实际只绑 loopback。

**推论：信任围栏必须插件自己做**（见 [ADR-0008](ADR-0008-删除边界与信任围栏.md)）。

## 何时该重新审视

- `dsh-host-webserver` 的 `register()` 契约变化（不再返回 disposer，或改为幂等注册）。

## 相关

- README「修复的上游缺陷」第 2 条
- [ADR-0008](ADR-0008-删除边界与信任围栏.md)
