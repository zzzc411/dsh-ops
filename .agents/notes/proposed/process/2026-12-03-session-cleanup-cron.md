# Agent Note: session 清理放外部 cron，不放进插件

Status: proposed

## Problem

DSH 的 session 是 append-only 的事件日志，持久化在 `~/.dsh/sessions/`。用持久 web 进程做交互式巡检时，每开一次对话就产生一个 session 文件。长期运行后：

- 磁盘占用持续增长（每个 session 含完整模型请求历史 + 工具结果）；
- session 列表变长，难以管理；
- 旧的巡检结果淹没在列表里。

需要一个清理机制。

## Proposal

清理放在**外部 cron**，不放进插件。

双重限制：

1. **时间维度**：删除 30 天前的 session；
2. **数量维度**：只保留最近 50 个 session（滑动窗口）。

脚本位置 `deploy/session-cleanup.sh`，cron 配置 `deploy/session-cleanup.cron`。

原因有三：

- **独立性**：DSH 进程挂了清理照跑，不依赖 agent 存活；
- **能力隔离**：插件里没有"删除 session"的工具，agent 即使被注入也无法删掉自己的审计记录；
- **职责清晰**：session 清理是运维操作，不是 agent 行为，不应该成为模型可见的能力。

## Alternatives considered

**在插件里注册一个 `ops_cleanup_sessions` 工具**：直接违反"只读 v1"的边界，且给了模型删除自己日志的能力。一旦被注入，攻击者可以"清理现场"。拒绝了。

**用 DSH 的 schedule 包做定时任务**：DSH 的 schedule 是"host-wide reminders"（对话内的定时提醒），不是 cron 调度器。它解决的是"30 分钟后提醒我"，不是"每天凌晨清理磁盘"。用错了原语。

**只按时间清理（30 天），不做数量限制**：如果一天做 50 次巡检，30 天就是 1500 个 session，时间窗口内依然会堆积。数量上限是防高频使用的。

**只按数量清理，不做时间限制**：低频使用时，一年前的 session 也会保留，与"保留最近 50 个"矛盾。双重限制缺一不可。

**让用户手动清理**：会忘记，最终在一次磁盘满之后再处理，代价更高。

## Acceptance criteria

- `deploy/session-cleanup.sh` 可独立执行，`--dry-run` 只输出不删；
- cron 配置每天执行一次；
- 删除前记录日志（删了哪些文件）；
- 插件里不存在任何删除 session 的工具。

## Risks

**误删正在使用的 session**：按修改时间排序，且只删最旧的；正在使用的 session 修改时间最新，不会被选中。但理论上存在"一个 session 被暂停很久、文件时间很旧、恢复后内容已被删"的可能。缓解：删除前检查文件中是否含未完成的 turn（可选，v1 不做）。

**cron 与 DSH 写文件竞争**：如果清理时 DSH 正在写一个 session，可能产生部分文件。缓解：清理只删 30 天前或排序在 50 名之后的文件，这些文件几乎不可能正在被写。
