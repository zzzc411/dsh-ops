# 计划：把 ops-sentinel 改造为多子代理编排的运维监控系统

> 日期：2026-12-04
> 目标：主 agent 把探测维度分派给多个子 agent 并行扫描，汇总后决策并出报告；支持实时监控与定时巡查；部署到 WSL，用浏览器验证工具能力。
> 状态：待确认后开工。

---

## 0. 先说清楚一个判断：不装 dsh-superagent

你原本是想装 [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)。读过它的 `SETUP.md` 与 `docs/001-domain.md` 后，结论是**它解决的不是这个问题**。

它的领域模型是：`Source(GitHub/飞书) → Trigger → Thread → Eval(准入) → Ticket → Assignment → Executor Session`。其中：

- **Source 只实现了 GitHub 与飞书**，没有定时器，也没有系统指标来源；
- **Eval 是"这个活该不该接"的准入判断**，产出 Mandate（授权范围），不是"把活分给多个专项子 agent"；
- **Executor 一个 Ticket 一个 Session**，用来 checkout 仓库、改代码、开 PR。它的定位是"接软件开发请求"。

而你要的是"主 agent 扇出给 7 个专项子 agent 并行探测，再汇总决策"。这是 DSH 内置 `subagent` 的形态。superagent 里没有这个概念。

**错误地把两者拼起来，会得到一个既没有它的 PR 流水线、也没有我们多路并行的四不像。** 所以本轮不装它。如果以后要"从 GitHub Issue 触发运维检查"，那时再写一个 Source 插件接进去才合理——那是另一个需求。

---

## 1. 现状与要做的事

### 1.1 现在是什么

- `ops-sentinel` 8 个工具已实现，272 个测试全绿；
- profile `ops-web` 能启动，web 在 3080；
- **但 `tool-subagent`、`tool-subagent-fork`、`tool-agent-team` 被我之前的 patch 关掉了**——这是本轮第一件要改的事；
- `subagent` 服务与 `subagent-spawn-in-process` provider 本来就在 base 里启用；
- `schedule` 与 `tool-schedule` 在 base 里，可用来做定时巡查。

### 1.2 目标形态

```
定时触发（DSH schedule, target:new）
        │  或  浏览器里手动说一句
        ▼
主 agent（lead）
  ├─ 用 subagent 工具扇出 7 路并行探测（maxActiveSubagents 默认 8）
  │    ├─ disk-probe      ops_inspect_disk
  │    ├─ proc-probe      ops_inspect_process
  │    ├─ svc-probe       ops_inspect_service
  │    ├─ cert-probe      ops_inspect_cert
  │    ├─ log-probe       ops_read_log (summary)
  │    ├─ nginx-probe     ops_inspect_nginx
  │    └─ redis-probe     ops_inspect_redis
  │        每路返回结构化 findings，不返回原文
  ▼
主 agent 汇总 + 去重 + 定级 → 调用 ops_report 写报告
  ▼
报告落在 reportDir/{date}/，审计落在 auditDir/
```

### 1.3 三条硬约束（必须在实现前想清楚）

**约束 1：`maxDepth` 默认 1，但够用。**
主 agent（depth 0）→ 子 agent（depth 1）正好一层。不需要改。但如果子 agent 再想派孙子就超限了——本设计不需要。

**约束 2：子 agent 跑完后结果回主 agent，主 agent 才能决策。**
这会带来两轮模型调用（派发 + 汇总），token 成本比单 agent 顺序跑高。需要实测并如实记录代价。

**约束 3：子 agent 会继承主 agent 的工具集与 sandbox。**
7 个子 agent 各自能跑 shell。这是既有的安全取舍（见 `2026-12-03-controlled-shell-v1.md`），多代理会放大它——并发 7 个 shell 命令。需要在计划里明确这一点。

---

## 2. 分阶段计划

### Phase 1 — 恢复 subagent 能力（0.5 天）

| # | 任务 | 验收 |
|---|---|---|
| 1.1 | 改 `scripts/profile-template/cordis.patch.yml`：去掉对 `tool-subagent` / `tool-subagent-fork` 的 disable | dump 里这两行不再 `disabled: true` |
| 1.2 | 保持 `tool-workflow` / `tool-agent-team` 关闭（本轮不用 team 任务板） | dump 确认 |
| 1.3 | 重跑 `deploy-to-wsl.sh` + `e2e-wsl.sh` | 静态检查全绿 |
| 1.4 | 确认 `subagent` 工具对模型可见 | 在浏览器里问 agent "你有哪些工具"，能看到 subagent |

### Phase 2 — 编排 persona（0.5 天）

| # | 任务 | 验收 |
|---|---|---|
| 2.1 | 新增 `src/persona/orchestrator.md`：主 agent 的编排规则（何时扇出、每路返回什么格式、如何汇总） | 文本进 system prompt |
| 2.2 | 定义子任务的**结构化返回契约**：每路必须返回 `{dimension, severity, findings[], evidence}`，无 finding 也要显式返回空数组 | persona 里写死格式 |
| 2.3 | 主 agent 的决策规则：去重、跨维度关联（如"磁盘满 + 日志暴涨"合成一条）、定 P0-P3 | 写在 persona |
| 2.4 | Config 加字段 `orchestratorEnabled`（默认 false），可关闭退回单体巡检 | 单元测试 |

**为什么用子 agent 而不是让主 agent 顺序调 8 个工具**：并行墙钟更短，且每路上下文独立、不互相污染。但必须实测省了多少时间、多花了多少 token，不能空口说。

### Phase 3 — 实时监控（1 天）

"实时监控"这个需求和"定时巡查"不同，要单独设计。

