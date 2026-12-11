# explore 探索分支说明

本分支用于**调研、参照与设计沉淀**，不进入 `main` 的发布产物。代码主体以 `main` 为准。

## 目录内容

- `reference/调研-参照与审查报告.md`
  - dsh-locator 引擎接入剖析（子进程、JSON-RPC、生命周期、路径安全、Dsh 接入手法与避坑点）。
  - DSH `dsh-v0.2.1-rc.2` 官方 API 契约（Cordis 上下文、tools / webServer / settings / connection、客户端桥、remote 路径打开）。
  - 当前代码分级审查结论（P0 安全 / P1 稳定性 / P2 健壮性 / P3 体验效率）与分阶段推进计划。
- `reference/dsh-locator/`
  - 上游参照插件 `PerryLink/dsh-locator` 0.23.0 的**只读参考副本**，Apache-2.0（见其中 `LICENSE`）。
  - 含 TS 宿主半 `src/`、Go 引擎源码 `engine/`、六平台预编译引擎二进制 `bin/`、文档 `docs/`、测试 `test/`。
  - 仅作接入参照与引擎实现对照，**不属于本插件运行时依赖**；未对其做修改。

## 来源与基线

- 参照插件：https://github.com/PerryLink/dsh-locator （Apache-2.0，0.23.0）
- DSH 官方：https://github.com/deepseek-ai/deepseek-harness ，基线 tag `dsh-v0.2.1-rc.2`
- 本插件基线：0.29.5（`main` HEAD `86390fd`）

## 注意

- 引擎二进制为上游预编译产物，仅供本地分析与原型对照；若后续本插件内置引擎，需重新评估许可证、签名与分发义务。
- 本环境未运行 DSH 运行时，审查中标记「待验证」的项需在真实 Host 上复核。
