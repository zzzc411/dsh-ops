# 计划：工作区、经验沉淀、可观测性与配置界面

> 日期：2026-12-04
> 状态：待确认后开工
> 前置：v1 巡检链路已在 WSL 跑通（8 工具、3 路并发、277 测试），见 [testing-orchestration-3way.md](testing-orchestration-3way.md)

---

## 0. 三件先说清楚的事

### 0.1 「把 DSH 当 Langfuse 用」能做到，但不是照搬

我核对了 DSH 的三处能力：

- `ctx.otel.createEventReporter(options)` 可以自建 OTel 通道，**端点自己指定**，能指向 Langfuse 的 OTLP endpoint；
- 13 种核心 session 事件（`turn/start`、`step/start`、`tool/call`、`tool/result`、`turn/end` 等）**都带 seq**，足以算出工具耗时、成功率、调用链；
- 但 DSH 自带的 `session-telemetry-otel` 只支持 `FEEDBACK_ONLY`（用户给反馈才导出），**不能直接用**。

所以路线是**自建**：订阅 `session/event` 流，本地算指标 + 本地存 JSONL。想接 Langfuse 时，同一个收口多挂一个 exporter 即可。

**这不是"Langfuse 替代品"**：Langfuse 的 trace/span 树、prompt 版本、成本核算、数据集回放，DSH 的事件流里没有现成对应物。我们能做的是**调用链可观测**——每个 turn/step/工具调用的耗时、成败、参数摘要。定位是"够用的自建链路追踪"，不是"完整的 LLM 可观测平台"。

### 0.2 目录结构有个硬约束：DSH 已经按工作区分组 session

实测确认：`/root/.dsh/sessions/` 下的目录名是工作区路径的编码（`--root-ops-workspace--`）。这意味着**"不同工作区做不同排查"是 DSH 原生支持的**，不需要我们发明机制。

但**报告与经验不能放 session 目录里**——那是 DSH 的领地，格式由它管。我们的产物放自己的目录树。

### 0.3 前端配置界面是最大的工作量，要单独排期

UI 插件要动 client 侧（React + Slot 注册 + 持久化配置），和现有 server 侧插件是两套构建。这部分至少占整个计划的一半。

---

## 1. 目录规范（先行）

### 1.1 完整结构

```
/var/dsh-ops/
├── workspace/                    # 唯一的可写区（sandbox workspace-write 限定在此）
│   ├── global/                   # 全局层：跨模块的总览
│   │   ├── reports/              # 全局巡检报告
│   │   │   └── 2026-12-04T0930_patrol-all.md
│   │   ├── incidents/            # 全局级故障（跨模块关联的）
│   │   │   └── 2026-12-04T0935_nginx-upstream-mass-timeout.md
│   │   └── lessons/              # 全局经验
│   │       └── 2026-12-04T0930_parallel-patrol-tool-failure.md
│   │
│   ├── modules/                  # 按模块分（每个模块一棵子树）
│   │   ├── nginx/
│   │   │   ├── reports/
│   │   │   │   └── 2026-12-04T0930_patrol-nginx.md
│   │   │   ├── incidents/
│   │   │   │   └── 2026-12-04T0935_upstream-refused-12min.md
│   │   │   ├── lessons/
│   │   │   │   └── 2026-12-04T0940_stub-status-disabled-means-no-metrics.md
│   │   │   └── module.md         # 模块卡片：监控项、阈值、提示词、开关
│   │   ├── redis/
│   │   ├── system/               # 磁盘/进程/服务/证书
│   │   └── <模块名>/             # 用户自建
│   │
│   └── traces/                   # 可观测性数据
│       └── 2026-12-04.jsonl      # 每行一个 span
│
├── config/                       # 配置（不进 workspace，避免被 agent 改）
│   ├── modules.yml               # 模块开关、工具权限、阈值
│   └── schedule.yml              # 从 DSH schedule 同步镜像（只读副本）
│
├── audit/                        # 工具调用审计（已有）
│   └── 2026-12-04.jsonl
└── logs/                         # 进程日志
```

### 1.2 文件名规范

统一 `{ISO时间戳}_{类型}-{主体}.md`，**时间戳在前**保证 `ls` 天然按时间排序：

