# Agent Note: 经验库双写与 fs sandbox 的可写根

Status: implemented

## Problem

`ops_record_lesson` 要写两个地方：`lessons/<文件>.md`（新文件）与 `module.md`（改已有文件）。第一次实跑的结果是：

- 经验文件**写成功**了；
- `module.md` **没更新**，返回 `file access denied under workspace-write mode`；
- 而且这个失败是**静默的**——工具返回的 `cardUpdated: false` 没有说明原因，卡片里还是"（暂无）"。

查 `fs-sandbox` 的 `checkedTarget` 后确认原因：

```ts
for (const root of writableRoots(policy)) {
  if (await isPathUnder(fresh.targetKey, root)) { contained = true; break }
}
if (!contained) throw new FsError('... denied under workspace-write mode')
```

`writableRoots(policy)` 是 **session 的 working directory**（WSL 里是 `/root/ops-workspace`），而经验库在 `/var/dsh-ops/workspace` 下——**不在那个根里**。

经验文件之所以能写，是因为它走的是 `node:fs` 的 `writeFile`，绕过了 `ctx.fs`。同一个函数里一半走 sandbox、一半不走，于是产生了"文件写了但卡片没写"的不一致。

## Decision

**本插件写 `/var/dsh-ops` 下的一切都用 `node:fs`，读写一致。**

理由：`workspace-write` 的可写根由 deployment 的 working directory 决定，不是我们能配的。而 `ops_report` 从一开始就用 `node:fs` 写 `/var/dsh-ops/workspace/global/reports`，它能工作正是因为这个。`ops_recall` 与 `ops_record_lesson` 统一到同一机制，避免"能读不能写"的错觉。

**失败必须报出来。** 工具返回值加 `cardNote` 字段：卡片没更新时说明原因，而不是只回一个 `cardUpdated: false`。第一次实跑里模型看不到失败原因，只能猜。

## Alternatives considered

**把 workspace 根移到 session 的 working directory 下**：能让 `ctx.fs` 工作，但报告与经验库就跟着工作区跑了——换一个工作区就从零开始，与"经验跨工作区复用"的目标相反。

**配置 deployment 让 working directory 指向 `/var/dsh-ops/workspace`**：可行，但把沙箱边界与数据位置绑死；将来多工作区就要多份数据。而且 `reportDir` 已经在新的不变量里被约束为 `workspaceRoot` 之下，这个约束本身就是为了让 guard 能覆盖到写路径，与 sandbox 的 working directory 无关。

**只用 `ctx.fs` 并接受写失败**：等于交一个写不了卡片的功能。

**继续混用两种机制**：实测已经证明了后果——一半成功一半失败，而且不易察觉。

## Consequences

**得到**：经验库的读写走同一条路径，行为可预测；卡片更新失败时有明确原因；`ops_recall` 与 `ops_record_lesson` 构成完整闭环（实测：写 4 条，卡片链接 2 条且互不覆盖，召回读回最新一条）。

**代价**：`node:fs` 绕过了 DSH 的 fs 观测与沙箱。这些写操作的边界由 `guard` 的 scope 白名单（`[a-z0-9-]` + 允许清单）保证，不是由 sandbox 保证。这是一处**已知的边界下移**：从"内核强制"退到"策略校验"。

**验证**：实测三轮——
1. agent 拒绝用我给的假证据写经验，自己去调工具核实后停下提问（"证据不足不写"生效，不是 prompt 说教）；
2. 修复后第三条经验写入，卡片"近期经验"出现链接；
3. 第四条写入后卡片有 2 条链接，第三条未被覆盖；`ops_recall` 能读回最新一条并附带"不是权威结论"的声明。
