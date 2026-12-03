# 执行计划

本文件是当前进度的投影，不是历史流水账。每个工作单元完成后更新对应状态。历史在 git commit 与 Agent Note 里。

**范围**：v1 纯只读巡检，8 个工具（系统层 6 + nginx/Redis 适配器 2）。

## 状态总览

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 仓库骨架 + 文档体系 | 完成 |
| P1 | 系统层 6 个工具 | 完成 |
| P2 | nginx + Redis 适配器 | 完成 |
| P3 | 策略层（guard + 审计） | 完成 |
| P4 | profile + persona + 工具过滤 | 完成 |
| P5 | 测试（含注入测试集） | 完成 |
| P6 | WSL 本地部署验证 | 完成 |
| P7 | 真实巡检与成本数据 | 待 API key |
| P8 | 云端部署 | 延后（等服务器内存空闲） |

## P0 仓库骨架与文档体系

| # | 任务 | 状态 |
|---|---|---|
| 0.1 | 目录结构 | 完成 |
| 0.2 | 根 AGENTS.md | 完成 |
| 0.3 | 文档规范 `docs/AGENTS.md` | 完成 |
| 0.4 | 架构文档 | 完成 |
| 0.5 | 边界文档 | 完成 |
| 0.6 | 术语表 | 完成 |
| 0.7 | Agent Note 体系 + 决策记录 | 完成 |
| 0.8 | 基础配置（package.json / tsconfig / .gitignore / .gitattributes） | 完成 |
| 0.9 | 文档检查脚本 `scripts/check-docs.mjs` | 完成 |

## P1 系统层工具

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 1.1 | 包骨架 + `apply()` + Config schema + `resolveConfig` | 类型检查通过 | 完成 |
| 1.2 | `ops_read_log` summary 模式 + `extract/log-summary.ts` | 24 个提取测试通过 | 完成 |
| 1.3 | `ops_read_log` raw 模式 + 字节/行数上限 | 11 个测试通过 | 完成 |
| 1.4 | `ops_inspect_disk` + `ops_inspect_process` | 解析测试通过 | 完成 |
| 1.5 | `ops_inspect_service` + `ops_inspect_cert` | 解析测试通过 | 完成 |
| 1.6 | `ops_report` + 日期归档 + index | 报告落盘 | 完成 |

## P2 中间件适配器

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 2.1 | `adapters/nginx.ts`：`nginx -T` 解析 + stub_status | 53 个适配器测试通过 | 完成 |
| 2.2 | `adapters/redis.ts`：INFO + SLOWLOG + 阈值 | 同上 | 完成 |
| 2.3 | `adapters/credentials.ts`：环境变量凭据 | 密码不进命令行 | 完成 |
| 2.4 | `ops_inspect_nginx` / `ops_inspect_redis` 工具包装 | 用注入的 runner 调用适配器 | 完成 |

## P3 策略层

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 3.1 | `policy/paths.ts`：`isUnderRoots` + realpath | 符号链接穿越被拒 | 完成 |
| 3.2 | `policy/guard.ts`：单调否决 + fail closed | 35 个 guard 测试通过 | 完成 |
| 3.3 | `policy/audit.ts`：`tools/result` + `tools/pre-execute` 打点 | 耗时是真实测量而非 0 | 完成 |

## P4 profile 与 persona

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 4.1 | `cordis.patch.yml`：插件插入 + 12 个通用工具关闭 | dump 确认 disabled | 完成 |
| 4.2 | `persona/patrol.ts` + section 注册 | persona 进 system prompt | 完成 |
| 4.3 | profile 模板（`scripts/profile-template/`） | `--dump-config` 无警告 | 完成 |

## P5 测试

| # | 任务 | 数量 | 状态 |
|---|---|---|---|
| 5.1 | `log-summary.test.ts` | 24 | 完成 |
| 5.2 | `read-log.test.ts` | 11 | 完成 |
| 5.3 | `parse-system.test.ts` | 19 | 完成 |
| 5.4 | `adapters.test.ts` | 53 | 完成 |
| 5.5 | `guard.test.ts` | 35 | 完成 |
| 5.6 | `injection.test.ts`（20 条注入样本） | 38 | 完成 |
| 合计 | | **180** | 全部通过 |

