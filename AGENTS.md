# AGENTS.md

dsh-ops 是一个挂载在 DeepSeek Harness 上的运维巡检 Agent 插件。**改动 `packages/` 前先读 [docs/architecture.md](docs/architecture.md)；改动文档前先读 [docs/AGENTS.md](docs/AGENTS.md)；任何涉及范围、能力、安全边界的决定先读 [docs/scope-and-boundaries.md](docs/scope-and-boundaries.md)。**

## 密钥与提交纪律（最优先，任何提交前必须满足）

**任何密钥、令牌、密码、私钥都不得进入仓库。** 这一条优先于本文件其它所有规则。

具体约束：

1. **密钥只存在于 `.env`**，它被 `.gitignore` 忽略，永不被跟踪。模板放 `.env.example`，里面只写占位符。
2. **不得在代码、测试、文档、注释、示例、日志里写真实密钥。** 需要演示时用 `sk-REPLACE_WITH_YOUR_KEY` 这类占位符。
3. **提交前必须跑** `node scripts/check-secrets.mjs` 且通过。它检查：
   - DeepSeek / OpenAI 风格的 `sk-` 密钥、GitHub token、AWS key、私钥块、带密码的连接串、Bearer 令牌；
   - `.env` 里出现过的真实值被复制到别处；
   - 硬编码的凭据目录（`~/.ssh`、`~/.aws` 等）——**规则说明文字本身不受此限**；
   - `.env` 是否被 git 跟踪。
4. **误报用显式豁免**：行内写 `// secret-scan:allow <原因>`。**必须写原因**，否则审计时无法区分"故意样本"和"疏忽"。
5. **一旦密钥进过 git 历史，视为已泄露**：立刻在服务商侧吊销并轮换，不要只从最新提交里删掉。历史不是删除就能抹去的。

**这条规则的执行是机械化的**，不是靠自觉：`pnpm run check:secrets` 在 `pnpm run check` 里，提交前必须通过。

## 工作区与产物规范

所有产出（报告、事故、经验、追踪）写在 `/var/dsh-ops/` 下，**不写进 DSH 的 session 目录**——那是 DSH 的领地，格式由它管。完整结构见 [docs/workspace-layout.md](docs/workspace-layout.md)。

四条硬规则：

1. **全局放全局，模块放模块。** 证据只来自一个模块就放 `modules/<模块>/`；跨两个及以上模块放 `global/`。**拿不准归模块**——误放模块多看一眼，误放全局污染所有上下文。
2. **文件名时间戳在前**：`YYYY-MM-DDTHHmm_{类型}-{主体}.md`，用 `T` 不用空格（空格在 shell 与 URL 里都要转义）。`module.md` 是固定名，承载当前状态而非事件。
3. **`config/`、`traces/`、`audit/` 在 workspace 外**，agent 不可写。监控配置、观测数据、审计记录都不能被被测对象改动。
4. **经验只追加不改写。** `ops_record_lesson` 不能改 `module.md` 的基线表与历史行；基线变更需要人工确认。

当前启用四个模块：`nginx`、`redis`、`agent`（你自己的 AI 服务，不是 DSH 本身）、`system`。

## 这个项目是什么，不是什么

它是一个 **DSH 插件**，不是 DSH 的分叉，也不是从零自研的 Agent 框架。

- **是**：一个通过 DSH 公共插件 API 注册工具、挂策略、配 profile 的独立包 `@zzzc411/ops-sentinel`。
- **不是**：对 `deepseek-harness` 核心源码的修改。任何"改 DSH 核心来满足需求"的方案默认拒绝，除非先写一篇 Agent Note 说明为什么公共 API 做不到。

## 项目边界（每一条都是长期有效的约束）

以下约束的完整论证在 [docs/scope-and-boundaries.md](docs/scope-and-boundaries.md)，这里只列规则：