| 类型 | 格式 | 例子 |
|---|---|---|
| 巡检报告 | `YYYY-MM-DDTHHmm_patrol-{scope}.md` | `2026-12-04T0930_patrol-nginx.md` |
| 事故记录 | `YYYY-MM-DDTHHmm_{slug}.md` | `2026-12-04T0935_upstream-refused-12min.md` |
| 经验条目 | `YYYY-MM-DDTHHmm_{slug}.md` | `2026-12-04T0940_stub-status-disabled.md` |
| 追踪 | `YYYY-MM-DD.jsonl` | `2026-12-04.jsonl` |

**为什么用 `T` 而不是空格**：空格在 shell 与 URL 里都要转义，之前 `session-cleanup.sh` 就踩过。

**为什么时间戳精确到分钟**：一次巡检不会在同一分钟产两份报告；精确到秒会让文件名过长且难读。

### 1.3 全局放全局，模块放模块

判定规则（写进 AGENTS.md）：

| 内容 | 放哪 | 判据 |
|---|---|---|
| 单个模块的症状与修复 | `modules/<模块>/` | 只涉及一个模块的证据 |
| 跨模块的关联故障 | `global/incidents/` | 证据来自两个及以上模块 |
| 通用方法论（如"日志摘要比原文更有用"） | `global/lessons/` | 与具体模块无关，下次换机器也成立 |
| 模块专属经验（如"nginx stub_status 未开就没有连接数指标"） | `modules/nginx/lessons/` | 只在那个模块出现 |

**冲突时归模块**：拿不准就放模块，模块内的经验更具体、复用率更高。

---

## 2. 经验落库（长期记忆）

### 2.1 它解决什么问题

现在的巡检是**无状态**的：每次从零开始看日志，不知道上周同类问题怎么处理、不知道这个模块基线是多少。经验落库让下一轮巡检能带着上下文。

### 2.2 三档记忆

| 档 | 存什么 | 谁写 | 谁读 |
|---|---|---|---|
| **模块基线** | 该模块的正常范围（nginx 平时 5xx < 0.1%、Redis 命中率 > 90%） | 首轮巡检 + 人工确认 | 每轮巡检 |
| **事故档案** | 发生过什么、证据、怎么解决的 | 巡检发现 + 人工补结论 | 判断"这是新的还是复发" |
| **经验条目** | 可复用的判据（"出现 X 时先查 Y"） | 巡检结束 + 人工审核 | 写进 persona，指导下次 |

### 2.3 实现

不引入向量库（超出范围）。**用 markdown 文件 + 索引**：

- 每个模块的 `module.md` 里维护一个"已知问题"表；
- 巡检开始时，把该模块的 `module.md` 与最近 5 条 `lessons/` 读进上下文；
- 巡检结束后，agent 自己判断有没有新经验，有的话调 `ops_record_lesson` 写一条。

**新增两个工具**：

| 工具 | 作用 | 写入范围 |
|---|---|---|
| `ops_recall` | 读模块基线与近期经验，返回结构化上下文 | 只读 |
| `ops_record_lesson` | 写一条经验或更新基线 | 只能写 `lessons/` 与 `module.md` |

**关键约束**：`ops_record_lesson` 的写入**必须经过 guard 校验路径**，且**不能覆盖已有文件**（只追加或新建），防止模型把历史经验"改坏"。

### 2.4 一个诚实的限制

LLM 写的"经验"可能不准。缓解：每条经验必须带 `evidence`（哪次巡检、哪个证据），人工可以否掉。**不要把模型总结当权威**——它是加速检索的索引，不是真相。

---

## 3. 可观测性（DSH 当自建 Langfuse）

### 3.1 采集

订阅 DSH 的 `session/event`，把事件对翻译成 span：

| 事件对 | 产出 span | 字段 |
|---|---|---|
| `turn/start` → `turn/end` | turn span | 时长、结束原因（completed/max-tokens/error/…）、token 用量 |
| `step/start` → `step/end` | step span + LLM 调用 | 时长、模型、输入/输出 token |
| `tool/call` → `tool/result` | tool span | 工具名、时长、是否 `isError`、参数摘要（脱敏） |
| `subagent` 派发 → 完成通知 | delegation span | 子代理名、时长、是否返回 |

**不采的东西**：prompt 全文、工具结果全文。理由：体积大且含敏感数据。只存摘要与哈希。

### 3.2 指标

每条 trace 记录算完存进 `traces/YYYY-MM-DD.jsonl`，同时维护聚合：

- 工具成功率（按工具、按模块、按小时）
- P50/P95 耗时（按工具、按 step）
- turn 结束原因分布
- 每次巡检的总 token 与成本

### 3.3 展示

