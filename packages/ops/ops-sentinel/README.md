# @zzzc411/ops-sentinel

DeepSeek Harness 的只读运维巡检插件。注册 8 个只读工具、1 个路径 guard、1 个审计观察器与 1 段 persona，让 agent 巡检 Linux 服务器并产出 Markdown 报告。

## Summary

这个包是一个 DSH function plugin（`name` / `inject` / `Config` / `apply`，无 default export）。它只使用 DSH 的公共扩展点，不修改 DSH 核心。

能力与边界的权威清单在 [docs/scope-and-boundaries.md](../../../docs/scope-and-boundaries.md)；架构与不变量在 [docs/architecture.md](../../../docs/architecture.md)；决策理由在 [.agents/notes/](../../../.agents/notes/README.md)。

## Use this package

把包挂进一个 profile，并关掉本插件不需要的 DSH 自带工具。完整 patch 见 `cordis.patch.yml`。

```yaml
- id: '@zzzc411/ops-sentinel'
  config:
    logRoots: ['/var/log', '/var/run', '/proc']
    reportDir: '/var/dsh-ops/workspace/reports'
```

## Config

| 字段 | 默认值 | 作用 |
|---|---|---|
| `logRoots` | `['/var/log', '/proc', '/var/run']` | 日志读取的路径白名单根；guard 用 `realpath` 解析后比对 |
| `reportDir` | `/var/dsh-ops/workspace/reports` | 报告与审计的输出根目录 |
| `readMaxBytes` | `262144` | `raw` 模式单次返回的字节上限 |
| `readMaxLines` | `2000` | `raw` 模式单次返回的行数上限 |
| `extractMaxInputBytes` | `2097152` | `summary` 模式读取的输入上限，超出只取尾部 |
| `extractMaxOutputBytes` | `65536` | `summary` 模式输出的字节上限 |
| `extractTopErrors` | `10` | `summary` 模式返回的最高频错误行数 |
| `certDomains` | `[]` | 证书检查的域名列表 |
| `nginxStatusUrl` | `http://127.0.0.1/nginx_status` | `stub_status` 的读取地址 |
| `redisHost` / `redisPort` | `127.0.0.1` / `6379` | Redis 连接地址 |
| `redisAuthEnv` | `REDISCLI_AUTH` | 读取 Redis 密码的环境变量名；密码不进命令行 |
| `redisFragmentationWarning` | `1.5` | 内存碎片率告警阈值 |
| `redisHitRateWarning` | `0.7` | 命中率告警阈值 |

## Tools

工具契约在源码里，本表只做索引：

| 工具 | 文件 |
|---|---|
| `ops_read_log` | `src/tools/read-log.ts` |
| `ops_inspect_disk` | `src/tools/inspect-disk.ts` |
| `ops_inspect_process` | `src/tools/inspect-process.ts` |
| `ops_inspect_service` | `src/tools/inspect-service.ts` |
| `ops_inspect_cert` | `src/tools/inspect-cert.ts` |
| `ops_inspect_nginx` | `src/tools/inspect-nginx.ts` |
| `ops_inspect_redis` | `src/tools/inspect-redis.ts` |
| `ops_report` | `src/tools/report.ts` |

## Model Experience

工具结果面向模型设计：`ops_read_log` 默认返回聚类摘要而非原文，单个错误模式以"计数 + 首末时间 + 一条样本"呈现，避免把重复行逐条送进上下文。`raw` 模式与 `summary` 模式共用同一份字节上限配置，防止任意一种路径把上下文撑爆。适配器采集失败时通过 `warnings` 字段告知模型，而不是抛出异常中断巡检。

## Known Limitations and Deferred Work

- **执行类工具（L2）不在本包范围**：重启服务、清理目录等写操作会让 agent 拥有破坏力，延后到 v2，触发条件见 [docs/scope-and-boundaries.md](../../../docs/scope-and-boundaries.md#deferred)。
- **数据库与消息队列适配器未实现**：v1 用系统层工具覆盖其进程存活、磁盘用量与错误日志。
- **中间件适配器只做采集**：`ops_inspect_nginx` 与 `ops_inspect_redis` 报告状态与阈值告警，不做根因分析。
- **`stub_status` 需要人工开启**：未开启时工具返回 warning，不视为错误。
- **摘要提取依赖手写规则**：非标准日志格式可能匹配不到错误行，此时需要使用 `raw` 模式。
- **`shell` 服务不可用时不注册任何工具**：本包的 `inject` 是 `["tools","systemPrompt","shell","fs"]`，`shell` 由 `@deepseek-ai/dsh-bash-sandbox` 提供。宿主 profile 关掉 `subprocess` 或 `tool-bash` 时，DSH 把本包记为 `pending (waiting for service: shell)`，进程照常启动但 8 个工具一个都不会出现，且不报错。确认办法是看启动日志里有没有这一行。
- **插件行必须带 `name`**：profile 的 `dsh.profile.bundles` 列出本包时，DSH 会插入一行只有 `id`、没有 `name` 的配置行。兼容性 preflight 用 `name` 解析 manifest，解析失败会 disable 整行并报 `its declared dsh requirements cannot be validated: Cannot read properties of undefined (reading 'startsWith')`。正确写法是把本包从 bundle 列表移出，在 `cordis.patch.yml` 里用 `insert` 声明 `id` 与 `name` 同为本包名的行。
- **web 界面需要 `dsh-web-app`**：宿主 profile 只列 `dsh-base` 时 `dsh --profile ops-web` 不监听任何端口，也不报错。
