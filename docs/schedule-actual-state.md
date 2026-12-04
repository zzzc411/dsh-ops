# 定时巡检的实测状态

> 日期：2026-12-04（第二次更新，推翻第一版的结论）
> 结论：**定时巡检端到端工作**。第一版文档声称"投递后不执行"，那是排查方法错了，不是系统的问题。

---

## 端到端验证结果

三次投递全部成功，报告全部落盘：

| 触发方式 | 投递时刻 | 巡检报告 |
|---|---|---|
| cron `6 21 * * *`（定时） | 21:06:00.062 | `21-06-39_system-巡检报告-…` |
| cron `10 21 * * *`（定时） | 21:10:00.037 | `21-10-43_system-巡检-…` |
| `run` 手动触发 | 21:30:16.156 | `21-30-44_wsl2-本机-system-巡检-…` |

最新一次的会话事件序列完整：

```
[SCHEDULE REMINDER] → turn/start → ops_recall（读经验库）
→ ops_inspect_disk / ops_inspect_process / ops_inspect_service
→ step 2 → ops_report → 报告落盘到 modules/system/reports/
```

`disable` 之后任务 `status: paused`，不再触发但保留历史。

## 第一版为什么得出错误结论

**排查方法错了，有三处：**

### 1. 找错了会话目录

投递会话建在 `--root--`（Host 项目目录），而我在 `--root-ops-workspace--` 里找。目录名是会话工作目录的编码，巡检会话没有指定 `cwd`，所以落在默认目录。**"没有新会话"是看错了地方。**

### 2. 读错了存储层级

`schedule.json` 的行结构是 `{ record, target, status, lastDelivery, deliveryHistory, ... }`。第一版脚本只读了 `record` 内部的字段，于是 `target`"缺失"、`lastDelivery`"从未"、`status`"undefined"——**三个判断全部因为读错层级而失真。** 实际 `target.kind` 是 `new`，投递历史有完整回执。

### 3. 把"空会话"当成了失败证据

`--root-ops-workspace--` 里确实有一个 318 字节、只有 5 个事件的会话——那是**我自己在浏览器里点的"新会话"**，从没发过消息。它与巡检无关。

## 过程中真正修掉的一个问题

`permission` 服务激活失败的警告：

```
permission: composed sandbox and approval defaults match no preset;
configure defaultPreset explicitly
```

原因：profile patch 里写了 `- id: sandbox` + `defaultMode: workspace-write`，而预设匹配看的是 `sandbox-policy.mode` 与 `approval.policy` 的组合——我改的字段不参与匹配，两组值对不上，服务直接不激活。

**这条警告此前一直被忽略，但值得修**：日程投递创建会话时要走 permission 组合，服务缺位的影响不可预测。修法是删掉那行 override，让 DSH 自己组合（默认即 workspace-write）。

## 对审批策略的判断

默认 `policy: ask` 下巡检照常完成，说明巡检用到的只读工具不触发审批。**无人值守不需要 `never`**——这比预想的更安全：保持 `ask` 意味着如果哪天巡检链路里出现了需要审批的调用，它会停下来等人，而不是默默放行。

`target.create.cwd` 可以指定巡检会话的工作目录；目前巡检不写 workspace 之外的路径，落在默认目录没有影响。

## 排查工具（保留）

| 脚本 | 用途 |
|---|---|
| `scripts/inspect-schedule.mjs` | 任务状态、target、投递历史（读行级字段） |
| `scripts/dump-schedule.mjs` | 每个任务行的完整键列表 |
| `scripts/read-session-events.mjs` | 解压并浏览任意会话的事件 |
| `scripts/check-latest-session.sh` | 快速看最新会话的痕迹 |
| `scripts/probe/set-approval-never.sh` | 审批策略实验开关（验证后已回滚） |