界面里一个"可观测性"卡片：工具成功率表、耗时分布、最近失败列表。数据来自本地 JSONL，不依赖外部服务。

### 3.4 能不能接 Langfuse

能，留一个 exporter 接口：

```ts
interface TraceSink {
  record(span: Span): Promise<void>
}
```

默认实现写 JSONL；想接 Langfuse 时加一个 `OtlpSink`，用 `ctx.otel.createEventReporter` 推 OTLP。**但字段映射要自己想**——Langfuse 的 trace→generation→span 语义和我们的 turn→step→tool 不是一一对应。

---

## 4. 配置界面（左上角插件入口）

### 4.1 形态

在 `sidebar.panellist.actions` 注册一个入口，点进去是卡片列表：

```
┌─ 运维监控 ────────────────────┐
│ ┌────────────┐ ┌────────────┐ │
│ │ nginx      │ │ redis      │ │
│ │ ● 开启     │ │ ● 开启     │ │
│ │ 上次: 09:30│ │ 上次: 09:30│ │
│ └────────────┘ └────────────┘ │
│ ┌────────────┐ ┌────────────┐ │
│ │ system     │ │ + 新建模块 │ │
│ │ ○ 关闭     │ │            │ │
│ └────────────┘ └────────────┘ │
└───────────────────────────────┘
```

点卡片进详情：

```
┌─ nginx ─────────────────────────┐
│ 监控开关          [●]           │
│                                 │
│ 可用工具                        │
│  ☑ ops_inspect_nginx            │
│  ☑ ops_read_log                 │
│  ☐ bash（shell 能力）           │
│                                 │
│ 定时巡检                        │
│  [●] 启用   频率 [每天 02:00 ▾] │
│                                 │
│ 提示词                          │
│  ┌────────────────────────────┐ │
│  │ 重点关注 upstream 超时...   │ │
│  └────────────────────────────┘ │
│                                 │
│              [在工作区激活]      │
└─────────────────────────────────┘
```

### 4.2 配置存哪

`/var/dsh-ops/config/modules.yml`，**不进 workspace**——否则 agent 能改自己的监控配置。

```yaml
modules:
  nginx:
    enabled: true
    tools: [ops_inspect_nginx, ops_read_log]
    allowShell: false
    schedule:
      enabled: true
      cron: "0 2 * * *"
      timezone: Asia/Shanghai
    prompt: |
      重点关注 upstream 超时与 5xx 比例。
```

### 4.3 「在工作区激活」是什么意思

把当前配置应用到正在进行的会话：切工具集、更新 persona 段落、按需创建 schedule 任务。

**这需要改 DSH 的运行时状态**，而 DSH 的 `tools.restrict` 是 per-scope 的。所以要搞清楚是"新建会话生效"还是"当前会话立即生效"——**我倾向于只对新建会话生效**，避免运行中改变工具集导致的混乱。

### 4.4 「只读 vs 开放 shell」的选择

这是界面上最危险的一个开关。设计约束：

- 默认「只读」：`ops_*` 工具可用，`bash` 不可见；
- 切到「开放 shell」：`bash` 可见——**但插件会因此停在 pending**（`ctx.shell` 需要 `tool-bash`）。

**这是个死结**：`tool-bash` 是全局配置行，不是 per-session 能开关的。所以界面上这个开关**只能控制"模型是否被允许调用 bash"**（通过 `tools.restrict` 的 per-scope 过滤），不能真的卸载 `tool-bash`。

需要在实现时验证 `ctx.tools.restrict` 能否在 agent scope 上按会话生效。

---

## 5. 定时巡检（复用 DSH schedule）

已在 [schedule 决策](../.agents/notes/proposed/process/2026-12-03-schedule-over-systemd.md) 定过。本轮的新增：

- 每个模块的 schedule 任务用一个固定的 `title`（`patrol:nginx`），便于界面按模块列出来；
- `target: new` 每次新会话；
- 界面上的"频率"选择映射到 `cron` 或 `every` 时序；
- **启用/停用**通过 `schedule_edit` 的 `active` 字段，不删任务。

---

## 6. 分阶段计划

### Phase A — 目录与命名规范（0.5 天）

| # | 任务 | 验收 |
|---|---|---|
| A1 | 定目录树，写进 `docs/workspace-layout.md` | 文档检查通过 |
| A2 | 规范写进 `AGENTS.md`（全局/模块归属判据、文件名格式） | — |
| A3 | `ops_report` 支持 `scope` 参数（global / modules/nginx） | 报告落到对应目录 |
| A4 | 迁移现有报告 | 历史文件按新规范归位 |

