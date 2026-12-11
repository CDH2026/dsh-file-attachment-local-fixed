# ADR-0005 `src/` 构建期拼接为 `lib/client.js`

- **状态**：accepted
- **日期**：2026-12-11

## 背景

DSH 的**客户端模块加载器**（`window.__ModuleLoader__`）**一个插件只能加载一个 `client.js`**，
无法 import 同包的兄弟文件：

```js
window.__ModuleLoader__.load({ id: 'dsh-file-attachment-local-fixed', ... })
```

但客户端半的代码量已经到 **5335 行**，塞进一个文件无法维护。

## 决策

**`src/` 按职责拆成 13 个模块，构建期按文件名顺序拼接成单个 `lib/client.js`。**

```
src/_prologue.js      包装头
src/00-platform.js  → 00-text-name.js → 01-themes.js → 02-adapters.js（生成）
src/03-state.js → 04-native-attach.js → 05-intake.js → 06-image.js
src/07-attachment-ui.js → 08-icons.js → 09-chat-render.js
src/10-settings.js → 11-apply.js
src/_epilogue.js      包装尾
```

构建命令：`npm run build`（= `node tools/build-client.mjs`）。

### 关键后果：运行时是**一个巨大闭包**，所有函数共享同一作用域

`let faSeq` 被 4 个文件共用就是这个原因。拆分**只改善可维护性**，
**不是真的模块化** —— 没有模块边界、没有独立作用域、没有显式依赖声明。

因此：

- **任何 `src/` 里的顶层 `let` / `const` 都是全局的**，命名要当心冲突。
- **函数声明顺序有意义**（`knownRefSize` 依赖跨文件声明顺序就是历史债 P2-9）。
- **不能在 `src/` 里用 `import` / `export`**（构建脚本会剥离 `export`，产物里不能有）。

## 备选方案与为什么不选

| 方案 | 不选的原因 |
|---|---|
| 用 esbuild / rollup 打包 | 能产出单文件，但**引入一个构建依赖**。本项目刻意保持"无构建依赖"，`tools/build-client.mjs` 只用 `node:fs`。且打包会引入自己的产物形态（IIFE 包装、tree-shaking），出问题时多一层不可见因素 |
| 不拆，全塞一个文件 | 5335 行单文件无法维护。已试过 |
| 拆成真模块，运行时动态 import | 客户端模块系统不支持解析同包兄弟文件，这条路走不通 |

## 强约束

1. **`lib/client.js` 是不可手改的产物。** 改它会在下次构建时被覆盖，
   且 `test-installed-artifact` 会比对哈希不一致。**永远改 `src/`。**
2. **`src/02-adapters.js` 也是生成的**（从 `lib/icon-adapters.js`），改后者。
3. **改完 `src/` 必须重建**，否则测试跑的是旧产物（假绿）。
4. **产物里不能有 `export` 关键字**（构建脚本会剥离，但手写进去会漏）。
5. **整份 `client.js` 必须能被求值** —— `test-client-loadable` 会做这件事。
   任何一个模块顶层抛错，整个插件消失（与 ADR-0003 同类风险）。

## 后果

- 可维护性改善，但没有真正的模块边界。
- 构建是**必需步骤**，不能跳过。`npm run gate` 已把 build 放在 test 之前。
- 函数声明位置有意义，`test-client-loadable` 会检查
  `rewriteRefsToAbsolute` / `installAbsoluteSink` 是否在 `FaBridge` 之前声明（模块作用域）。
  这是 0.29.x 一次错误根因判断的直接产物 —— **验证要打在真实产物上**。

## 何时该重新审视

- DSH 的客户端模块系统支持解析同包兄弟文件（或支持 ESM import）。
- 客户端代码量继续膨胀到拼接顺序难以维护。

## 相关

- [ADR-0002](ADR-0002-包名三处同步的强约束.md)（`lib/client.js` 的 `__ModuleLoader__.load` id）
- [ADR-0003](ADR-0003-schema层强制schemastery.md)（同为"整包加载失败"类风险）
- HANDOFF §3（错误根因判断的教训）、§4.1（两半结构）
