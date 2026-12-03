# Agent Note: v1 只做 nginx 与 Redis 两个中间件适配器

Status: proposed

## Problem

服务器上通常同时跑着 nginx、Redis、数据库、消息队列。一个自然的问题：能不能"对所有中间件都支持"？

答案是：**技术上可以，但代价不成比例。** 每加一个适配器，就多三个维度：

1. **凭据**：Redis 要密码、MySQL 要账号、Kafka 要 broker 配置；
2. **输出格式**：`redis-cli INFO` 是 `key:value`，`SHOW GLOBAL STATUS` 是表格，`kafka-consumer-groups` 是多段文本；
3. **版本差异**：不同版本的字段名、可用的子命令不同。

做 5 个适配器，等于写 5 个 exporter。而"采集指标"这件事已经有成熟方案（node_exporter、redis_exporter、mysqld_exporter、kafka_exporter），重复造轮子价值低。

## Proposal

v1 只做两个适配器：**nginx** 和 **Redis**。

选择理由：

- **nginx**：几乎必然存在（web 入口），`nginx -T` 能读配置、`stub_status` 能读连接数，两者都是零安装的；
- **Redis**：最常见的缓存，`INFO` 输出结构极简单，你之前的项目方案里就用了 Redis。

明确不做：

- **MySQL/PostgreSQL**：连接凭据复杂、慢查询日志位置因部署而异、多版本字段不一致；
- **Kafka/RabbitMQ**：多数部署没装 CLI，且 consumer lag 是实时指标更适合 exporter + 告警；
- **前端**：前端没有独立进程，本质是"nginx 日志 + 静态资源目录"，用已有的 `ops_read_log` / `ops_inspect_disk` 覆盖，不需要独立适配器。

数据库与 MQ 在 v1 用系统层工具覆盖：进程存活、数据盘用量、错误日志。专用适配器留给 v2，并在 [docs/scope-and-boundaries.md](../../../../docs/scope-and-boundaries.md#deferred-middleware) 里记录了触发条件。

## Alternatives considered

**全做 5 类**：开发量约 28 天，每类都是独立领域知识。面试时会被问"这和 Prometheus exporter 有什么区别"。而且两个月后，由于每类只做了表面指标，深度还不如现成 exporter。

**只做系统层，一个中间件都不做**：最省事，但无法回答"你的 agent 能看 Redis 内存碎片率吗"。中间件适配器是证明"这个 agent 理解领域"的最短路径。

**做 nginx + Redis + MySQL（3 个）**：MySQL 的凭据管理会引入一个新的配置维度（只读账号），且 `SHOW GLOBAL STATUS` 的字段在不同版本上需要白名单过滤。多 3 天换一个"支持数据库"的标签，性价比不如把 nginx/Redis 做深。

**给一个受限白名单 shell，让模型自己跑 `redis-cli INFO`**：灵活但不可控。白名单太宽等于开放 shell；太窄又需要模型恰好想跑那条命令。而且模型拿到 `INFO` 原文自己算指标容易算错。

## Acceptance criteria

- `ops_inspect_nginx` 返回版本、worker 配置、upstream、日志路径、`stub_status`（未开启时为 `undefined` + warning）；
- `ops_inspect_redis` 返回内存、命中率、连接数、keyspace、slowlog，含阈值告警；
- 两个适配器在采集失败时返回 `warnings` 而不是抛错；
- 两个适配器的解析函数是纯函数，有单元测试。

## Risks

**用户以为"支持中间件"等于"支持所有中间件"**：缓解：README 和报告里明确列出支持的中间件清单，不支持的写"v1 用系统层工具覆盖"。

**nginx 的 `stub_status` 默认没开**：不能因此报错，要返回 warning 并建议人工开启。这本身是巡检发现的一个问题。

**Redis 密码管理**：密码不能进 Config（Config 会进 YAML 和日志），只能从环境变量或文件读取。这是一个额外的部署要求。
