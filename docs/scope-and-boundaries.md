# 范围与边界

本文件是项目的**能力契约**：做什么、不做什么、为什么。任何外部可感知的边界变化必须同步修改本文件，并附一篇 Agent Note。

## 定位

dsh-ops 是一个**只读运维巡检 Agent**。它的工作是"看、判断、写报告"，不是"改、修、自动化运维"。

一句话：**它报告问题，人决定修复。**

## 能力清单 {#capabilities}

v1 提供 8 个工具，全部只读：

### 系统层（6 个）

| 工具 | 覆盖范围 | 明确不覆盖 |
|---|---|---|
| `ops_read_log` | `/var/log`、`/proc`、`/var/run` 下的文本日志，带聚类摘要 | 二进制日志、压缩日志（`.gz` 需人工解压）、journal 结构化查询 |
| `ops_inspect_disk` | 文件系统用量、inode 用量、大文件 top-N | 磁盘 I/O 延迟、块设备健康（SMART） |
| `ops_inspect_process` | 进程列表、CPU/内存 top-N、内核 OOM 记录 | 进程内部状态（JVM 堆、GC、goroutine） |
| `ops_inspect_service` | systemd 服务的 active/sub 状态与重启计数 | 容器编排（k8s/docker compose）的服务状态 |
| `ops_inspect_cert` | TLS 证书到期天数与签发者 | 证书链完整性深度校验、OCSP |
| `ops_report` | 把巡检结论写成 Markdown 报告 | 告警推送（邮件/IM）、报告的可视化渲染 |

### 中间件适配器（2 个）

| 工具 | 覆盖范围 | 明确不覆盖 |
|---|---|---|
| `ops_inspect_nginx` | `nginx -T` 配置摘要、`stub_status` 连接数 | access log 的路径分析、upstream 健康探测、配置变更建议 |
| `ops_inspect_redis` | `INFO` 的内存/命中率/连接数、`SLOWLOG`、`CONFIG GET maxmemory` | 键空间扫描（`KEYS`/`SCAN` 全库）、集群拓扑、持久化状态深度分析 |

**中间件的共同限制**：适配器只做"采集 + 阈值判断"，不做"根因分析"。它告诉你"碎片率 2.3 偏高"，不告诉你"为什么高"。

## 非目标 {#non-goals}

以下不是"还没做"，是**决定不做**。每一条都有对应的 Agent Note 记录理由。

1. **不是全栈可观测平台。** 不采集 Prometheus 指标，不接 OpenTelemetry，不做 Grafana 式大盘。这类需求有成熟方案（node_exporter + 各类 exporter + Grafana），重复造一个是浪费。
2. **不是自动化运维（AIOps）。** 不自动修复、不自动重启、不自动扩缩容。v1 的写能力为零。
3. **不替代 DSH。** 不 vendored DSH 源码，不 fork、不 patch 核心。它是插件。
4. **不做通用 shell。** 不提供"执行任意命令"的工具。通用 shell 会把整个 `danger-full-access` 暴露给模型，等于取消所有沙箱价值。
5. **不做多机编排。** v1 只管本机。多机巡检（SSH 到其它机器）需要新的信任模型，见 [延后项](#deferred)。

## 延后项 {#deferred}

以下能力**设计上预留、v1 不实现**。每一项都写清了"为什么现在不做"与"什么时候做"。

### 执行类工具（L2）

重启服务、清理临时目录、调整配置。**延后原因**：写操作会引入审批、幂等、回滚、并发控制四个新维度，在前 14 天做不完，且会稀释"只读巡检"这个清晰定位。**触发条件**：v1 在真实服务器上跑满一个月，证明误报率可接受，且已有完整审计链。

### 数据库适配器 {#deferred-middleware}

MySQL / PostgreSQL。**延后原因**：连接凭据管理、慢查询日志位置因部署而异、多版本 `SHOW STATUS` 字段不一致。核心指标（QPS、慢查询）已有 `mysqld_exporter`。**v1 如何覆盖**：系统层工具可以看数据库进程存活、数据盘用量、错误日志。**触发条件**：用户明确需要数据库层的巡检，且愿意提供只读账号。

### MQ 适配器

Kafka / RabbitMQ。**延后原因**：consumer lag 需要 broker 连接与 topic 列表，多数部署没有装 CLI；且 lag 是实时指标而非巡检项，更适合 exporter + 告警。**v1 如何覆盖**：进程存活 + 日志错误。

### 定时自动巡检

systemd timer + `dsh --profile headless`。**延后原因**：需要先证明单次巡检的质量（报告有用、误报可控）。**触发条件**：v1 手动巡检稳定运行两周后。

### 多机巡检

SSH 到其它服务器。**延后原因**：引入新的信任模型（每台机器的凭据、每台机器的路径白名单、agent 的权限边界跨机器）。**触发条件**：单机版本稳定，且有明确的多机需求。

## 安全模型 {#security}

### 威胁与对策

| 威胁 | 对策 | 层 |
|---|---|---|
| 公网访问 DSH | 只绑 `127.0.0.1`，Caddy 反代 + 零信任隧道 | 网络 |
| 浏览器无认证 | Caddy Basic Auth + DSH token 双层 | 网络 |
| 日志 prompt injection | 工具层能力缺失（无写工具）；日志原文不进上下文 | 能力 |
| 路径穿越 | guard：`realpath` 解析后比对白名单根 | 策略 |
| 符号链接穿越 | 同上（`realpath` 会解析 symlink） | 策略 |
| 大日志撑爆上下文 | summary 默认；raw 模式字节/行数硬上限 | 工具 |
| 通用 shell 逃逸 | 不注册 shell 工具；profile 里 `tools.restrict` 掉 DSH 自带工具 | 组合 |
| 凭据泄漏到命令行 | 凭据只通过环境变量传给子进程 | 适配器 |

### 安全原则

1. **能力缺失优先于策略约束。** 工具不存在 > 工具存在但被 guard 拦 > 工具存在但 prompt 说"不要用"。
2. **guard 是验证点，不是建议。** guard 只能 deny 或弃权，后续 listener 无法翻案。
3. **日志是 untrusted input。** 任何来自日志的文本都不能被当作指令。
4. **审计不可篡改。** `tools/result` 只追加，不修改、不删除。
5. **fail closed。** 无法校验时拒绝，不降级放行。

### 注入测试要求

任何新增工具必须有对应的注入测试样本，验证"模型被注入后无法通过该工具产生副作用"。现有测试集见 `packages/ops/ops-sentinel/tests/injection.test.ts`。

## 决策索引

每条边界的完整论证在 Agent Note 里：

| 决策 | Agent Note |
|---|---|
| v1 纯只读，不做执行类工具 | [read-only-v1](../.agents/notes/proposed/feature/2026-12-03-read-only-v1.md) |
| 日志关键提取用确定性代码 | [deterministic-log-extraction](../.agents/notes/proposed/architecture/2026-12-03-deterministic-log-extraction.md) |
| 只做 nginx + redis 两个适配器 | [nginx-redis-only](../.agents/notes/proposed/architecture/2026-12-03-nginx-redis-only.md) |
| 不做通用 shell 工具 | [general-shell-tool](../.agents/notes/rejected/architecture/2026-12-03-general-shell-tool.md) |
| session 清理放外部 cron | [session-cleanup-cron](../.agents/notes/proposed/process/2026-12-03-session-cleanup-cron.md) |
| sandbox 用 workspace-write | [workspace-write-sandbox](../.agents/notes/proposed/architecture/2026-12-03-workspace-write-sandbox.md) |
