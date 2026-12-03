# 术语表

本文件定义项目中反复使用的术语。写作时使用这里的规范写法，不自造同义词。

## 核心概念

**巡检（patrol）**
一次完整的、以发现问题为目标的只读检查。一次巡检产生一份报告。不要说"检查"、"扫描"作为同义词。

**报告（report）**
巡检的最终交付物，Markdown 格式，按日期与类型归档到 `reportDir`。

**工具（tool）**
模型可见、可调用的能力单元，通过 DSH 的 `ctx.tools.register` 注册。每个工具有名字、参数 schema、输出 schema、执行体。

**适配器（adapter）**
`src/adapters/` 下的采集与解析层，被工具调用。适配器不注册工具、不碰策略。例如 nginx 适配器负责跑 `nginx -T` 并解析成结构化对象。

**策略（policy）**
`src/policy/` 下的安全与审计层，包括 guard 与审计观察器。策略不是工具，模型看不到它们。

**guard**
DSH 的 `ctx.tools.guard` 扩展点。只能返回 deny 或弃权（返回 undefined），单调生效，后续 listener 无法翻案。用于路径白名单这类不变量校验。

## 能力分级

**L0（只读）**
不修改系统状态的工具。v1 的所有工具都是 L0。

**L2（审批后执行）**
修改系统状态但危害较低的动作，如重启单个服务。v2 规划，v1 不实现。

**L3（禁止）**
高危动作，如改数据库、改网络配置。任何时候都不注册对应工具。

## 日志相关

**summary 模式**
`ops_read_log` 的默认模式：本地提取关键信息后返回结构化摘要，不返回原文。

**raw 模式**
`ops_read_log` 的显式模式：返回指定行范围的原文，受字节与行数上限约束。

**聚类（cluster）**
把归一化后相同的日志行归为一组，用计数表示重复程度。

**归一化（normalize）**
把日志行中的时间戳、PID、IP、端口替换为占位符，使相同语义的行可以聚类。

## DSH 相关

**DSH**
DeepSeek Harness。本插件挂载的宿主，一个插件化的 Agent 运行时。

**function plugin**
DSH 的插件形态之一：`name` / `inject` / `Config` / `apply` 命名导出，无 default export。

**profile**
DSH 的启动配置，由若干 bundle 与 patch 层叠而成。本项目提供 `ops-web` profile。

**bundle**
DSH 的配置分发单元。本插件的 `cordis.patch.yml` 是一个 bundle 的补丁文件。

**tools.restrict**
DSH 的交集式工具过滤。被过滤的工具在 prompt 里没有、执行也拒绝，与不存在不可区分。

**capability seam**
DSH 的能力缝：Service Definition、Provider、Consumer 三个角色齐备才算一个缝。本插件的适配器不是 seam（没有对外暴露服务），它只是工具的实现细节。

## 本项目的专有名词

**reportDir**
报告与审计的输出根目录，默认 `/var/dsh-ops/workspace/reports`。

**logRoots**
日志读取的路径白名单根，默认 `/var/log`、`/proc`、`/var/run`。

**stub_status**
nginx 的 `stub_status` 模块，提供连接数等基础指标。需要手工在配置里开启。