1. **v1 的 ops 工具全部只读；`bash` 保持启用。** 报告产出是 ops 工具唯一的写操作，且只能写 `reportDir`。`bash` 启用是因为插件的 `ctx.shell` 由它所属的插件链提供，关掉会让插件静默停在 pending——代价是模型仍可执行命令，约束落在 sandbox 与部署账号上。**`@deepseek-ai/dsh-web-app` 默认把它禁用，profile patch 末尾必须显式写 `- id: tool-bash` + `disabled: false`；放在文件中间会破坏 `insert:` 块的 YAML 结构。** 理由见 [.agents/notes/implemented/architecture/2026-12-03-controlled-shell-v1.md](.agents/notes/implemented/architecture/2026-12-03-controlled-shell-v1.md)。
2. **v1 支持 nginx 与 Redis 两个中间件适配器。** 数据库（MySQL/PG）与 MQ（Kafka/RabbitMQ）明确不做，理由与 v2 路线见 [docs/scope-and-boundaries.md#deferred](docs/scope-and-boundaries.md#deferred-middleware)。
3. **可观测性是自建的，不是接 Prometheus。** 链路数据来自两处：本插件自己的 `tools/result` 审计事件，以及**用户 AI 服务写出的日志**（按 traceId 聚合）。不接 Prometheus、不做 Grafana 式大屏、不做实时流式看板。JSONL 落盘 + 按需查询。
4. **日志是不可信输入。** 防御放在动作层，不放在 prompt 层。日志原文不作为信任依据。
5. **不改 DSH 核心。** 只用文档化的扩展点：`ctx.tools.register`、`ctx.tools.guard`、`tools/*` 事件、`ctx.systemPrompt.section`、`ctx.shell`、`ctx.fs`。
6. **capability 是显式注册的。** 新增一个工具等于新增一个长期维护的安全面，必须有 Agent Note + 注入测试覆盖。

## 仓库布局

```
packages/ops/ops-sentinel/   # 唯一的发布包 @zzzc411/ops-sentinel
  src/tools/                 # 模型可见的工具定义（每个工具一个文件）
  src/adapters/              # 中间件适配器（nginx、redis），被工具调用
  src/extract/               # 日志关键提取（确定性代码，不调 LLM）
  src/policy/                # guard 与审计观察器
  src/persona/               # system prompt 人设文本
  tests/                     # 行为测试，含注入测试集
  locale/                    # 中英文案
docs/                        # 人读文档：架构、边界、术语、计划
  AGENTS.md                  # 文档规范（分层、预算、写作规则）
  architecture.md            # 有序架构图与不变量
  scope-and-boundaries.md    # 能力清单 / 非目标 / 延后项
  glossary.md                # 术语表
  plan.md                    # 执行计划（逐日可验证产出）
.agents/notes/               # Agent Note：决策的 why 与代价
  proposed/                  # 未实现的设计
  implemented/               # 已落地的决策（保持与代码一致）
  rejected/                  # 被拒绝的方案及其理由
deploy/                      # 部署资产（systemd、caddy、cron、sudoers）
scripts/                     # 校验脚本（文档链接、边界声明等）
```

## 长任务纪律（防止跑偏的核心机制）

一个多天、多会话的任务最容易死在"做着做着忘了原定边界"。本仓库用四道机制防这个：

1. **每个决定先写 Agent Note，再写代码。** 决策的"为什么"和"放弃了什么"必须落在 `.agents/notes/`，格式见 [.agents/notes/README.md](.agents/notes/README.md)。代码和文档只承载"是什么"。
2. **开始任何任务前，先读三份文件**：[docs/scope-and-boundaries.md](docs/scope-and-boundaries.md)（现在该做什么、不该做什么）、[docs/plan.md](docs/plan.md)（当前进度），以及该任务涉及模块的 Agent Note。
3. **越界的想法先提案，不先实现。** 如果实现过程中发现需要超出边界，停下来写一篇 `proposed/` Agent Note，说明必要性；不要直接写代码。
4. **每个工作单元结束更新 `docs/plan.md` 的进度，不改历史。** plan 是当前状态的投影，不是流水账。

## 每次改动的最低要求

- **类型**：`pnpm run typecheck` 通过。严格模式，禁止 `any`（无法收窄时必须在相邻注释说明原因）。
- **测试**：新增或修改工具体必须有对应行为测试；任何新增能力必须补进注入测试集。
- **文档**：行为变更与 README/JSDoc 契约在同一次提交里更新。
- **决策**：外部可感知的边界变化必须有一篇 Agent Note，并在 [docs/scope-and-boundaries.md](docs/scope-and-boundaries.md) 里同步。
- **提交**：一个提交只做一件事；提交信息写"做了什么 + 为什么"，不写"改了什么文件"。

## 与 DSH 的关系

本仓库依赖 DSH 的公共插件 API。DSH 版本升级时：

- 只依赖 [docs/architecture.md#dsh-public-surface](docs/architecture.md#dsh-public-surface) 列出的 API；
- 若 DSH 的 API 发生破坏性变化，先写 Agent Note 记录迁移决定，再改代码；
- 不在本仓库里 vendored DSH 源码，也不复制 DSH 的内部实现。

## 常用命令

```sh
pnpm install           # 安装依赖
pnpm run typecheck     # 类型检查
pnpm run test          # 单元测试 + 注入测试
pnpm run lint          # 代码规范
pnpm run check:docs    # 文档链接与边界声明校验
pnpm run check:secrets # 密钥扫描（提交前必跑，失败即禁止提交）
pnpm run check         # 以上全部
```

提交前的最小流程：

```sh
pnpm run check && git commit    # check 里含密钥扫描
```

本地开发调试（需在已安装 dsh 的环境里）：

```sh
dsh --profile ops-web          # 启动带插件的 web 界面
dsh --profile headless "巡检"   # 一次性巡检（v1.5 之后）
```
