/**
 * nginx 适配器：把 `nginx -T`、`stub_status`、`nginx -v` 的输出变成结构化数据。
 *
 * 解析函数全部是纯函数（输入字符串 → 输出对象），不读文件、不跑命令；
 * 采集函数只负责调用注入的命令执行器并把失败折叠成 `AdapterResult` 的 `warnings`。
 * 设计理由见 `.agents/notes/proposed/architecture/2026-12-03-nginx-redis-only.md`。
 *
 * 适配器只做"采集 + 阈值判断"，不做根因分析；且没有任何写能力。
 */

import type {
  AdapterResult,
  NginxInspection,
  NginxStubStatus,
  NginxUpstream,
  NginxUpstreamServer,
} from '../types.ts'

/** 采集函数用到的命令执行器签名：执行一条只读命令，返回其标准输出。 */
export type NginxCommandRunner = (argv: readonly string[]) => Promise<string>

/**
 * `nginx -T` 输出的结构切片。
 *
 * 只包含纯配置解析能得到的那几个字段；`version` 来自 `nginx -v`，
 * `stubStatus` 来自 `stub_status` 的 HTTP 响应，两者不在本类型里。
 */
export type NginxConfigSummary = Pick<
  NginxInspection,
  'workerProcesses' | 'workerConnections' | 'upstreams' | 'accessLogs' | 'errorLogs'
>

/** 非数字形态的指令参数，例如 `worker_processes auto;`。 */
const DIRECTIVE_VALUE = String.raw`([^;{}\s]+(?:[ \t]+[^;{}\s]+)*)`

/** `worker_processes X;` —— 取最后一次出现的值（后加载的配置覆盖前面的）。 */
const WORKER_PROCESSES = new RegExp(String.raw`\bworker_processes\s+${DIRECTIVE_VALUE}\s*;`, 'g')

/** `worker_connections N;` —— 只出现在 `events { }` 块内。 */
const WORKER_CONNECTIONS = /(?:^|[\s;}])worker_connections\s+(\d+)\s*;/g

/** access_log 与 error_log 的取值段：跳过修饰参数，第一个非 `off` 的路径即为日志文件。 */
const ACCESS_LOG = /(?:^|[\s;{}])access_log\s+([^\n;]*);/g
const ERROR_LOG = /(?:^|[\s;{}])error_log\s+([^\n;]*);/g

/** `upstream name { ... }` 的行内形态；没有花括号的内容由 {@link collectUpstreams} 处理。 */
const UPSTREAM_INLINE = /(?:^|[\s;}])upstream\s+([^\s{;]+)\s*\{([^}]*)\}/g