| 方案 | 做法 | 代价 |
|---|---|---|
| 3a（推荐） | `ops_read_log` 加 `follow` 模式：只读增量（按 inode + offset 记位），配合 DSH schedule 的最小间隔 60 秒轮询 | 需要持久化读位，否则每次从头读 |
| 3b | 用 `bash` 跑 `tail -f` + 后台 job | 依赖 bash 具名 `run_in_background`，且难以结构化 |
| 3c | 接真正的指标系统（Prometheus） | 超出当前范围，明确不在本轮 |

本轮做 **3a 的最小版**：`ops_watch_log` 工具，接受一个 path 和上次 offset，返回新增行的摘要 + 新 offset。不引入常驻进程。

### Phase 4 — 定时巡查（0.5 天）

| # | 任务 | 验收 |
|---|---|---|
| 4.1 | 在 profile 里启用 `schedule` 与 `tool-schedule` | dump 确认 |
| 4.2 | 通过 `schedule_create` 创建巡检任务（`cron: 0 2 * * *`, `target: new`） | `schedule_list` 能看到 |
| 4.3 | 把间隔临时调成 2 分钟做一次真实验证 | 观察到新 session + 新报告 |
| 4.4 | 改回每天 02:00 | — |

### Phase 5 — WSL 重新部署与浏览器验证（1 天）

| # | 任务 | 验收 |
|---|---|---|
| 5.1 | 重跑 `tsc -p tsconfig.build.json` + 全量测试 | 0 错误 |
| 5.2 | `deploy-to-wsl.sh` 重新部署 | 插件加载 |
| 5.3 | 启动 `dsh --profile ops-web` | 3080 可访问 |
| 5.4 | **用浏览器打开，逐个测试 8 个工具** | 每个工具真实返回结果（见第 3 节清单） |
| 5.5 | 测试编排流程：让它"巡检整机" | 观察到扇出 7 路 + 汇总 + 报告落盘 |
| 5.6 | 记录实测数据（token、耗时、并行收益） | 写进 `docs/testing-report.md` |

---

## 3. 浏览器验证清单（Phase 5.4）

每个工具单独测一次，验证"能真的拿到数据"而不只是"注册上了"：

| 工具 | 测试输入 | 期望结果 |
|---|---|---|
| `ops_read_log` | `/var/log/syslog`, mode=summary | 返回聚类摘要，不超 64KB |
| `ops_read_log` | `/var/log/syslog`, mode=raw, offset=1, limit=20 | 返回 20 行 |
| `ops_read_log` | `/etc/shadow` | **被 guard 拒绝**（关键负向测试） |
| `ops_inspect_disk` | 无参 | 文件系统 + inode + 大文件 |
| `ops_inspect_process` | 无参 | CPU/内存 top + OOM |
| `ops_inspect_service` | `["ssh", "cron"]` | 状态 + 重启次数 |
| `ops_inspect_cert` | `["example.com"]` | 证书到期天数（可能因无网络失败，属正常） |
| `ops_inspect_nginx` | 无参 | 未装 nginx 时返回 warning 而不是崩 |
| `ops_inspect_redis` | 无参 | 未装 redis 时返回 warning |
| `ops_report` | 一条 find + 一条 P2 | 报告落盘，index 更新 |

**浏览器验证的方式**：用 ego 浏览器工具连到 WSL 里 DSH 的 3080 端口，实际操作 GUI——发消息、看工具调用卡片、看报告卡片。不是只发 API 请求。

---

## 4. 安全影响（必须记录）

引入多子代理后：

1. **并发 shell 命令从 1 条变成最多 7 条**。sandbox 与账号权限仍是唯一约束。
2. **子 agent 继承主 agent 的权限**，没有额外限制。`subagent` 的 depth 只限制层数，不限制能力。
3. **需要新增 Agent Note** 记录这个决策：为什么接受"7 个并发 shell"这个风险放大，以及缓解手段。

缓解手段（本轮要做的）：
- 子 agent 的 persona 明确"只调用分配给你的那一个工具，不要用 bash"；
- 但这条路是**提示不是强制**——如实写进 Agent Note，不假装它有效。

---

## 5. 风险与回退

| 风险 | 应对 |
|---|---|
| 子 agent 返回格式不受控，主 agent 汇总失败 | persona 里给严格的 JSON 契约 + 主 agent 校验；失败则降级为单体顺序巡检 |
| 7 路并行导致 API 限流 | `maxActiveSubagents` 调到 4 |
| 每次巡检 token 成本超预期 | 实测后决定：低频维度（证书）改成每天一次，高频维度（磁盘）每次跑 |
| 编排反而变慢 | 实测对比单体顺序 vs 多路并行，数据说话；慢了就退回单体 |
| WSL 里没装 nginx/redis，两个适配器测不了 | 在 WSL 里装 nginx + redis 造真实数据 |

**整体回退**：Config 里的 `orchestratorEnabled=false` 退回单体巡检，不改代码。

---

## 6. 本轮不做

- 不装 dsh-superagent（理由见第 0 节）；
- 不用 team 任务板（`tool-agent-team` 保持关闭）——7 路并行是扇出-汇总，不是协作编辑；
- 不做 Prometheus 指标接入；
- 不做 L2 执行类工具（重启服务等）；
- 不做多机巡检。

---

## 7. 需要你先确认的三件事

1. **要不要在 WSL 里装 nginx + redis**，让两个适配器有真实数据可测？否则它们只能测"未安装时返回 warning"。
2. **API key 怎么注入**（环境变量名 / 文件路径）。没有 key 整个浏览器验证做不了。
3. **7 路并发可接受吗**？如果担心限流或成本，我可以先做 3 路（系统层合并成 1 路 + nginx + redis）。
