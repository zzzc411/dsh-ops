# Agent Note: 定时巡检复用 DSH schedule 而非 systemd timer

Status: proposed

## Problem

最初的判断是"DSH 的 schedule 是对话内提醒，不是 cron；定时巡检要用 systemd timer + headless"。这个判断是错的。

读过 `packages/schedule/schedule/README.md` 与 `docs/subsystems/schedule.md` 后确认：schedule 提供七种权威时序（`after` / `at` / `every` / `daily` / `weekly` / `cron` / `rrule`），其中 `every_seconds` 最少 60 秒，cron 是标准五字段加显式时区。它还提供三种投递目标：`session`（复用已有会话）、`new_once`（预留并复用同一个 session）、`new`（**每次投递创建一个全新 session**）。

也就是说，定时巡检需要的全部语义 schedule 都有，而且它把 systemd cron 要自己写的工程细节都做了：任务持久化、重启恢复、错过的周期只补发最近一次、投递前先持久化目标 session 以便失败重试、复用会话时等 agent 空闲并合并连续到期。

## Proposal

v1.5 的定时自动巡检复用 DSH schedule。任务参数：

```json
{
  "title": "服务器巡检",
  "prompt": "巡检这台服务器，调用 ops_report 写一份报告",
  "timing": { "kind": "cron", "cron": { "expression": "0 2 * * *", "time_zone": "Asia/Shanghai" } },
  "target": { "kind": "new" }
}
```

- `target: new` 保证每次一个新 session，避免历史累积把上下文撑大；
- `new` 目标的最小间隔由 `newSessionIntervalSeconds` 控制（默认 60 秒，可配到一周），巡检频率低于此限；
- web profile 常驻，schedule 的 Host 就是它，不需要额外进程；
- 每次投递产生的 session 仍由现有的外部 cron（`deploy/session-cleanup.sh`）按 30 天 + 50 个清理；
- 触发条件不变：v1 手动巡检稳定运行两周后再启用。

不再使用 systemd timer + headless 作为巡检主方案。

## Alternatives considered

**systemd timer + headless**：进程级隔离更彻底——DSH 没运行时不会巡检，也不会在重启后自动补发。但代价是投递、幂等、重试、错过补偿全部自己写，而且每次都要冷启动一个 DSH 进程（load 整套 profile）。对"每天一次"这种低频任务，冷启动成本可以接受，但重新实现 schedule 已经提供的语义是浪费。

**`target: new_once`**：只创建一个 session 然后一直复用。巡检历史会不断 append 到同一个 session，上下文越滚越大，触发压缩、烧钱，且老问题干扰新判断。不选。

**`target: session` 指向固定 session**：同上，且还要维护那个 session 的生命周期。

## Consequences

**得到**：定时任务 durable、可重启恢复、错过的周期只补一次不会打爆服务器；每次巡检一个干净 session；无需额外常驻进程；可以在浏览器里用自然语言管理任务（schedule_create/list/view/edit）。

**代价**：DSH Host 必须在运行才能投递——web 进程挂了，定时任务不会触发。这与 systemd timer 的行为不同。对一个本来就常驻的运维 agent 来说这是可接受的前提，但必须在部署文档里写清楚。

**另一个代价**：`new` 和 `new_once` 目标需要 Session 创建 provider。web composition 注入了 `sessionController` 作为 fallback，所以 web profile 下可用；SDK 无 provider 的 composition 会拒绝。本项目用 web profile，满足条件。

**返工**：`docs/scope-and-boundaries.md` 原先写"DSH schedule 是对话内提醒、定时巡检用 systemd timer"，本 Note 与该文件已同步纠正。

## Verification

- 在 WSL 的 web profile 里启用 schedule 后，用 `schedule_create` 创建一个 `every` + `new` 目标的任务，确认任务记录写入并能 `schedule_view`；
- 把间隔设短（如 60 秒），观察是否每次投递产生新 session、报告目录是否新增文件；
- 停掉 web 进程再启动，确认任务仍在、只补发最近一次。