/** `upstream name {` 开头的块，内容留到行模式里逐条读取。 */
const UPSTREAM_BLOCK_START = /(?:^|[\s;}])upstream\s+([^\s{;]+)\s*\{/g

/** upstream 块内的单条 `server ...;`。 */
const SERVER_DIRECTIVE = /(?:^|[\s;{}])server\s+([^\n;]*);/g

/** 一组形如 `worker_connections 1024;` 的指令，取最后一次出现的值。 */
function lastMatch(pattern: RegExp, text: string): RegExpExecArray | null {
  pattern.lastIndex = 0
  let last: RegExpExecArray | null = null
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) last = match
  return last
}

/** 解析 `worker_connections` 的数值；非数字或负值按未知处理。 */
function numericDirective(value: string | undefined): number | null {
  if (value === undefined) return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

/**
 * 收集一个 `*_log` 指令的路径。
 *
 * nginx 的日志指令是 `log_name [format] [buffer=size] [gzip] [flush=time] [if=condition];`，
 * 格式名与参数都被跳过，因此只要不等于 `off` 且不含 `=` 的 token 就是路径。
 * `/dev/stdout`、`syslog:server=...` 这类特殊目标也算路径（它们同样是配置事实）。
 * @param pattern - 带一个捕获组的日志指令正则。
 * @param text - 配置全文。
 * @returns 去重后的日志目标列表，保持出现顺序。
 */
function collectLogTargets(pattern: RegExp, text: string): string[] {
  const seen = new Set<string>()
  const targets: string[] = []
  pattern.lastIndex = 0
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const args = match[1]
    if (args === undefined) continue
    for (const token of args.trim().split(/\s+/)) {
      if (token.length === 0 || token === 'off' || token.includes('=')) continue
      if (seen.has(token)) break
      seen.add(token)
      targets.push(token)
      break
    }
  }
  return targets
}

/**
 * 解析 upstream 块内的 `server` 指令。
 * @param body - 花括号之间的文本。
 * @returns 成员服务器列表。
 */
function parseUpstreamServers(body: string): NginxUpstreamServer[] {
  const servers: NginxUpstreamServer[] = []
  SERVER_DIRECTIVE.lastIndex = 0
  for (let match = SERVER_DIRECTIVE.exec(body); match !== null; match = SERVER_DIRECTIVE.exec(body)) {
    const args = match[1]
    if (args === undefined) continue
    const tokens = args.trim().split(/\s+/).filter((token) => token.length > 0)
    const address = tokens[0]
    if (address === undefined) continue
    servers.push({
      address,
      backup: tokens.includes('backup'),
      down: tokens.includes('down'),
    })
  }
  return servers
}

/**
 * 取出所有 upstream 块：先认行内形态，再认跨行块。
 *
 * `nginx -T` 输出的是格式化后的配置，正常总是跨行；行内形态用于单行测试样本与压缩过的配置。
 * @param text - 配置全文。
 * @returns upstream 列表，按出现顺序。
 */
function collectUpstreams(text: string): NginxUpstream[] {
  const upstreams: NginxUpstream[] = []
  const consumed = new Set<number>()

  UPSTREAM_INLINE.lastIndex = 0
  for (let match = UPSTREAM_INLINE.exec(text); match !== null; match = UPSTREAM_INLINE.exec(text)) {
    const name = match[1]
    const body = match[2]
    if (name === undefined || body === undefined) continue
    consumed.add(match.index)
    upstreams.push({ name, servers: parseUpstreamServers(body) })
  }

  // 跨行块：从 `upstream name {` 之后按花括号深度找配对的 `}`。
  UPSTREAM_BLOCK_START.lastIndex = 0
  for (let match = UPSTREAM_BLOCK_START.exec(text); match !== null; match = UPSTREAM_BLOCK_START.exec(text)) {
    if (consumed.has(match.index)) continue
    const name = match[1]
    if (name === undefined) continue
    const bodyStart = match.index + match[0].length
    let depth = 1
    let cursor = bodyStart
    while (cursor < text.length && depth > 0) {
      const char = text[cursor]
      if (char === '{') depth += 1
      else if (char === '}') depth -= 1
      cursor += 1
    }
    const bodyEnd = depth === 0 ? cursor - 1 : text.length
    upstreams.push({ name, servers: parseUpstreamServers(text.slice(bodyStart, bodyEnd)) })
  }

  return upstreams
}

/**
 * 解析 `nginx -T` 的配置输出。
 *
 * `nginx -T` 会把主配置与所有 `include` 进来的文件按顺序打印出来，每个文件前面有一行
 * `# configuration file /path/to/file:` 注释。解析时忽略这些注释行，只认指令本身。
 * @param output - `nginx -T` 的完整标准输出（`-T` 的配置转储写到 stderr，调用方需合并两路）。
 * @returns 配置摘要；缺失的指令对应字段为 null 或空数组。
 */
export function parseNginxConfig(output: string): NginxConfigSummary {
  const workerProcesses = lastMatch(WORKER_PROCESSES, output)?.[1]?.trim() ?? null
  const workerConnections = numericDirective(lastMatch(WORKER_CONNECTIONS, output)?.[1])

  return {
    workerProcesses,
    workerConnections,
    upstreams: collectUpstreams(output),
    accessLogs: collectLogTargets(ACCESS_LOG, output),
    errorLogs: collectLogTargets(ERROR_LOG, output),
  }
}

/** `Active connections: 291`。 */
const STUB_ACTIVE = /\bActive\s+connections\s*:\s*(\d+)/i

/** `server accepts handled requests` 之后的那一行三列数字。 */
const STUB_TOTALS = /accepts\s+handled\s+requests\s*\n\s*(\d+)\s+(\d+)\s+(\d+)/i

/** `Reading: 6 Writing: 179 Waiting: 106`。 */
const STUB_CURRENT = /Reading\s*:\s*(\d+)\s+Writing\s*:\s*(\d+)\s+Waiting\s*:\s*(\d+)/i

/**
 * 解析 `stub_status` 模块的响应正文。
 *
 * 正常形态：
 * ```text
 * Active connections: 291
 * server accepts handled requests
 *  16630948 16630948 31070465
 * Reading: 6 Writing: 179 Waiting: 106
 * ```
 * 返回的响应可能是 404 页面、配置为空、或者是子请求被拒绝时的一段 HTML，
 * 这些情况全部返回 null，由调用方转成 warning。
 * @param text - HTTP 响应正文。
 * @returns 连接计数；不是 stub_status 输出时返回 null。
 */
export function parseStubStatus(text: string): NginxStubStatus | null {
  const active = STUB_ACTIVE.exec(text)?.[1]
  const totals = STUB_TOTALS.exec(text)
  const current = STUB_CURRENT.exec(text)
  if (active === undefined || totals === null || current === null) return null

  const accepted = totals[1]
  const handled = totals[2]
  const requests = totals[3]
  const reading = current[1]
  const writing = current[2]
  const waiting = current[3]
  if (
    accepted === undefined || handled === undefined || requests === undefined
    || reading === undefined || writing === undefined || waiting === undefined
  ) {
    return null
  }

  return {
    active: Number(active),
    accepted: Number(accepted),
    handled: Number(handled),
    requests: Number(requests),
    reading: Number(reading),
    writing: Number(writing),
    waiting: Number(waiting),
  }
}

/** `nginx version: nginx/1.24.0` 或 `nginx version: openresty/1.21.4.1`。 */
const VERSION_LINE = /\bnginx\s+version\s*:\s*([^\s(]+)/i

/** 裸版本号兜底：`1.24.0`、`1.25.3.1`。 */
const BARE_VERSION = /^(\d+\.\d+(?:\.\d+)*)$/

/**
 * 从 `nginx -v` / `nginx -V` 的输出里取版本号。
 *
 * `nginx -v` 把版本写到 stderr，形态为 `nginx version: nginx/1.24.0`；
 * openresty、tengine 等分支的取值段是 `nginx/` 换成自己的名字，这里统一剥掉发行版前缀。
 * @param output - `nginx -v` 的 stderr 或 `nginx -V` 的合并输出。
 * @returns 版本字符串，例如 `1.24.0`；无法识别时返回 null。
 */
export function parseNginxVersion(output: string): string | null {
  const matched = VERSION_LINE.exec(output)?.[1]
  if (matched !== undefined) {
    // `nginx/1.24.0`、`openresty/1.21.4.1` → 取最后一个 `/` 之后的版本号。
    const tail = matched.slice(matched.lastIndexOf('/') + 1)
    if (BARE_VERSION.test(tail)) return tail
    return matched
  }
  const bare = BARE_VERSION.exec(output.trim())
  return bare?.[1] ?? null
}

/** 从 `upstream` 配置里取"所有成员都 down"的块，供 warning 使用。 */
function allDownUpstreams(upstreams: readonly NginxUpstream[]): string[] {
  return upstreams
    .filter((upstream) => upstream.servers.length > 0 && upstream.servers.every((server) => server.down))
    .map((upstream) => upstream.name)
}

/**
 * 采集 nginx 版本、配置与 stub_status。
 *
 * 三步各自独立失败：任一步失败只往 `warnings` 里追加一条人类可读说明，不影响其余步骤。
 * `stub_status` 是普通 HTTP 请求，通过注入的执行器发出，超时与状态码由执行器负责；
 * 这里把非 200 的响应正文当作"未开启"处理。
 * @param runner - 只读命令执行器，接收 argv 数组，返回标准输出（stderr 需由执行器合并或单独返回）。
 * @param options - `versionOutput` 可跳过 `nginx -v`；`stubStatusUrl` 为空表示不探测。
 * @returns 采集结果；完全无法采集时 `data` 为 null。
 */
export async function inspectNginx(
  runner: NginxCommandRunner,
  options: { versionOutput?: string; stubStatusUrl?: string | null } = {},
): Promise<AdapterResult<NginxInspection>> {
  const warnings: string[] = []
  const config: NginxConfigSummary = {
    workerProcesses: null,
    workerConnections: null,
    upstreams: [],
    accessLogs: [],
    errorLogs: [],
  }

  let version: string | null = null
  try {
    const versionOutput = options.versionOutput ?? await runner(['nginx', '-v'])
    version = parseNginxVersion(versionOutput)
    if (version === null) warnings.push('无法从 `nginx -v` 的输出识别版本号。')
  } catch (error) {
    warnings.push(`执行 \`nginx -v\` 失败：${describeError(error)}`)
  }

  try {
    const dump = await runner(['nginx', '-T'])
    Object.assign(config, parseNginxConfig(dump))
    if (config.workerConnections === null) warnings.push('配置中未找到 `worker_connections`，可能缺少 events 块。')
    if (config.accessLogs.length === 0) warnings.push('配置中未找到 `access_log` 路径。')
    for (const name of allDownUpstreams(config.upstreams)) {
      warnings.push(`upstream \`${name}\` 的所有成员都被标记为 down，nginx 无法转发到它。`)
    }
  } catch (error) {
    warnings.push(`执行 \`nginx -T\` 失败，配置摘要缺失：${describeError(error)}`)
  }

  let stubStatus: NginxStubStatus | null = null
  const stubStatusUrl = options.stubStatusUrl ?? null
  if (stubStatusUrl === null) {
    warnings.push('未配置 stub_status 地址，连接计数缺失；建议在 nginx 中开启 `stub_status` 并限制为仅本机可访问。')
  } else {
    try {
      stubStatus = parseStubStatus(await runner(['curl', '--silent', '--max-time', '5', stubStatusUrl]))
      if (stubStatus === null) {
        warnings.push(`stub_status 未开启：${stubStatusUrl} 的响应不是 stub_status 输出，连接计数缺失。`)
      }
    } catch (error) {
      warnings.push(`请求 stub_status 失败（${stubStatusUrl}）：${describeError(error)}`)
    }
  }

  const collected = version !== null || config.workerProcesses !== null || stubStatus !== null
  return {
    data: collected ? { version, ...config, stubStatus } : null,
    warnings,
  }
}

/** 把任意异常渲染成一行可读文本，不暴露堆栈。 */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return '未知错误'
}
