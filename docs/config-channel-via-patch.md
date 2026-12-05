# 通过 cordis.patch.yml 做数据通道：可行性验证

> 日期：2026-12-05
> 结论：**机制成立，且是 DSH 官方设计**。但 `configEditor` 服务在 WSL 的 ops-web profile 里不可用（`absent`），只在你日常使用的 desktop profile 里提供。

---

## 一、两条 YAML 的分工

读 profile 目录里的两个文件，注释已经写明：

**`cordis.yml`** 只有一行：
```yaml
# dsh profile root — an empty entry list. The tree is composed as patches:
# each bundle in package.json's dsh.profile.bundles, then cordis.patch.yml, then any
# --patch overlays. Edit cordis.patch.yml, not this file.
[]
```

**`cordis.patch.yml`** 才是实际生效的层，装着你现有配置（`ui-settings`、`ui-chat`、`ui-settings-account` …）。

所以"从前端注入 yml"的正确目标是 **`cordis.patch.yml`**，不是 `cordis.yml`。

## 二、改这个文件会热重载，不用重启

`docs/cordis-tutorial/06-composition-and-hmr.md` 明确：

> 编辑 `cordis.yml` 本身也会触发更新：loader 按 `id` 比较 Cordis 配置项，只挂载、卸载或重新配置发生变化的部分。

这条把"数据通道"问题简化成"怎么安全地把字节写进那个文件"——不需要造一套状态同步机制。

## 三、官方提供了写这个文件的服务

`@deepseek-ai/dsh-config-editor` 提供 `ctx.configEditor`：

| 方法 | 作用 |
|---|---|
| `entries()` | 列出可寻址的 profile 配置行 |
| `configuration()` | 读继承值与显式覆盖值 |
| `edit(entry, change)` | **校验、持久化、并让 loader 重载** |

`edit()` 的实现保证了四件关键的事（读 `packages/boot/config-editor/src/index.ts` 确认）：

1. **文件锁**：`withFileLock(package.json, …)`，与其它 profile 操作互斥；
2. **只改目标行**：按 `id` 定位，`document.setIn([index, 'config'], …)`；
3. **保留注释与 `!!js` 表达式**：用 YAML document API 而非字符串替换；
4. **失败回滚**：写入后 reconcile 失败会把 `before` 内容写回并重载旧 patches。

所以它不会破坏你现有的那些配置行。

## 四、实测：本 WSL 环境里不可用

用 `cordis_inspect` 的 `Config.listConfigs` 查 ops-web profile：

```
include:config-editor   @deepseek-ai/dsh-config-editor   status: absent
```

`config-editor` 那一行的启用条件是：

```yaml
- id: config-editor
  name: '@deepseek-ai/dsh-config-editor'
  disabled: !!js "!ctx.get('profileContext')"
```

**ops-web 没有 `profileContext`，所以服务不提供**，任何 `inject: ['configEditor']` 的插件都会永远 pending——这正是探针工具始终不出现在工具列表里的原因。

另外确认：`ctx.configEditor` 的服务契约本身是完整的（`entries()` / `configuration()` / `edit()` 三个方法都在），缺的只是这个 profile 是否挂载它。

## 五、这意味着什么

| Profile | configEditor | 能否用它做界面数据通道 |
|---|---|---|
| WSL 的 `ops-web` | **absent** | 否 |
| 日常使用的 `desktop` | 有 `profileContext` | **是**（待在同一 profile 里实测） |

界面装在 ops-web 里、配置却要写到 desktop 的 patch——这是两个 profile，不能混。

## 六、真正的实现路径

在**同一个 profile** 里同时具备两件事：

1. UI 面板（`dsh.client` 的 `./client`）；
2. host 侧能拿到 `configEditor`。

则：

```
前端改表单
  → 调一个 host 工具（例如 ops_save_config）
  → ctx.configEditor.edit(ops-sentinel 那一行, current => ({ ...current, modules: 新配置 }))
  → 写 cordis.patch.yml 并热重载
  → 新配置生效
```

`ops-sentinel` 的 Config 已经是 schemastery 结构，加一个 `modules` 字段就能承载这些开关，不需要额外的存储层。

## 七、待验证

- 在 desktop profile 里给 ops-sentinel 加一个 `ops_save_config` 工具，实测 `configEditor.edit()` 能否只改自己那一行、界面配置是否热生效。
- 验证 `entries()` 是否包含 patch `insert` 进来的行（`entries()` 过滤 `parent === include`，我们的行是 profile patch 插入的，预期包含，未实测）。

## 八、不建议的做法

- **直接 writeFile 改 patch**：绕过了文件锁、注释保留、失败回滚，还可能把 `!!js` 表达式写坏。
- **改 `cordis.yml`**：它是 `[]`，注释明确说"Edit cordis.patch.yml, not this file"。
- **让 ops-web 也能用**：需要给它配 `profileContext`，属于改部署形态，超出当前范围。
