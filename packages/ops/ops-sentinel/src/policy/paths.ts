/**
 * 路径白名单校验：判断一个目标路径是否落在允许的根之下。
 *
 * 设计理由见 `.agents/notes/proposed/architecture/2026-12-03-workspace-write-sandbox.md`。
 * 安全模型里"路径穿越"与"符号链接穿越"两行由本文件覆盖。
 *
 * 分两层，便于单测：
 * - {@link isUnderRoots} 是纯字符串运算，不碰文件系统；
 * - {@link resolveRealPath} 是唯一做 I/O 的地方（`realpathSync`），并可以注入。
 *
 * {@link assertPathUnderRoots} 把两者串起来：先解析符号链接，再比对白名单。
 *
 * 语义按 Linux 严格比较：路径区分大小写，分隔符只认 `/`。Windows 宿主上的
 * `realpathSync` 可能返回反斜杠路径，所以在比对前统一把 `\` 折成 `/`。
 */

import { realpathSync } from 'node:fs'
import { posix } from 'node:path'

/**
 * 把 `realpathSync` 解析出的绝对路径转成用于比对的规范形式。
 *
 * `realpathSync` 已经消除了 `..`、`.` 与符号链接，这里只统一分隔符。
 * @param realPath - `realpathSync` 返回的绝对路径。
 * @returns 以 `/` 分隔的路径。
 */
function toPosix(realPath: string): string {
  return realPath.replace(/\\/g, '/')
}

/**
 * 判断 `target` 是否严格位于某个白名单根之下。
 *
 * 比对的是"规范化之后的绝对路径"。用 `posix.resolve` 消解 `.` 与 `..`，
 * 这样 `/var/log/../../etc/shadow` 会先变成 `/etc/shadow` 再比对，而不是
 * 按字面前缀匹配放行。纯字符串运算，不读文件系统。
 * @param target - 待校验的路径，可以是相对路径（按当前工作目录解析）。
 * @param roots - 允许的根路径列表；空列表表示什么都不允许。
 * @returns 目标等于某个根，或位于某个根之下深处时为 true。
 */
export function isUnderRoots(target: string, roots: readonly string[]): boolean {
  if (target.length === 0) return false
  const normalizedTarget = normalizeForCompare(target)
  if (normalizedTarget === null) return false

  for (const root of roots) {
    if (root.length === 0) continue
    const normalizedRoot = normalizeForCompare(root)
    if (normalizedRoot === null) continue
    // 相等：根路径本身也算"在根之下"。
    if (normalizedTarget === normalizedRoot) return true
    // 前缀比较必须带上分隔符，否则 `/var/logfoo` 会被误判为在 `/var/log` 之下。
    // 根为文件系统根 `/` 时拼接结果仍是 `/`，任意绝对路径都命中，这符合直觉。
    const prefix = normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`
    if (normalizedTarget.startsWith(prefix)) return true
  }
  return false
}

/**
 * 把路径规范化成可比较的绝对形式，并去掉尾斜杠。
 *
 * 单独的 `/` 保留为 `/`（否则根目录会变成空串，前缀比较失效）。
 * @param input - 任意路径文本。
 * @returns 规范化后的绝对路径；输入为空串时为 null。
 */
function normalizeForCompare(input: string): string | null {
  if (input.length === 0) return null
  const resolved = posix.resolve(toPosix(input))
  // 只有根目录 `/` 会以分隔符结尾；保留它，否则会变成空串。
  return resolved.length > 1 && resolved.endsWith('/') ? resolved.slice(0, -1) : resolved
}

/**
 * 用 `realpathSync` 解析符号链接，得到真实绝对路径。
 *
 * 路径不存在（或中间某一段不可访问）时返回原路径，不抛错：guard 之后还有
 * 工具自己的读取错误要展示，这里不应该把"文件不存在"变成异常。
 * @param target - 待解析的路径，可以是相对路径。
 * @returns 真实绝对路径；无法解析时是原样输入的 `target`。
 */
export function resolveRealPath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    // 路径不存在（ENOENT）、中间某段不可访问（EACCES），乃至任何其它 errno，
    // 都退回原路径：守卫之后还有工具自己的读取错误要展示，"文件不存在"
    // 不应该是这里抛出的异常。退回原路径不会放松校验——调用方仍会按字面
    // 路径比对白名单。
    return target
  }
}
/** 真实路径解析函数；默认是 {@link resolveRealPath}，测试可注入假实现。 */
export type RealPathResolver = (target: string) => string

/** {@link assertPathUnderRoots} 的成功结果。 */
export interface PathAllowed {
  /** 恒为 true。 */
  ok: true
  /** 解析符号链接之后的路径，工具应当用这个值去读文件。 */
  resolved: string
}

/** {@link assertPathUnderRoots} 的失败结果。 */
export interface PathDenied {
  /** 恒为 false。 */
  ok: false
  /** 面向模型与审计的可读原因，只包含路径本身，不含文件内容。 */
  reason: string
  /** 解析符号链接之后的路径，用于排查是被哪一段绕出去的。 */
  resolved: string
}

/** {@link assertPathUnderRoots} 的返回值。 */
export type PathCheck = PathAllowed | PathDenied

/**
 * 先解析符号链接，再校验是否在允许的根之下。
 *
 * 顺序不可交换：如果先按字面路径校验，一个指向白名单之外的符号链接会通过，
 * 然后工具会顺着它读到不该读的文件。
 * @param target - 待校验的路径。
 * @param roots - 允许的根路径列表。
 * @param resolve - 真实路径解析函数；默认 {@link resolveRealPath}。
 * @returns 允许时返回 `{ ok: true, resolved }`；拒绝时返回 `{ ok: false, reason, resolved }`，不抛错。
 */
export function assertPathUnderRoots(
  target: string,
  roots: readonly string[],
  resolve: RealPathResolver = resolveRealPath,
): PathCheck {
  const resolved = resolve(target)
  // 符号链接可能指向真实路径，此时按解析后的路径判定是否越界。
  if (isUnderRoots(resolved, roots)) return { ok: true, resolved }
  // 解析后的路径可能因为"文件还不存在"而仍是原路径；原路径本身也可能越界
  // （例如 `/var/log/../../etc/shadow` 从不存在的文件退化成字面文本）。
  // 两者都放到同一个结论里，避免给出两套措辞。
  return {
    ok: false,
    reason: `path "${target}" resolves to "${resolved}", which is outside the allowed roots`,
    resolved,
  }
}
