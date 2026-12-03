# Agent Note: 拒绝通用 shell 巡检工具

Status: rejected — 通用 shell 会把整个文件系统暴露给模型，等于取消所有沙箱价值

## Problem

巡检 agent 需要执行很多只读命令：`df`、`ps`、`systemctl status`、`nginx -T`、`redis-cli INFO`。

一个诱人的简化方案：与其写 8 个专用工具，不如给模型一个 `ops_run_command` 工具，让它自己组合命令：

```ts
ops_run_command({ command: 'df -h && ps aux --sort=-%cpu | head -20' })
```

这样只要维护一个工具，覆盖无限场景。问题是：**怎么保证模型只执行只读命令？**

## Proposal

提供一个受限的 shell 工具，带命令白名单：

```ts
const ALLOWED_PREFIXES = ['df ', 'du ', 'ps ', 'systemctl status ', 'nginx -T', 'redis-cli INFO']
ops_run_command({ command }) {
  if (!ALLOWED_PREFIXES.some(p => command.startsWith(p))) throw new Error('command not allowed')
  return runShell(command)
}
```

## Alternatives considered

**前缀白名单**：`systemctl status nginx; rm -rf /` 的前缀是合法的。需要真正的 shell 解析器判断命令链，而 shell 语法的复杂度（管道、子 shell、`$(...)`、变量展开）远超前缀匹配能覆盖的范围。

**关键词黑名单（禁止 `rm`、`>`、`|`）**：黑名单永远漏。`rm` 可以写成 `r''m`、`$'\x72m'`、`/bin/r""m`。黑名单是安全问题里最经典的错误答案。

**用 `ctx.shell` 但加 sandbox `read-only` 模式**：这个方向对，但 `read-only` 模式下 `redis-cli` 需要连本地 socket、`systemctl status` 需要 D-Bus 访问，沙箱会把这些都拦掉；而一旦放宽到能连 socket，`read-only` 就不成立了。

**给模型一个结构化命令 DSL（不是自由文本）**：比如 `ops_shell({cmd: 'df', args: ['-h']})`。这等价于给每个命令写一个 schema，最后还是回到 8 个专用工具，只是多了一层间接。

**直接给 8 个专用工具（选定）**：每个工具的参数是结构化的（`ops_read_log({path, offset, limit})`），不存在命令注入的可能性；校验在参数层，是精确的而不是猜测的；模型能看到的能力边界是清晰的（8 个工具 = 8 种能力）。

## Status

拒绝。v1 与后续版本都不提供通用 shell 工具。需要新的系统信息时，新增一个专用工具，而不是放宽 shell 白名单。

如果未来确实需要执行未预料到的命令，正确做法是写一篇新的 `proposed/` Agent Note 说明具体的命令清单与校验方式，而不是复活这个提案。
