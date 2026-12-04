# Agent Note: web-app bundle 默认禁用 bash，与探针的验证方法

Status: implemented

## Problem

验证 Phase D 的「只读 / 开放 shell」开关时，发现两件互相独立、都会误导判断的事。

### 一、主 agent 一直看不到 bash

`dsh --profile ops-web --dump-config` 显示顶层 `tool-bash` 是 `disabled: true`，来源是 `@deepseek-ai/dsh-web-app` 这个 bundle 的 patch：

```
# == @deepseek-ai/dsh-base, patched by @deepseek-ai/dsh-web-app
- id: tool-bash
  name: '@deepseek-ai/dsh-tool-bash'
  disabled: true
```

`tool-pwsh` 与 `tool-jobs` 同样被禁。

这解释了一件此前被误读的现象：前几轮巡检里模型从没用过 bash，我们把它归因为"模型很乖、只调 ops 工具"。实际是工具压根不在它的工具表里。

插件的 `ctx.shell` 仍然可用（8 个工具都能跑命令），因为 `preset-standard` 与 `ops-patrol` 这两个子插件树里各自声明了 `tool-bash`。**顶层的禁用没有让插件停摆，只是让主 agent 看不见这个工具**——两种后果差别很大，而我们只注意到了前者。

### 二、探针两次测错了对象

第一版用 `agent.ctx.tools.get('bash')` 判断可见性。restrict 之后仍报"可见"，于是误以为 restrict 无效。

第二版改成真去执行，但用的是插件内部的 `ctx.shell`，得到 `cannot get property "shell" without inject`（探针没在自己的 `inject` 里声明 `shell`）。这测的是"插件能否用 shell 服务"，与"模型能否调 bash 工具"无关。

**两次都被模型自己指出来了。** 第一次它说"probe_status 可能只看工具是否在会话工具表里，而不是看权限是否被拒"；第二次它说"报错更像沙箱注入未配置，而不是 deny 规则"。两次推断都对。

## Decision

### 配置侧

profile patch **末尾**显式重新启用：

```yaml
- id: tool-bash
  disabled: false
```

位置是硬约束：DSH 按 patch 顺序应用，后写的覆盖先写的，所以必须在 web-app bundle 之后。而**放在文件中间会破坏 YAML** —— 那段 `insert:` 列表还没结束，插入一个顶层 `- id:` 会让解析器报 `A block sequence may not be used as an implicit map key`。

### 验证侧

**要验证"模型能做什么"，就让模型去做，不要用插件内部 API 代理。**

最终判据是让模型自己调 bash：被 deny 的会话里它回答"不存在名为 bash 的工具"，新会话里它执行 `echo isolation-ok` 并返回 `isolation-ok`。这个观察才对应界面开关真正控制的东西。

## Alternatives considered

**只依赖 preset 里的 tool-bash**（现状）：插件能工作，但主 agent 没有 bash。如果产品定位是"ops 工具为主、shell 偶尔用"，这其实是个合理配置；但它必须是**有意识的选择**，不能是 bundle 默认值的副作用。operator 明确要保留 bash，所以显式启用。

**把 `tool-bash` 段插在 `insert:` 块内部**：YAML 结构错，profile 直接启动失败（实测）。

**用 `disabled: true` 加在 preset 里、顶层不管**：管不到顶层，主 agent 仍然可见。方向反了。

**验证时改用一个专门的内存探针判断可见性**：仍然是代理，仍然会错。直接的观察最省事也最可靠。

## Consequences

**得到**：主 agent 现在能看到并使用 bash；`tools.restrict` 的会话隔离被证明可行，Phase D 的开关设计可以按原计划推进。

**代价**：主 agent 有了执行命令的能力。这不算新增风险——`ctx.shell` 一直都在，只是此前模型看不见这个工具的入口。约束仍在 sandbox（`workspace-write`）与部署账号上，与 [controlled-shell 决策](2026-12-03-controlled-shell-v1.md) 一致。

**遗留**：`tool-pwsh` 与 `tool-jobs` 仍被 web-app 禁用，没有显式启用。Linux 上 pwsh 本来也用不到；tool-jobs 是否需要，等 Phase D 做界面时一起定。
