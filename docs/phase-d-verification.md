# Phase D 技术风险验证

> 日期：2026-12-04
> 目的：在动 Phase D（前端配置界面，3 天）之前，验证三个可能推翻设计的技术点。
> 结论先行：**风险 1 需实测，风险 2 需实测，风险 3 已从源码确认可行。**

---

## 背景：为什么先验这个

[plan-workspace-and-observability.md](plan-workspace-and-observability.md) 的 Phase D 里，界面有一个「只读 / 开放 shell」的开关。设计时我判断它遇到一个硬约束：

> `tool-bash` 是全局配置行，不是 per-session 能开关的。所以界面只能控制"模型是否被允许调用 bash"（靠 `tools.restrict`），不能真的卸载它。

**如果 `ctx.tools.restrict` 无法按会话生效，整个界面的工具开关设计就要重做。**

---

## 风险 1：`tools.restrict` 能否 per-session 控制 bash

### 已知事实（源码确认）

`packages/core/tools/src/index.ts` 的 `restrict()`：

```ts
/**
 * Restrict global tools for the calling agent scope. ...
 * @param filter - global-tool mask: `allow` (keep only) and/or `deny` (remove).
 * @returns the exact disposer that lifts this restriction.
 */
restrict(filter: ToolRestriction): () => void {
  const scope = scopeOf(this.ctx)
  if (scope === undefined) {
    throw new Error('tools.restrict() requires a scoped context (agent.ctx): a context-global restriction would mask every agent — deny the tool for the intended agent instead')
  }
  ...
}
```

三点关键：

1. **必须传 scoped context**（`agent.ctx`），插件顶层的 `ctx` 不行；
2. 限制是 **intersect** 的——多次 restrict 取交集，不能被后续放宽；
3. 返回 disposer，撤销即恢复。

### 待验证

| 问题 | 怎么验 |
|---|---|
| 插件能不能拿到某个会话的 `agent.ctx`？ | 查 `ctx.agents` 有没有暴露 `agent.ctx` |
| 用一个 agent 的 ctx 调 restrict，会不会影响其它 agent？ | 建两个会话，一个 allow bash 一个 deny，比对工具列表 |
| 限制是会话级的还是 agent 级的？ | 同一会话重开 turn 后限制是否还在 |

### 若失败的退路

| 退路 | 代价 |
|---|---|
| 全局开关 + 重建 profile | 切换要重启，但确定性最高 |
| 用 agent preset 区分（一个 preset 有 bash，一个没有） | 需要在会话创建时选定，不能中途切 |
| 放弃「开放 shell」开关，只保留只读 | 失去需求的一半 |

---

## 风险 2：client 插件能否注册到左侧面板

### 已知事实（源码确认）

侧边栏注册点在 `src/client/index.ts`（不是 `src/index.ts`）：

- `ui-plugin-manager` 与 `ui-schedule` 都有 `src/client/index.ts`；
- 注册通过 `sidebar.panellist` 这个 slot；
- client 插件需要独立的 `./client` 导出、React 依赖、以及 DSH 的 client bundle 构建流程。

宿主侧边栏现在已经有：`CodeBuddy CLI`、`上下文洞察`、`自动化任务`、`插件`——说明**这条路是通的**，别人的插件已经注册成功。

### 待验证

| 问题 | 怎么验 |
|---|---|
| 一个最小 client 插件能否注册一行到侧边栏 | 写最小实现，装进 WSL profile 看界面 |
| 是否需要 React 编译链、如何打包 | 读 `packages/client/ui-plugin-manager` 的 tsdown 配置与 `package.json` |
| 点击后打开的页面挂在哪 | 查 `main` keyed slot 的注册方式 |

### 若失败的退路

退到独立页面路由（如果 DSH 支持注册 HTML 路由），或者干脆把配置放到 YAML 文件 + 一个 CLI 校验脚本。

---

## 风险 3：`session/event` 是否含足够 token 字段

### 结论：**已确认足够，不必再验**

