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

## 六、未做的部分

界面的 `ops_save_config` 工具**还没实现**。当前界面仍是浏览器会话内状态，页面上如实标注了这一点。

实现它是下一步：把探针里的 `editor.edit()` 接到真实的配置字段上，再把 client 的 `activate` / `toggle*` 动作调过去。

## 七、探针与清理

- 探针文件 `scripts/probe/config-editor-probe.ts` 与安装脚本保留在仓库，供复现；
- WSL profile 已用模板重置，`probeMarker` 与探针行都已清除；
- desktop profile 的临时改动已还原（备份后恢复，确认无残留）。
