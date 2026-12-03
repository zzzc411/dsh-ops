# Agent Note: sandbox 用 workspace-write，报告落在专用目录

Status: proposed

## Problem

DSH 的 sandbox 有三种模式：`read-only`、`workspace-write`、`danger-full-access`。

巡检 agent 需要写的东西只有报告。如果选 `read-only`，报告无法落盘，只能在对话里展示，用户需要手动复制；如果选 `danger-full-access`，agent 可以写任何地方，与"只读巡检"的定位矛盾。

## Proposal

选 `workspace-write`，但 workspace 限制在专用目录 `/var/dsh-ops/workspace` 下。

具体：

- sandbox 模式：`workspace-write`；
- workspace 根：`/var/dsh-ops/workspace`；
- 报告目录：`/var/dsh-ops/workspace/reports`；
- 审计目录：`/var/dsh-ops/workspace/audit`；
- 系统日志 `/var/log` 等通过 guard 的路径白名单只读访问（不依赖 sandbox，因为 `workspace-write` 之外的路径本来就不可写）。

这样做的好处：

- agent 有一个小的可写区存报告与审计，但写不到系统目录；
- 报告持久化，用户可以按日期翻阅；
- sandbox 的 workspace 边界 + guard 的路径白名单形成两道校验。

## Alternatives considered

**`read-only` + 报告只留在对话里**：最安全，但报告不持久。每次巡检都要回到浏览器里翻历史，而且 session 被清理后报告就丢了。拒绝了。

**`danger-full-access`**：违背只读定位，且等于取消沙箱。拒绝了。

**`workspace-write` 但 workspace 设为 `/`**：等于全盘可写，与 `danger-full-access` 无异。

**`workspace-write` + workspace 设为 `/var/log`**：让 agent 能写日志目录，这是危险的（可以篡改日志覆盖痕迹）。而且写日志不是巡检的目的。

## Acceptance criteria

- `dsh --profile ops-web` 启动后，sandbox 模式是 `workspace-write`；
- 报告能写入 `/var/dsh-ops/workspace/reports/{date}/`；
- 尝试写 `/etc/test` 被 sandbox 拒绝；
- 尝试读 `/etc/shadow` 被 guard 的路径白名单拒绝（双重校验，即使 sandbox 允许读）。

## Risks

**workspace 目录权限配错**：如果 `/var/dsh-ops/workspace` 被设成 world-writable，其它进程可以篡改报告。部署时必须设成 `dsh-ops:dsh-ops` + `750`。

**报告目录被写满**：巡检报告体积小（KB 级），但长期运行仍会增长。缓解：报告也可以纳入 session 清理的同类 cron，或按保留 90 天清理。
