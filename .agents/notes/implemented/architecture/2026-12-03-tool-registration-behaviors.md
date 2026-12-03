# Agent Note: 工具注册面的三处非显然行为

Status: implemented

## Problem

`defineTool` 的接口看起来是"填几个字段就行"，但有三处行为在类型上读不出来，只能靠实现或实测发现。写测试时踩到它们，会把正确实现判成错误，或者反过来让一个真缺陷蒙混过关。

## Decision

以下三条是 DSH `packages/core/tools/src/schema.ts` 与运行时的实际行为，实现与测试都必须按它们写。

### 1. `isConcurrencySafe` 先校验参数，再问用户函数

`defineTool` 把用户提供的 `isConcurrencySafe` 包了一层：先用本次参数跑一遍 schema 校验，参数不合法就直接返回 `false`，根本不调用用户函数。

后果：用 `undefined` 或空对象去探测一个需要参数的工具，得到的永远是 `false`，看起来像"这个工具不支持并行"。测试里必须传一份**合法的最小参数**才能读到真实判定。

这是 fail-closed 设计：参数都不对，无法判断安全性，就按不安全处理。

### 2. 配置 patch 的 id 是配置行的短 id，不是包名

`dsh --dump-config` 里的行 id 是 `tool-bash`、`tool-fs`、`sandbox`、`tools` 这样的短名；包名 `@deepseek-ai/dsh-tool-bash` 写在 `name:` 字段里。patch 按 `id` 匹配，写包名会得到 `patch: entry "..." not found` 的警告，并且**不会生效**。

同一个 `pointId` 在 patch 文件里重复出现时，后出现的覆盖前一个。新增一个目标里不存在的行必须包在 `insert:` 下，否则那条 patch 只是一条警告。

### 3. `--dump-config` 的分节注释决定了读法

输出按 `# == <bundle>, patched by <layer>` 分节。一个行的 `disabled` 可能出现在 `name:`、`config:` 之后的第四五行，所以用 `grep -A3` 读会漏掉它，误判成"没生效"。按 `- id:` 到下一个 `- id:` 之间整段读取才准确。

## Alternatives considered

**在测试里把 `isConcurrencySafe(undefined)` 的结果当成真实判定**：会让 5 个只读工具全部显示为 `false`，于是测试要么失败（正确实现被判错），要么被改成断言 `false`（把缺陷固化）。都不是想要的结果。

**用包名写 patch id**：更"自解释"，但 DSH 的匹配键是行 id。改不了匹配语义，只能改写法并在文档里说清。

**靠 `grep -A<N>` 读 dump**：N 取小了漏字段，取大了串到下一行。用 awk 按行区间切才稳定。

## Consequences

**得到**：测试探到的是真实判定而不是参数校验的副产物；patch 一次写对，不会出现"改了配置但没生效"的静默失败；dump 校验脚本不会误报。

**代价**：测试要维护每个工具的合法最小参数表（`VALID_ARGS`）；这是新增工具时必须同步更新的一处。patch 文件里 id 与包名的区别需要文档解释，不能靠字段名自明。

**验证**：`tests/apply-integration.test.ts` 用合法参数逐个探测 8 个工具的 `isConcurrencySafe`；`scripts/e2e-wsl.sh` 用 awk 按行区间读 dump 并断言 8 个通用工具确实是 `disabled: true`。
