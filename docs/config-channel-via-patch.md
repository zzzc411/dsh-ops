# 数据通道：实测通过

> 日期：2026-12-05（第二次更新，推翻上一版关于 `absent` 的结论）
> 结论：**`ctx.configEditor.edit()` 可用，是界面配置落盘的正确通道。**

---

## 一、上一版的错误

上一版看到 `include:config-editor` 的 `status: absent`，判断"服务不可用"。**这是错的。**

`Config.status` 的语义（`packages/extensions/tool-cordis/src/config.ts`）：

> `schema`: the running plugin declares a native Schemastery Config.
> **`absent`: it runs without one**（在运行，只是没有 Config schema）

`absent` 描述的是"这个插件有没有配置 schema"，与"它提供的服务是否存在"无关。**把这两件事混为一谈，导致我下了错误的结论。**

## 二、实测证据

装了探针插件，用 `ctx.get('configEditor')` 访问服务并调用 `edit()`。工具返回：

```
configEditor 可达。documentPath = /root/.dsh/profiles/ops-web/cordis.patch.yml
entries() 共 220 行
→ 有 ops-sentinel：@zzzc411/ops-sentinel
```

三项关键确认：

| 问题 | 答案 |
|---|---|
| `configEditor` 在 ops-web 可用吗 | **可用** |
| `entries()` 能看到 patch `insert` 进来的行吗 | **能看到**（220 行里含 `@zzzc411/ops-sentinel`） |
| `documentPath` 指向哪里 | `cordis.patch.yml` |

## 三、写入不会破坏别的配置

调用 `edit()` 写一个 `probeMarker` 后，与写入前的快照对比：

```
193a194,216        ← 纯新增 23 行，无任何修改或删除
> - id: "@zzzc411/ops-sentinel"
>   name: "@zzzc411/ops-sentinel"
>   config:
>     logRoots: [...]
>     ...
>     probeMarker: hello-channel
```

**原有 15 个顶层配置行一个字都没动。** `insert:` 块也保留完好。

之后 `--dump-config` 显示 `probeMarker: hello-channel` 已进入运行时配置，patch 警告 0 条。

## 四、为什么它安全

读 `packages/boot/config-editor/src/index.ts` 的实现，`edit()` 做了四件事：

1. **文件锁**：`withFileLock(package.json, …)`，与其它 profile 操作互斥；
2. **按 id 定位后只改目标行**：`document.setIn([index, 'config'], …)`；
3. **用 YAML document API 而非字符串替换**：保留注释与 `!!js` 表达式；
4. **失败回滚**：reconcile 失败把 `before` 写回并重载旧 patches。

## 五、完整接入路径

```
前端表单改值
  → host 工具 ops_save_config（inject 或 ctx.get('configEditor')）
  → configEditor.edit(ops-sentinel 那行, current => ({ ...current, modules: 新配置 }))
  → 写 cordis.patch.yml（只动自己那行，注释保留，失败回滚）
  → loader 按 id 热重载
  → 新配置生效
```

`ops-sentinel` 的 Config 已用 schemastery 定义，加一个 `modules` 字段即可承载界面上的开关/工具白名单/cron/提示词，**不需要额外的存储层**。

## 六、已实现：`ops_save_config`

工具已落地，签名：

```
ops_save_config({ modules: [{ id, enabled, tools, allowShell, schedule: { enabled, cron }, prompt }] })
```

它做四件事：

1. **校验**：模块名必须在 `KNOWN_SCOPES` 内、不许重复、cron 必须是合法五段式；
2. **只改自己的行**：在 `entries()` 里按 `options.name === '@zzzc411/ops-sentinel'` 找到自己；
3. **只改 `modules` 字段**：`editor.edit(entry, current => ({ ...current, modules }))`，其余配置原样保留；
4. **返回落点**：`documentPath` 与每个模块的最终状态。

`configEditor` 不可用时（例如某个 profile 没提供它），工具报错并提示改用 `config/modules.yml`，而不是假装成功。

### 实测

传入一个 nginx 模块（cron `30 3 * * *`）后：

- `cordis.patch.yml` 出现 `cron: 30 3 * * *`；
- `--dump-config` 显示该值已进入运行时配置；
- 原有的 `ui-settings-general`、`agent-default-model`、`tool-bash` 等行全部保留；
- 无 `patch: entry not found` 警告。

### 一个需要知道的副作用

`edit()` 会把 YAML 重新序列化，因此：

- 行内数组 `['a', 'b']` 会写成块形式；
- 很长的单行字符串会被**折行**（YAML 折行语义等于一个空格，值不变）；
- 偶尔会连带写入其它运行时已覆盖的行（实测出现过 `ui-settings-general` 的 `welcomeNoticeVersion` 被落盘）。

这些都不改变语义，但**会让 profile 的 diff 变脏**。如果 operator 在意这点，应在保存后检查 diff，而不是假定"只多了我这一行"。

## 七、尚未接线：界面调用它

界面现在仍在浏览器内存里保存状态，`activate` 按钮是占位。接线方式是：把 `config-store.ts` 的 actions 从本地 state 改成调 `ops_save_config`。

界面文案也需同步更新——现在写的是"通道正在接入"，接线后要改成真实状态。

## 八、探针与清理

- 探针脚本留在 `scripts/probe/`，供复现验证；
- WSL profile 已用模板重置；
- desktop profile 的临时改动已从备份还原，确认无残留。

## 九、不建议的做法

- **直接 writeFile 改 patch**：绕过文件锁、注释保留与失败回滚。
- **改 `cordis.yml`**：它是 `[]`，注释明确说"Edit cordis.patch.yml, not this file"。
- **假定 `edit()` 只动一行**：它重新序列化整个文档，diff 会有格式噪音。
