# Agent Note: 插件必须声明 dsh.bundle 并避免 peer 通配符

Status: implemented

## Problem

把 ops-sentinel 作为一个本地包挂进 DSH 时，有三处按"直觉"写出来的配置会静默失效：

1. **缺 `dsh.bundle` 字段的包会被安装但不激活。** `dsh plugin add` 会把它装进 profile 的 `node_modules` 并写进 `package.json`，但不会把它的 patch 层加入配置树。启动时不报错，工具就是不出现。
2. **patch 里指向不存在的行会被静默忽略。** `cordis.patch.yml` 的每一项按 `id` 定位配置行；`dsh-base` 里没有 `@zzzc411/ops-sentinel` 这一行，直接写 `- id: '@zzzc411/ops-sentinel'` 只会产生一条警告，什么也不做。新增行必须包在 `insert:` 里。
3. **`peerDependencies: "*"` 对预发布版本不成立。** DSH 的版本是 `0.2.3-alpha.2`；在默认语义下 `semver.satisfies('0.2.3-alpha.2', '*')` 返回 `false`，装包与启动时的版本门禁会拒绝这个包。

这三个问题都不会在本地 `vitest` 里暴露——测试直接 import 源码，绕过了 Loader。只有真正让 DSH 加载一次才会发现。

## Decision

`packages/ops/ops-sentinel/package.json` 必须同时满足：

- 有 `dsh: { bundle: { patch: "./cordis.patch.yml" } }`；
- 用 `engines.dsh: ">=0.2.3-alpha.2 <0.3.0"` 声明版本要求，而不是依赖 `peerDependencies` 的通配符做门禁；
- `peerDependencies` 仍然列出要用到的 DSH 包（用于类型解析与依赖声明），但**不承担版本校验职责**。

`cordis.patch.yml` 里凡是新增的配置行，一律包在 `insert:` 下；只有改写已有行时才用顶层 `- id:`。

本地开发时，把包复制到 Linux 文件系统再 `dsh plugin add`。`/mnt/*` 这类 DrvFs 挂载没有 `metadata` 选项，跨文件系统的 `link:` 会退化成复制，改源码不会热更新。

## Alternatives considered

**用 `peerDependencies` 版本范围代替 `engines.dsh`**：`semver` 对预发布版本的默认语义是"只有同 major.minor.patch 的预发布才匹配"，写 `^0.2.3` 依然会漏掉 `0.2.3-alpha.2` 之外的组合。`engines.dsh` 是 DSH 自己实现的门禁，语义更直接，也少一层推断。

**不写 `dsh.bundle`，让用户手工把 patch 合并进 profile 的 `cordis.patch.yml`**：可行，但把"插件能否被加载"变成了手工步骤，每次升级插件都要重新合并。声明 `dsh.bundle` 让安装即激活。

**直接把包 link 到 `/mnt/d/...`**：省掉复制步骤，但 pnpm 在跨文件系统时不会建立符号链接，实际是复制，且改源码后需要重新 `add` 才生效，比显式复制更难理解。

**在 patch 里用顶层 `- id:` 指向自己新加的插件**：DSH 的 patch 语义是"按 id 替换已有行"，不存在的 id 不是"新增"。这在日志里只有一条容易忽略的警告。

## Consequences

**得到**：包一旦 `dsh plugin add` 就可用，不需要手工编辑 profile；版本不匹配时在加载期就失败，而不是在调用工具时才报 `undefined is not a function`。

**代价**：`engines.dsh` 必须跟着 DSH 的发布节奏维护；每次 DSH 升 major 都要评估一次。本地开发多了一步"复制到 Linux 文件系统"，改源码后要重新复制（脚本 `scripts/deploy-to-wsl.sh` 把这个步骤固化了）。

**验证**：`scripts/deploy-to-wsl.sh` 在装完后执行 `dsh --profile ops-web --dump-config` 并 grep `ops-sentinel`，没出现就非零退出——把"装上了但没加载"这个静默失败变成可见步骤。
