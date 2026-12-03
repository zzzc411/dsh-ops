# Agent Notes

本目录记录**决策**：为什么这样选、放弃了什么、代价是什么。代码与文档只承载"是什么"，这里承载"为什么"。

## 路径格式

`{lifecycle}/{class}/yyyy-mm-dd-topic-title.md`

- **lifecycle**（顶层目录）= 状态：
  - `proposed/` —— 提议中，还未实现，或只实现了一部分。
  - `implemented/` —— 已落地。文件必须与代码保持一致（路径、名字、默认值变了就同步改）。
  - `rejected/` —— 考虑过但拒绝了。只在"它的理由能防止未来重犯"时保留。
- **class**（二级目录）= 决策类别：
  - `feature` —— 新的面向用户/模型的能力。
  - `architecture` —— 源码的结构性决策：包如何组织、运行时词汇是什么。
  - `process` —— 代码周围的工具、策略、工作流。

文件名里的日期是**首次提议**的日期。

## 什么时候写

只在既有代码、测试、文档都解释不了的**持久性决策理由**上写 Agent Note。以下情况豁免：

- 机械性改动（重命名、格式调整）；
- 局部 UI 调整；
- 已有的 Agent Note 已经覆盖这个决策（去更新那篇，不要新建）。

**一个 Agent Note 永远不被改写成另一个决策**：用新的一篇取代旧的，两篇互相链接。

## 文件格式

每个 Agent Note 的前三行必须恰好是：

```markdown
# Agent Note: <标题>

Status: <状态>
```

`Status:` 三个取值之一：

- `Status: proposed`
- `Status: implemented`
- `Status: rejected — <一句话原因>`

状态行不带日期、不带括号。

### 正文骨架

**proposed/ 使用：**

```markdown
## Problem
## Proposal
（自由的技术章节）
## Alternatives considered
## Acceptance criteria
## Risks
```

**implemented/ 使用：**

```markdown
## Problem
## Decision
（自由的技术章节）
## Alternatives considered
## Consequences
```

实现后不得出现 `## Proposal`、`## Plan`、`## Acceptance criteria` 这类提议期标题。

### `## Alternatives considered` 是强制的

每个 Agent Note 都必须有这一节：列出每个真实考虑过的替代方案，以及为什么没选。**没有记录"打败了什么"的决策，会引来反复重提。**

### `## Problem` 是强制的开头

用不依赖解决方案的方式写动机。读者只看这一节能明白为什么要做这件事。

## 示例

```markdown
# Agent Note: 只读 v1

Status: proposed

## Problem

运维 agent 如果拥有写能力，误操作会直接造成生产事故……

## Proposal

v1 只注册只读工具……

## Alternatives considered

**直接做全功能（读+写）**：开发量大，且没有真实数据证明 agent 的误报率可接受，风险不可控。

## Acceptance criteria

- 工具清单里没有任何写操作；
- 注入测试 20 条全部通过；
- 报告能落盘。

## Risks

修复动作全靠人工，agent 的价值被限制在"发现问题"。
```

## 与 docs 的分工

- Agent Note 讲 **why 与代价**；
- [docs/architecture.md](../../docs/architecture.md) 讲 **现在长什么样**；
- [docs/scope-and-boundaries.md](../../docs/scope-and-boundaries.md) 讲 **做什么不做什么**。

同一个事实只在一个地方展开，其余地方链接。
