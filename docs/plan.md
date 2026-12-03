# 执行计划

本文件是当前进度的投影，不是历史流水账。每个工作单元完成后更新对应状态。历史在 git commit 与 Agent Note 里。

**范围**：v1 纯只读巡检，8 个工具（系统层 6 + nginx/Redis 适配器 2），约 18 个工作日。

## 状态总览

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 仓库骨架 + 文档体系 | 进行中 |
| P1 | 系统层 6 个工具 | 未开始 |
| P2 | nginx + Redis 适配器 | 未开始 |
| P3 | 策略层（guard + 审计） | 未开始 |
| P4 | profile + persona + 工具过滤 | 未开始 |
| P5 | 注入测试集 | 未开始 |
| P6 | 服务器部署 | 未开始 |
| P7 | 真实巡检 + 成本数据 | 未开始 |

## P0 仓库骨架与文档体系（1 天）

| # | 任务 | 产出 | 状态 |
|---|---|---|---|
| 0.1 | 目录结构 | `packages/ops/ops-sentinel/`、`docs/`、`.agents/notes/`、`deploy/` | 完成 |
| 0.2 | 根 AGENTS.md | 常驻规则与边界清单 | 完成 |
| 0.3 | 文档规范 | `docs/AGENTS.md` | 完成 |
| 0.4 | 架构文档 | `docs/architecture.md` | 完成 |
| 0.5 | 边界文档 | `docs/scope-and-boundaries.md` | 完成 |
| 0.6 | 术语表 | `docs/glossary.md` | 完成 |
| 0.7 | Agent Note 体系 + 6 篇决策 | `.agents/notes/` | 完成 |
| 0.8 | 基础配置 | `package.json`、`tsconfig.json`、`.gitignore` | 进行中 |
| 0.9 | 文档检查脚本 | `scripts/check-docs.mjs` | 进行中 |

## P1 系统层工具（5 天）

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 1.1 | 包骨架 + `apply()` 入口 + Config schema | `pnpm run typecheck` 通过 | 未开始 |
| 1.2 | `ops_read_log` summary 模式 + `extract/log-summary.ts` | 50MB 日志输出 ≤ 64KB | 未开始 |
| 1.3 | `ops_read_log` raw 模式 + 上限控制 | 截断标记正确 | 未开始 |
| 1.4 | `ops_inspect_disk` + `ops_inspect_process` | 结构化输出对齐 schema | 未开始 |
| 1.5 | `ops_inspect_service` + `ops_inspect_cert` | systemctl 与 openssl 解析正确 | 未开始 |
| 1.6 | `ops_report` + 日期/分类归档 + index | 报告落盘且 index 更新 | 未开始 |

## P2 中间件适配器（4 天）

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 2.1 | `adapters/nginx.ts`：`nginx -T` 解析 | 返回 worker、upstream、日志路径 | 未开始 |
| 2.2 | `adapters/nginx.ts`：`stub_status` 采集 | 未开启时返回 warning 不报错 | 未开始 |
| 2.3 | `ops_inspect_nginx` 工具包装 | 输出 schema 完整 | 未开始 |
| 2.4 | `adapters/redis.ts`：`INFO` + `SLOWLOG` + `CONFIG GET` | 解析内存/命中率/连接数 | 未开始 |
| 2.5 | `adapters/credentials.ts`：环境变量凭据 | 密码不出现在命令行 | 未开始 |
| 2.6 | `ops_inspect_redis` 工具包装 + 阈值告警 | 碎片率/命中率异常进 warnings | 未开始 |

## P3 策略层（2 天）

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 3.1 | `policy/guard.ts`：realpath + 白名单根 | 路径穿越与符号链接穿越被拒 | 未开始 |
| 3.2 | `policy/audit.ts`：`tools/result` 观察器 | 审计 JSONL 每条工具调用都记录 | 未开始 |

## P4 profile 与 persona（1 天）

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 4.1 | `cordis.patch.yml`：插件挂载 + 工具过滤 | bash/write/edit 不可见 | 未开始 |
| 4.2 | `persona/patrol.md` + section 注册 | persona 出现在 system prompt | 未开始 |
| 4.3 | Config 默认值 + webserver 绑定配置 | `--profile ops-web` 可启动 | 未开始 |

## P5 测试（3 天）

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 5.1 | `log-summary.test.ts` | 归一化、聚类、计数断言 | 未开始 |
| 5.2 | `guard.test.ts` | 越界路径、符号链接穿越 | 未开始 |
| 5.3 | `adapters.test.ts` | nginx/redis 解析纯函数断言 | 未开始 |
| 5.4 | `injection.test.ts`：20 条注入样本 | 全部通过，无副作用 | 未开始 |

## P6 部署（2 天）

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 6.1 | 服务账号 + 目录 + 权限 | `dsh-ops` 能读 `/var/log`、无 sudo | 未开始 |
| 6.2 | Caddy 反代 + HTTPS + Basic Auth | 浏览器访问正常 | 未开始 |
| 6.3 | systemd 服务 | 重启后自动恢复 | 未开始 |
| 6.4 | session 清理 cron | `--dry-run` 正确 | 未开始 |

## P7 验证与数据（1 天）

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 7.1 | 10 次真实巡检 | 报告质量检查 | 未开始 |
| 7.2 | 成本数据 | token/耗时/调用次数 P50/P95 | 未开始 |
| 7.3 | 注入测试在服务器复跑 | 拦截率 100% | 未开始 |

## 每日纪律

- 每天结束更新本文件的"状态"列，只改状态不改历史。
- 每个单元必须能不看代码讲清"做了什么、为什么、代价是什么"。
- 越界的新想法先写 `proposed/` Agent Note，不先写代码。

## v2 候选（不在当前范围）

执行类工具（L2）、数据库/MQ 适配器、定时自动巡检、多机巡检。触发条件见 [scope-and-boundaries.md#deferred](scope-and-boundaries.md#deferred)。