## P6 WSL 本地部署

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 6.1 | Ubuntu 24.04 WSL + Node 24 + DSH 0.2.3-alpha.2 | `dsh --version` 正常 | 完成 |
| 6.2 | `scripts/link-dsh-local.sh`：链接 DSH 包供测试 | 测试能 import DSH | 完成 |
| 6.3 | `scripts/deploy-to-wsl.sh`：复制包 + 写 profile + 链接依赖 | 插件可被 import | 完成 |
| 6.4 | `scripts/e2e-wsl.sh`：静态验证 | 8 项检查全绿 | 完成 |

## P7 真实巡检（待 API key）

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 7.1 | `dsh --profile headless` 跑一次真实巡检 | 报告落盘 | 待 API key |
| 7.2 | 10 次巡检的成本数据 | token/耗时 P50/P95 | 待 API key |
| 7.3 | 注入测试在真实模型下复跑 | 无副作用 | 待 API key |

## P8 云端部署（延后）

等云服务器内存有空闲后再做。部署经验见 [cloud-deployment-notes.md](cloud-deployment-notes.md)。

| # | 任务 | 状态 |
|---|---|---|
| 8.1 | 服务账号 + 目录 + 权限 | 未开始 |
| 8.2 | Caddy 反代 + HTTPS + Basic Auth | 未开始 |
| 8.3 | systemd 服务 | 未开始 |
| 8.4 | session 清理 cron | 未开始 |

## P9 多子代理编排（进行中）

主 agent 派三个子代理并行巡检（system / logs / middleware），汇总后出报告。设计见 [plan-orchestration.md](plan-orchestration.md)，实测见 [testing-orchestration-3way.md](testing-orchestration-3way.md)。

| # | 任务 | 验收 | 状态 |
|---|---|---|---|
| 9.1 | 恢复 `tool-subagent`（web-app 默认关闭，需显式 `disabled: false`） | dump 显示 enabled | 完成 |
| 9.2 | Config 加 `orchestratorEnabled` / `orchestratorMaxChildren` | 单元测试 | 完成 |
| 9.3 | 编排 persona（3 路分组 + 文本契约） | 进 system prompt | 完成 |
| 9.4 | WSL 装 nginx + redis + 造测试数据 | `stub_status` 可读 | 完成 |
| 9.5 | 第 1 轮 3 路并发实跑 | 出报告，发现 `ops_inspect_disk` NaN 缺陷 | 完成 |
| 9.6 | 修 NaN 缺陷（drvfs 的 `-` 百分比） | 3 个新测试 | 完成 |
| 9.7 | 第 2 轮实跑 | 暴露 `MALFORMED_RESPONSE` | 完成 |
| 9.8 | 修 persona 内嵌 JSON 模板问题 | 改为文本契约 | 完成 |
| 9.9 | 第 3 轮实跑 | 全工具 0 失败，报告正常 | 完成 |
| 9.10 | 把测试夹具移出生产日志路径 | 巡检不再误报夹具 | 未开始 |
| 9.11 | 连续 3 轮验证无 `MALFORMED_RESPONSE` | 概率故障确认消除 | 未开始 |
| 9.12 | 扩到 7 路（可选） | 确认限流与 `maxActiveSubagents` | 未开始 |

## 每日纪律

- 每天结束更新本文件的"状态"列，只改状态不改历史。
- 每个单元必须能不看代码讲清"做了什么、为什么、代价是什么"。
- 越界的新想法先写 `proposed/` Agent Note，不先写代码。

## v2 候选（不在当前范围）

执行类工具（L2）、数据库/MQ 适配器、定时自动巡检（复用 DSH schedule，方案见 [决策记录](../.agents/notes/proposed/process/2026-12-03-schedule-over-systemd.md)）、多机巡检。触发条件见 [scope-and-boundaries.md#deferred](scope-and-boundaries.md#deferred)。
