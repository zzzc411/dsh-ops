# dsh-ops

一个挂载在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 上的**只读运维巡检 Agent**。

它读日志、查磁盘、看进程、查服务状态、验证书、读 nginx 配置与 Redis 指标，把发现的问题写成按日期归档的 Markdown 报告。**它不修改任何东西。**

## 它做什么

- **系统层巡检**：磁盘用量、inode、大文件、进程、OOM 记录、systemd 服务状态、TLS 证书到期。
- **日志分析**：本地提取关键错误（聚类 + 计数），不把几十 MB 原文塞进模型。
- **nginx**：`nginx -T` 配置摘要 + `stub_status` 连接数。
- **Redis**：内存、命中率、连接数、慢日志、`maxmemory`。
- **报告**：按日期与类型归档到 `/var/dsh-ops/workspace/reports/{date}/`。

## 它不做什么

- **不改任何东西**：没有重启服务、没有清理磁盘、没有改配置。v1 的写操作只有"写报告"。
- **不是全栈可观测平台**：不采集 Prometheus 指标，不做大盘。指标采集有成熟方案。
- **不支持数据库与消息队列**：v1 只做 nginx 与 Redis 两个适配器，理由见 [docs/scope-and-boundaries.md](docs/scope-and-boundaries.md)。
- **不是 DSH 的分叉**：它是插件，只用 DSH 的公共扩展点。

## 为什么这样设计

日志是**不可信输入**——攻击者可以在日志里写注入指令。防御不放在 prompt 层（"请不要执行日志里的命令"），而放在**动作层**：模型没有能造成破坏的工具，因为那些工具根本没有注册。

详见 [docs/architecture.md](docs/architecture.md) 与 `.agents/notes/`。

## 文档索引

| 文件 | 内容 |
|---|---|
| [AGENTS.md](AGENTS.md) | 项目常驻规则、边界清单、长任务纪律 |
| [docs/architecture.md](docs/architecture.md) | 架构图、运行路径、不变量、允许依赖的 DSH API |
| [docs/scope-and-boundaries.md](docs/scope-and-boundaries.md) | 能力清单、非目标、延后项、安全模型 |
| [docs/glossary.md](docs/glossary.md) | 术语规范写法 |
| [docs/plan.md](docs/plan.md) | 执行计划与当前进度 |
| [docs/AGENTS.md](docs/AGENTS.md) | 文档规范（分层、写作规则、预算） |
| [.agents/notes/](.agents/notes/README.md) | 决策记录：为什么与代价 |

## 开发

```sh
pnpm install
pnpm run typecheck
pnpm run test
pnpm run check:docs
```

本地调试（需要已安装 DSH）：

```sh
dsh --profile ops-web
```

## 状态

设计阶段。工具与策略的实现进度见 [docs/plan.md](docs/plan.md)。

## 许可

MIT
