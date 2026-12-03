# 架构

本文件定义 dsh-ops 的组装方式、运行路径与不变量。改动 `packages/` 前必读。决策的"为什么"在 `.agents/notes/`，能力清单与"不做什么"在 [scope-and-boundaries.md](scope-and-boundaries.md)。

## 一句话架构

一个 DSH function plugin，注册 8 个只读工具、挂 1 个路径 guard、1 个审计观察器、1 段 persona，通过 profile patch 挂到 `dsh --profile web` 上，让 agent 巡检服务器并产出 Markdown 报告。

## 分层图

```
┌ 用户面   浏览器 → Caddy(HTTPS+BasicAuth) → DSH Web GUI (127.0.0.1:5570)
├ 模型面   DSH agent loop（turn/step、工具流水线、system prompt 组装）
├ 插件面   @zzzc411/ops-sentinel   ← 本仓库唯一发布物
│           ├ tools/     8 个只读工具（模型可见）
│           ├ adapters/  nginx、redis 的采集与解析
│           ├ extract/   日志关键提取（确定性，不调 LLM）
│           └ policy/    guard（路径白名单）+ audit（结果观察）
└ 系统面   Linux: /var/log、/proc、systemctl、nginx -T、redis-cli
```

## 运行路径：一次巡检请求怎么走

```
用户浏览器输入"巡检这台服务器"
  → DSH 组装 system prompt（含 persona + 8 个工具的 schema）
  → 模型决定调用 ops_read_log / ops_inspect_* 等工具
  → 每个工具调用经过 DSH 流水线：
      prepare ──► tools/pre-execute 瀑布（本插件无 listener）
             ──► ctx.tools.guard（本插件：路径白名单校验，只能 deny 或放行）
             ──► dispatch ──► 工具体 execute（走 ctx.shell / ctx.fs）
             ──► complete ──► tools/post-execute（无 listener）
                           ──► projectContent / finalizeContent
                           ──► tools/result（本插件：写审计 JSONL）
  → 模型汇总调用结果，调用 ops_report 产出 Markdown
  → 报告写入 reportDir/{date}/{timestamp}_{slug}.md
```

## 不变量

以下每条都是长期有效的约束，改动它们等于改架构，必须先写 Agent Note。

1. **模型可见的工具集 = 8 个只读工具。** 任何新增工具都会扩大安全面，必须有 Agent Note 与注入测试覆盖（见 [scope-and-boundaries.md](scope-and-boundaries.md#capabilities)）。

2. **唯一的写操作是写报告。** 工具体只能通过 `ctx.fs.writeText` 向 `config.reportDir` 写入 Markdown。没有写 `/etc`、没有写配置文件、没有重启服务。

3. **路径校验在 guard 层完成，不在工具体里。** guard 用 `realpath` 解析后比对白名单根，防符号链接穿越。工具体里的校验只是给模型可读的错误信息，不是安全边界。

4. **日志原文不进入模型上下文。** `ops_read_log` 默认走 summary 模式，返回结构化的聚类摘要（字节上限 `extractMaxOutputBytes`）。原始行只在显式 `mode: 'raw'` 时返回，且受 `readMaxBytes`/`readMaxLines` 约束。

5. **中间件适配器只读，且失败不致命。** 适配器采集不到（如 `stub_status` 未开启、Redis 密码缺失、`CONFIG` 命令被禁用）时，必须在 `warnings` 里记录原因并继续，不能抛错中断巡检。

6. **审计是 append-only。** `tools/result` 观察器只追加 JSONL，不修改、不删除历史记录。审计表与 session log 分开存放。

7. **不改 DSH 核心。** 只用下面列出的公共 API。

## DSH 公共扩展面（允许依赖的 API）

| API | 用途 |
|---|---|
| `ctx.tools.register(defineTool({...}))` | 注册工具，返回 disposer |
| `ctx.tools.guard(fn)` | 单调否决（只能 deny 或弃权） |
| `ctx.on('tools/result', fn)` | 观察冻结后的工具结果 |
| `ctx.systemPrompt.section({...})` | 注册 persona 段落 |
| `ctx.shell.resolve(req)` → `ctx.shell.execute(spec)` | 执行只读 shell 命令 |
| `ctx.fs.readText(path, signal)` / `ctx.fs.writeText(path, text, signal)` | 读写文件，走 sandbox seam |
| `ctx.logger.warn` / `ctx.logger.info` | 诊断日志 |

**禁止依赖**：DSH 的内部包（`dsh-agent-loop/src/agent.ts` 之类）、未导出的私有函数、任何形如 `@deepseek-ai/dsh-*/src/*` 的深路径导入。只 import 包的公开导出。

## 工具清单

工具的**完整契约**（参数、输出 schema、agent 可见描述）在源码里，本表只做索引。

| 工具 | 文件 | 级别 | 依赖 |
|---|---|---|---|
| `ops_read_log` | `src/tools/read-log.ts` | L0 | `ctx.fs` + `extract/log-summary.ts` |
| `ops_inspect_disk` | `src/tools/inspect-disk.ts` | L0 | `ctx.shell` (`df`/`du`) |
| `ops_inspect_process` | `src/tools/inspect-process.ts` | L0 | `ctx.shell` (`ps`) |
| `ops_inspect_service` | `src/tools/inspect-service.ts` | L0 | `ctx.shell` (`systemctl`) |
| `ops_inspect_cert` | `src/tools/inspect-cert.ts` | L0 | `ctx.shell` (`openssl`) |
| `ops_inspect_nginx` | `src/tools/inspect-nginx.ts` | L0 | `adapters/nginx.ts` |
| `ops_inspect_redis` | `src/tools/inspect-redis.ts` | L0 | `adapters/redis.ts` |
| `ops_report` | `src/tools/report.ts` | L0 | `ctx.fs.writeText` |

## 数据流：日志从磁盘到报告

```
/var/log/nginx/error.log
  │ ops_read_log({mode:'summary'})
  ▼
extract/log-summary.ts
  ├ 读取（上限 extractMaxInputBytes，超出取尾部）
  ├ 归一化（时间戳/PID/IP → 占位符）
  ├ 聚类（相同归一化模式 → 同一 cluster）
  └ 计数 + 提取 topErrors
  ▼
LogSummary { totalLines, errorClusters[], httpStatus, topErrors[] }
  │ 作为工具结果回到模型
  ▼
ops_report({findings:[...]})
  │
  ▼
reportDir/{date}/{timestamp}_{slug}.md + index.md
```

## 适配器契约

适配器（`src/adapters/`）是纯采集与解析层，**不注册工具、不碰策略**。工具层拿到适配器的结构化输出后再包装成 `output.schema` 声明的值。

适配器的通用规则：

- 只读：只允许执行白名单命令，不写任何东西；
- 容错：采集失败返回 `warnings`，不抛错；
- 凭据：不把密码放进命令行参数（用环境变量传给子进程）；
- 可测：`parse*(raw: string)` 是纯函数，单独测试。

## 安全模型

完整威胁分析在 [scope-and-boundaries.md#security](scope-and-boundaries.md#security)。这里只记架构层面的三个决定：

1. **能力不注册 > prompt 约束。** 模型做不到某件事，是因为它没有那个工具，不是因为它"被告知不要"。
2. **路径校验在 guard 不在工具。** guard 是单调的，后续 listener 无法翻案。
3. **日志是不可信输入。** 提取是确定性代码，不把原文交给模型；即使模型被注入，它没有执行写动作的工具。
