# Agent Note: 编排 persona 不要内嵌 JSON 模板

Status: proposed

## Problem

3 路并发的第二次实跑在第四轮失败，会话日志给出的终局原因是：

```
turn/end reason: error
  message: "DeepSeek Messages stream: tool input is invalid JSON"
  code: MALFORMED_RESPONSE
```

那一刻主 agent 正在 `subagent` 工具调用里，把"子代理必须返回的 JSON 格式"写进 delegation prompt。编排 persona 里有一个完整的 JSON 模板：

```json
{"group":"system","severity":"P0|P1|P2|P3|none","findings":[{"title":"...","evidence":"...","suggestion":"..."}],"warnings":["..."]}
```

主 agent 要把这段 JSON **嵌进字符串参数**再传给 `subagent`。这要求模型同时维护两层 JSON：外层是工具调用的参数对象，内层是被转义进字符串的模板。模型在这种嵌套转义上出错，产出的参数不是合法 JSON，`MALFORMED_RESPONSE` 让整个 turn 失败。

第一次实跑没出这个错，说明它不是必然发生，而是概率性的——这更糟：它会在正式巡检的某一轮里随机失败。

## Proposal

编排 persona 不再给出 JSON 模板。改成描述式约定：

- 要求子代理按固定**顺序**给出五项内容：组名、严重度、发现列表（每条含标题/证据/建议）、告警列表；
- 发现列表为空时明确写"无"；
- 明确说"不要输出 JSON，用分点文本"。

主 agent 自己解析分点文本，不再依赖子代理输出严格 JSON。解析成本很低：五项内容按固定小标题切分即可。

同时给 `ops_report` 的调用方式留出余地：主 agent 已经能把文本整理成 `findings` 数组，`ops_report` 的参数是结构化的，模型在这里只需要写一层 JSON。

## Alternatives considered

**保留 JSON 模板，但改成单行无空格**：减少转义量，但没消除"两层 JSON"这个根本冲突。模型仍然要在字符串里写 JSON 对象。

**让子代理用 `structured_output` 工具**：DSH 的 subagent 支持结构化输出（`STRUCTURED_OUTPUT_TOOL`），是更正确的机制。但它绑定在 preset 与 runtime 上，需要在 agent preset 里启用，超出了插件 persona 能控制的范围。可以作为 v2 的方向。

**不派子代理，退回单体顺序巡检**：能规避问题，但也放弃了多路并行的全部收益，包括第一轮实测到的"交叉验证抓出 nginx 状态矛盾"。代价不成比例。

**把模板移到 delegation prompt 之外，让主 agent 只说"按上次格式"**：依赖会话历史，而子代理是全新上下文，看不到"上次"。

## Risks

- 解析分点文本比解析 JSON 脆弱：子代理措辞稍有偏差就可能切分失败。缓解：要求固定小标题，且主 agent 解析失败时把原文当作一条 finding 上报，而不是丢弃。
- 子代理仍可能自作主张输出 JSON。缓解：persona 明确禁止，且主 agent 见到 JSON 也能解析——两种都能处理。

## Acceptance criteria

- 编排 persona 里不再出现内嵌的 JSON 模板；
- 连续 3 次 3 路并发实跑，不出现 `MALFORMED_RESPONSE`；
- 子代理返回格式偏差时，主 agent 仍能产出报告，并在其中标注"某子代理格式不符"。
