---
name: code-review
description: Use when reviewing a change in dsh-ops before committing or before asking someone else to — covers what the mechanical pre-commit check cannot decide (design fit, boundary violations, contract changes, evidence quality), and how to report findings so they can be acted on
---

# 审查一次改动

机械检查在 `scripts/review-staged.mjs` 里，它会跑在每次提交前。**本文件管的是它判断不了的事。**

先跑一次机械检查，把它已经拦下的问题排除在外，再带着剩下的一小部分进语义审查：

```sh
node scripts/review-staged.mjs --all
```

## 一、先确定审查范围

| 场景 | 命令 | 说明 |
|---|---|---|
| 提交前 | `git diff --cached` | 只看暂存区，这是要提交的东西 |
| 看未提交 | `git diff` | 含未暂存改动 |
| 看一次提交 | `git show <sha>` | 单次改动的完整上下文 |
| 与主分支比 | `git diff origin/main...HEAD` | 分支上的全部改动 |

**范围必须明确。** "审查全项目"没有意义——一次审查只能对一个具体改动给出可行动的结论。

## 二、按改动类型读对应的契约

判 diff 之前先读它该满足什么，**不要凭记忆判**。记忆里的规则会漂。

| 改动涉及 | 先读 |
|---|---|
| `packages/**/src/tools/` | [docs/architecture.md](../../docs/architecture.md) 的"工具清单"与"不变量" |
| `packages/**/src/policy/` | [docs/scope-and-boundaries.md](../../docs/scope-and-boundaries.md) 的"安全模型"；[sandbox 决策](../../.agents/notes/proposed/architecture/2026-12-03-workspace-write-sandbox.md)；[经验写入与 fs 沙箱](../../.agents/notes/implemented/architecture/2026-12-04-lesson-write-and-fs-sandbox.md) |
| 新的工具、新的写入能力 | [AGENTS.md](../../AGENTS.md) 的"项目边界"六条；对应 Agent Note |
| `scripts/profile-template/` | [deploy/SERVER-DEPLOY.md](../../deploy/SERVER-DEPLOY.md)；[插件清单决策](../../.agents/notes/implemented/architecture/2026-12-03-plugin-manifest-requirements.md) |
| 目录、文件名、产物落点 | [docs/workspace-layout.md](../../docs/workspace-layout.md) |
| 任何行为变化 | 先找有没有 Agent Note 已经说过为什么；与 Note 冲突是设计讨论，不是自动否决 |

## 三、六个必须查的问题

机械规则查不出这些。按顺序逐个问：

### 1. 它有没有扩大攻击面

新增工具、新增写入路径、放宽 guard、加一个能执行命令的入口——每一处都要问"模型被日志内容带跑之后，能用它做什么"。

判据来自 [docs/scope-and-boundaries.md](../../docs/scope-and-boundaries.md)：**能力缺失优先于策略约束**。如果一个新能力只能靠 guard 或 prompt 拦住，要在审查意见里指出这是边界下移。

### 2. 失败会不会被静默吞掉

这是本项目踩过最多次的坑：

- `ops_inspect_disk` 返回 `NaN` 时整个工具结果被 DSH 拒收，模型看到的是"invalid output"而不是原因；
- `ops_record_lesson` 写 `module.md` 被沙箱拒绝，`cardUpdated: false` 不说原因；
- 插件停在 `pending (waiting for service: shell)` 时不报错，8 个工具一个都不注册。

**查法**：找每个 `catch`、每个 `try`、每个"读不到就当空"的分支，问它失败时调用方能不能知道。

### 3. 契约有没有被悄悄改掉

工具的输出 schema、Config 字段、`module.md` 的段落结构、追踪记录的字段——这些是外部可见的契约。

**查法**：改 schema 时，读 [contract 测试](../../packages/ops/ops-sentinel/tests/contract.test.ts) 与 [apply 集成测试](../../packages/ops/ops-sentinel/tests/apply-integration.test.ts) 有没有同步改；改 Config 时，`resolveConfig` 的跨字段校验有没有覆盖新约束。

### 4. 证据质量够不够

本项目里所有"结论"都必须带证据：报告里的每条发现、经验库的每条 lesson、巡检的每次判断。

**查法**：`evidence` 字段是不是只说结论（"磁盘快满了"）而不说观测（"`ops_inspect_disk` 返回 `/` 94%"）。没有观测的经验不该进库。

### 5. 测试测的是行为还是实现

`tests/` 下的断言应该描述"改动之后系统如何表现"，不是"代码里有这个函数"。

**查法**：看有没有断言只检查 `typeof x === 'function'` 这种。数量断言（`toHaveLength(8)`）在新增工具时必然要改——这是可接受的，但要确认改动的原因确实是"新增了工具"而不是"改了实现让测试变绿"。

### 6. 一次提交做了一件事吗

**查法**：`git diff --cached --stat`。如果改动横跨三个不相关的模块，要求拆开。提交信息应该写"做了什么 + 为什么"，不是"改了哪些文件"。

## 四、怎么报

每条发现写清四件事：**缺陷是什么 / 在哪一行 / 影响是什么 / 证据**。

```markdown
✗ packages/ops/ops-sentinel/src/tools/lesson.ts:195  [静默失败]
写 module.md 的 catch 只把 cardUpdated 置 false，没有把原因带回给模型。
影响：经验写进文件了但卡片没更新，模型和人都看不见这个不一致。
证据：实测返回 `{"cardUpdated": false}`，模型只能猜原因。
修法：返回值加 cardNote 字段。
```

**分级**：

- **阻止提交**：正确性、安全性、静默失败、契约破坏；
- **建议**：可读性、命名、注释措辞；
- **不问**：机械检查已经覆盖的（`any`、`as unknown`、空 catch、CRLF、末尾换行）。

**已经有绿灯门禁管住的问题不要报。** 重复报会被忽略，也会稀释真正的发现。

## 五、审查也要被审查

如果收到别人的审查意见：

- **先核实，再表态。** 每个 claim 都要能看到证据；
- **不为了和谐而同意**，也不为了显得严格而坚持。技术理由说了算；
- 反驳要给出替代证据，不是"我觉得"。

## 六、这个技能不做什么

- 不修代码。审查的产出是判断与证据，修复是另一个动作；
- 不跑全量测试（那是 `pnpm run check` 的事）；
- 不因为风格问题阻止提交。