### Phase B — 经验落库（1.5 天）

| # | 任务 | 验收 |
|---|---|---|
| B1 | `ops_recall` 工具：读 `module.md` + 近 5 条 lessons | 返回结构化上下文 |
| B2 | `ops_record_lesson` 工具：追加经验，不覆盖 | guard 校验通过，有测试 |
| B3 | `module.md` 的结构定义（基线、已知问题表） | 有模板 |
| B4 | persona 更新：巡检开始先 recall、结束判断要不要 record | — |
| B5 | 端到端：第一轮产出经验，第二轮读得到 | 实测 |

### Phase C — 可观测性（2 天）

| # | 任务 | 验收 |
|---|---|---|
| C1 | 订阅 `session/event`，配对成 span | 单元测试 |
| C2 | 写 `traces/YYYY-MM-DD.jsonl` | 实测有数据 |
| C3 | 聚合指标（成功率、P50/P95、结束原因分布） | 有查询函数 |
| C4 | `TraceSink` 接口 + JSONL 实现 | 可换 exporter |
| C5 | 脱敏：不存 prompt 全文与工具结果全文 | 代码审查 |

### Phase D — 配置界面（3 天，最大块）

| # | 任务 | 验收 |
|---|---|---|
| D1 | client 插件骨架 + 在 `sidebar.panellist.actions` 注册入口 | 侧边栏出现「运维监控」 |
| D2 | 卡片列表页（模块 + 开关 + 上次巡检时间） | 能列出 |
| D3 | 卡片详情页（工具开关、shell 开关、schedule、提示词） | 能编辑 |
| D4 | 配置持久化到 `config/modules.yml` + Config schema | 可读写 |
| D5 | 「在工作区激活」——新建会话应用配置 | 实测生效 |
| D6 | 验证 `tools.restrict` 能否 per-session 控制 bash | **可能失败，见 4.4** |

### Phase E — 定时巡检（0.5 天）

| # | 任务 | 验收 |
|---|---|---|
| E1 | 从配置生成 schedule 任务 | `schedule_list` 可见 |
| E2 | 启用/停用同步 | 开关生效 |
| E3 | 实测：把间隔调成 2 分钟，观察新会话与报告 | 有数据 |

### Phase F — 联调与文档（1 天）

| # | 任务 | 验收 |
|---|---|---|
| F1 | 全局总览：主 agent 汇总各模块 | 出一份全局报告 |
| F2 | 浏览器完整走查 | 截图证据 |
| F3 | 文档更新（架构、边界、plan） | 检查通过 |

**总计约 8.5 天。**

---

## 7. 三个必须先验证的技术风险

按风险排序，**每个都可能在实现中途推翻设计**：

| 风险 | 验证方式 | 若失败的退路 |
|---|---|---|
| **`tools.restrict` 能否 per-session 控制 bash**（4.4） | 在 WSL 里建两个会话，一个 allow bash 一个 deny，看工具列表 | 退化成"全局开关 + 重建 profile" |
| **client 插件能否在这个 DSH 版本注册到 `sidebar.panellist.actions`** | 做一个最小 UI 插件试注册 | 退到一个独立页面路由 |
| **`session/event` 是否包含足够的 token 用量字段** | 读一次真实会话日志确认 | 只算耗时与成功率，不算 token 成本 |

**建议：Phase A/B 先做（风险低），Phase C 与 D 开工前各花半天验证上面 2、3 项。**

---

## 8. 明确不做的

- **不做向量检索**：经验库用 markdown + 索引，够用；
- **不做完整 Langfuse 替代**：没有 prompt 版本管理、数据集回放、成本核算；
- **不做多机聚合**：仍是单机，多机是 v2；
- **不让 agent 改自己的监控配置**：`config/` 在 workspace 外；
- **不做实时流式看板**：JSONL 落盘 + 按需查询，不做 websocket 推送。

---

## 9. 需要你确认

1. **Phase D 是最大块（3 天）且风险最高**，要不要先只做「配置文件的读写 + CLI 校验」，界面留到后面？
2. **经验库的"人工审核"环节**要不要做？做的成本高，不做就有模型写错经验污染后续巡检的风险。
3. **监控对象**：你现在的服务器上到底有哪些模块要监控？（nginx / redis / 你的 Java 服务 / 数据库 / MQ）这决定初始的 `modules.yml`。
