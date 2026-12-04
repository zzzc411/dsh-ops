# 工作区目录与命名规范

本文件定义 `/var/dsh-ops` 下每个目录放什么、文件怎么命名、内容归全局还是归模块。改动目录结构前必读。

## 一、完整目录树

```
/var/dsh-ops/
├── workspace/                      # 唯一可写区（sandbox workspace-write 限定在此）
│   ├── global/                     # 全局层：跨模块的总览与通用经验
│   │   ├── reports/                # 全局巡检报告
│   │   ├── incidents/              # 跨模块的关联故障
│   │   └── lessons/                # 通用方法论
│   └── modules/                    # 按模块分的子树
│       ├── nginx/
│       │   ├── reports/
│       │   ├── incidents/
│       │   ├── lessons/
│       │   └── module.md           # 模块卡片：基线、已知问题、监控配置
│       ├── redis/
│       ├── agent/                  # 你的 AI 模块（buildcloud-module-ai）
│       └── system/                 # 磁盘、进程、服务、证书
├── config/                         # 配置，在 workspace 外，agent 改不了
│   └── modules.yml
├── traces/                         # 可观测性数据
│   └── YYYY-MM-DD.jsonl
├── audit/                          # 工具调用审计（已有）
│   └── YYYY-MM-DD.jsonl
└── logs/                           # 进程日志
```

## 二、为什么 config 和 traces 在 workspace 外

| 目录 | 位置 | 理由 |
|---|---|---|
| `config/` | workspace 外 | agent 不能改自己的监控配置，否则被注入后可以关掉告警 |
| `traces/` | workspace 外 | 观测数据要防篡改，且体积增长快于报告 |
| `audit/` | workspace 外 | 审计记录不能被 agent 触碰 |
| `workspace/` | 可写 | 报告与经验是 agent 的产出，需要它写 |

## 三、文件名规范

统一格式：`{ISO时间戳}_{类型}-{主体}.md`

| 类型 | 完整格式 | 例子 |
|---|---|---|
| 巡检报告 | `YYYY-MM-DDTHHmm_patrol-{scope}.md` | `2026-12-04T0930_patrol-nginx.md` |
| 事故记录 | `YYYY-MM-DDTHHmm_{slug}.md` | `2026-12-04T0935_upstream-refused-12min.md` |
| 经验条目 | `YYYY-MM-DDTHHmm_{slug}.md` | `2026-12-04T0940_stub-status-disabled.md` |
| 追踪数据 | `YYYY-MM-DD.jsonl` | `2026-12-04.jsonl` |
| 模块卡片 | 固定名 `module.md` | 每个模块一份 |

**规则**：

1. **时间戳在前**，保证 `ls` 天然按时间排序。
2. **用 `T` 分隔日期与时间**，不用空格——空格在 shell 与 URL 里都要转义，`session-cleanup.sh` 踩过这个坑。
3. **精确到分钟**。一次巡检不会在同一分钟产两份报告；精确到秒只会让文件名变长。
4. **slug 用连字符**，全小写，只含 `[a-z0-9-]`。中文标题转为 slug 时用拼音或英文摘要。
5. **`module.md` 是固定名**，不参与时间排序，它承载的是"当前状态"而不是"某次事件"。

## 四、内容归属判据

**全局放全局，模块放模块。** 判定顺序：

```
这条内容涉及的证据来自几个模块？
├─ 一个 → modules/<该模块>/
└─ 两个或以上 → global/
     └─ 是通用方法论（换台机器也成立）？ → global/lessons/
```

| 内容 | 放哪 | 判据 |
|---|---|---|
| "nginx stub_status 未开启" | `modules/nginx/` | 证据只来自 nginx |
| "磁盘满导致 nginx 与 redis 同时报错" | `global/incidents/` | 证据跨两个模块 |
| "日志摘要比读原文更能定位聚类" | `global/lessons/` | 与方法论有关，与具体模块无关 |
| "Redis 命中率低于 70% 要查键过期" | `modules/redis/` | 模块专属判据 |

**拿不准就归模块。** 模块内的经验更具体、复用率更高；误放模块的代价是检索时多看一眼，误放全局的代价是污染所有模块的上下文。

## 五、当前启用的四个模块

| 模块 | 目录 | 监控对象 | 主要工具 |
|---|---|---|---|
| `nginx` | `modules/nginx/` | 配置、upstream、stub_status 连接数、error.log | `ops_inspect_nginx`、`ops_read_log` |
| `redis` | `modules/redis/` | 内存、命中率、键空间、慢日志、持久化状态 | `ops_inspect_redis` |
| `agent` | `modules/agent/` | 你的 AI 模块（`buildcloud-module-ai`）：traceId 链路、工具调用、耗时、迭代次数、预算 | `ops_read_log`、`ops_inspect_process`、`ops_agent_traces` |
| `system` | `modules/system/` | 磁盘、inode、进程、OOM、systemd 服务、证书 | `ops_inspect_disk`、`ops_inspect_process`、`ops_inspect_service`、`ops_inspect_cert` |

两个跨模块的工具：

| 工具 | 作用 |
|---|---|
| `ops_recall` | 读某模块的基线、已知问题与近期经验，作为巡检上下文 |
| `ops_record_lesson` | 追加一条经验到 `modules/<模块>/lessons/` 并更新卡片；只追加不覆盖 |
| `ops_report` | 写报告，`scope` 决定落到 `global/reports` 还是 `modules/<模块>/reports` |

**关于 `agent` 模块与 DSH 的关系**：它监控的是**你自己的 AI 服务**，不是 DSH 本身。数据来自你的服务写出的日志，本插件只做被动解析，不侵入你的业务代码。

## 六、`module.md` 的结构

每个模块一份，承载"当前状态"，不是事件流。

```markdown
# 模块：nginx

## 基线
| 指标 | 正常范围 | 来源 |
|---|---|---|
| 5xx 比例 | < 0.1% | 2026-12-04 首轮确认 |
| active connections | < 100 | 同上 |

## 已知问题
| 问题 | 首次发现 | 状态 | 参考 |
|---|---|---|---|
| stub_status 未开启 | 2026-12-04 | 未处理 | lessons/2026-12-04T0940_... |

## 监控配置
- 工具：ops_inspect_nginx, ops_read_log
- shell：关闭
- 定时：每天 02:00
```

**写入规则**：`ops_record_lesson` 只能**追加**已知问题表的行或新建 lessons 文件，**不能改写基线表与历史行**。基线变更需要人工确认。

## 七、清理

| 内容 | 保留策略 | 实现 |
|---|---|---|
| `reports/` | 90 天 | 待实现 |
| `incidents/` | 永久 | 事故档案不自动删 |
| `lessons/` | 永久 | 经验不自动删 |
| `traces/` | 30 天 | 待实现 |
| `audit/` | 90 天 | 待实现 |
| DSH session | 30 天 + 保留最近 50 个 | `deploy/session-cleanup.sh`（已实现） |

**报告与经验分两种保留策略**：报告是一次性的，可以删；事故与经验是可复用的，删了就丢知识。
