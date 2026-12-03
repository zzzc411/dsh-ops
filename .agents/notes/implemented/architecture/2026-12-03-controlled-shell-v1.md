# Agent Note: v1 从纯只读改为只读巡检加受控 shell

Status: implemented

## Problem

[v1 纯只读](../../proposed/feature/2026-12-03-read-only-v1.md) 的设计前提是"不注册任何能修改系统的工具"。落地时遇到一个实现约束，把这个前提戳破了。

`ops-sentinel` 的 `inject` 含 `shell`，因为 `ops_inspect_disk`、`ops_inspect_process`、`ops_inspect_service`、`ops_inspect_cert`、`ops_inspect_nginx`、`ops_inspect_redis` 都要跑只读命令。而 `ctx.shell` 不是 DSH 内建服务：它由 `dsh-bash-sandbox` 提供，后者又依赖 `dsh-subprocess-local`。`dsh-tool-bash` 与 `dsh-bash-sandbox` 分别是这个服务的消费者与提供者。

于是关掉 `tool-bash` 或 `subprocess` 中任何一个，插件的 `shell` 注入就拿不到值，Cordis 会让整个插件停在：

```
@zzzc411/ops-sentinel (...): pending (waiting for service: shell)
```

**这个 pending 不报错、不影响启动、不写日志。** 8 个工具一个都不注册，界面上看起来一切正常。

## Decision

保留 `tool-bash` 与 `subprocess`。v1 的安全边界从"纯只读"改为"只读巡检 + 受控 shell"：

- 模型可以自己执行任意 shell 命令；
- 写入范围由 sandbox 的 `workspace-write` 约束（系统目录写入被拒）；
- 权限范围由部署账号约束（`dsh-ops` 无 sudo、无 docker 组）；
- 仍然关闭 `tool-pwsh`、`tool-fs`、`tool-fs-search`、`tool-web`、`tool-subagent` 等与巡检无关的工具。

同时补一条实现约束：**bundle patch 里插入的新行必须带 `name`**。profile 的 `dsh.profile.bundles` 列插件包名时，DSH 会插入一行只有 `id` 没有 `name` 的配置行，兼容性 preflight 读 `undefined.startsWith(...)` 抛错并把整行 disable。插件行只能由插件自己的 bundle patch 用 `insert` + `name` 声明，不能靠在 bundles 里列包名。

## Alternatives considered

**插件不依赖 `ctx.shell`，自己用 `node:child_process` 跑命令**：能让"纯只读"成立，但代价是绕开 DSH 的 sandbox 与超时策略自己实现一遍，而且插件执行不再受 `sandbox` 配置约束——安全边界从"DSH 统一策略"退化成"每个插件各写一套"。与"不碰 DSH 核心、只用公共扩展点"的定位冲突。

**保留 `subprocess` 与 `bash-sandbox`，只关 `tool-bash`**：这是最初想要的形态，也已经论证过它能让插件工作（`ctx.shell` 有 provider）。但 `bash-sandbox` 自身依赖 `tool-bash` 的配置行存在，实际验证下来关掉 `tool-bash` 会让 `bash-sandbox` 一起 pending。这条路在当前 DSH 版本上走不通。

**接受插件永远 pending，只承诺"工具不出现也不报错"**：等于交付一个什么都不做的插件。不可接受。

## Consequences

**得到**：8 个工具真的注册了，巡检能跑；部署简单，不需要为 shell 服务单独造 provider；sandbox 与审计仍然生效，写操作进 `workspace-write` 之外会被拒。

**代价**：v1 不再是"即使被完全注入也做不了坏事"。模型被日志内容带跑后，可以执行 `rm -rf`、`systemctl restart` 这类命令，只要目标在 sandbox 允许的范围内。这削弱了[边界文档](../../../../docs/scope-and-boundaries.md#security)里"能力缺失优先于策略约束"这条原则——现在模型有能力，拦住它的是 sandbox 与账号权限这两层**策略**。

**必须配套**：部署账号的最小权限从"建议"变成"必需"。`deploy/setup.sh` 里检查 sudo / docker 组的那两项断言，现在承担的是安全边界职责，不再是防御性检查。生产部署前必须确认它们通过。

**验证**：`scripts/e2e-wsl.sh` 断言 `tool-bash` 未被 disable、`ops-sentinel` 行带 `name`、8 个工具在 dump 里可见。