`docs/subsystems/core.md` 列出 13 种核心事件，其中 `assistant/message` **内嵌完整的 compact timed stream**，`step/end` 带步骤边界。工具耗时与成功率来自 `tool/call` ↔ `tool/result` 配对，这两者在实测中都已成功解析（`ops_agent_traces` 已验证）。

token 用量方面：`llm` 层的 usage 会进 `assistant/message`。**但我们的可观测性主路径不是 DSH 的事件流，而是用户 AI 服务的日志**——token 直接从日志的 `[agentAsk][完成] tokens=1200` 取，已经实测通过。

所以这一项**没有风险**，从计划的风险表里划掉。

---

---

## 验证结果

### 风险 1：`tools.restrict` 按会话控制 bash —— **通过**

实测方法：装一个临时探针插件（`scripts/probe/`），它有 `probe_deny_bash` 对当前会话调用 `agent.ctx.tools.restrict({ deny: ['bash'] })`。

| 观测 | 结果 |
|---|---|
| 被 deny 的会话里，模型能否调 bash | **不能**。模型明确回答"不存在名为 bash 的工具" |
| 新开的会话 | **能**。执行 `echo isolation-ok` 返回 `isolation-ok` |
| sessionId 是否独立 | 是，每个会话各不相同 |
| UI 是否感知 | 是，界面出现「已移除工具：bash」 |

**结论**：界面上的「只读 / 开放 shell」开关**可以实现**，且天然按会话隔离。

### 过程中发现的两个真问题

**① `@deepseek-ai/dsh-web-app` 默认禁用 tool-bash / tool-pwsh / tool-jobs**

`--dump-config` 第 171 行显示顶层 `tool-bash` 是 `disabled: true`。这意味着**主 agent 根本看不到 bash**——之前几轮巡检里它从没用过 bash，我们把这个当成"模型很乖"，其实是工具压根不在。

修法：在 profile patch **末尾**（web-app bundle 之后）加一行：

```yaml
- id: tool-bash
  disabled: false
```

位置很关键：DSH 按 patch 顺序应用，后写的覆盖先写的。**放在文件中间会因为处在 `insert:` 列表里而破坏 YAML 结构**，实测报 `A block sequence may not be used as an implicit map key`。

**② 探针第一版测错了对象**

第一版用 `agent.ctx.tools.get('bash')` 判断可见性，restrict 之后仍报"可见"。原因是 `tools.get` 查注册表，而 restrict 拦的是调用链——两回事。

第二版改成真去执行，但用插件内部的 `ctx.shell`，得到 `cannot get property "shell" without inject`——测的是"插件能否用 shell 服务"，不是"模型能否调 bash 工具"。

**最终判据**：让**模型自己**调 bash，看它是否报"工具不存在"。这个观察才对应界面开关真正要控制的东西。

这两次测错的教训写在这里，因为 Phase D 实现时同样的坑会再出现：**要验证"模型能做什么"，就让模型去做，不要用插件内部 API 代理。**

### 风险 2：client 插件注册到左侧面板 —— **待验**

未做的原因：需要 React 编译链与 DSH 的 client bundle 打包流程，比预计的工作量大。

**但有一个强证据说明这条路是通的**：当前 profile 的侧边栏已经有 `CodeBuddy CLI`、`上下文洞察`、`自动化任务`、`插件` 四个第三方或可配置入口。别人的插件注册成功了，说明 API 可用。

风险等级评估：**中低**。真正的成本在构建流程，不在可行性。

### 风险 3：`session/event` 的 token 字段 —— **不影响**

已从风险表移除。可观测性主路径不依赖 DSH 事件流，而是解析用户 AI 服务的日志（`ops_agent_traces` 已实测通过）。

---

## 对 Phase D 计划的影响

| 项 | 原计划 | 现在 |
|---|---|---|
| 「只读 / 开放 shell」开关 | 风险高，可能返工 | **可实现**，用 `agent.ctx.tools.restrict` |
| 开关粒度 | 不确定 | **按会话**，天然隔离 |
| bash 是否可用 | 假设可用 | **需显式启用**（web-app 默认禁用），已修 |
| client 插件 | 3 天 | 维持，但风险降到中低 |

**Phase D 可以按原计划动工**，第一件事是补验风险 2。
