/**
 * 日志关键提取：把原始日志变成结构化摘要。
 *
 * 全部是确定性代码，不调用模型。设计理由见
 * `.agents/notes/proposed/architecture/2026-12-03-deterministic-log-extraction.md`。
 *
 * 两个导出：{@link normalizeLine} 把一行归一化成聚类键，
 * {@link summarizeLog} 把文本变成 `LogSummary`。二者都是纯函数。
 */

import type { ErrorCluster, LogSummary } from '../types.ts'

/** 可识别的时间戳形态：ISO、常见 access log 格式、syslog 格式。 */
const TIMESTAMP_PATTERNS: readonly RegExp[] = [
  // 2026-12-03T01:23:45.678Z / 2026-12-03 01:23:45
  /\b(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/,
  // 03/Dec/2026:01:23:45 +0800（nginx access log）
  /\b(\d{2}\/[A-Za-z]{3}\/\d{4}:\d{2}:\d{2}:\d{2})/,
  // Dec  3 01:23:45（syslog）
  /\b([A-Za-z]{3}\s+\d{1,2} \d{2}:\d{2}:\d{2})/,
]

/** 表示"这一行是个问题"的关键词。大小写不敏感，按词边界匹配。 */
const ERROR_KEYWORD =
  /\b(error|err|critical|crit|fatal|panic|segfault|oom|out of memory|traceback|exception|failed|failure|refused|timed out|timeout|denied|unavailable)\b/i

/** HTTP 状态码：出现在 `"GET / HTTP/1.1" 502` 或 `status=502` 这类形态里。 */
const HTTP_STATUS = /(?:HTTP\/[\d.]{3}"?\s+|status=|status_code=)(\d{3})\b/

/** 只保留这些状态码进统计：4xx 与 5xx 才是有意义的信号。 */
function isReportableStatus(code: number): boolean {
  return code >= 400 && code <= 599
}

/** 取出这一行里第一个可识别的时间戳文本。 */
export function extractTimestamp(line: string): string | null {
  for (const pattern of TIMESTAMP_PATTERNS) {
    const match = pattern.exec(line)
    if (match?.[1] !== undefined) return match[1]
  }
  return null
}

/** 英文月份缩写到 0-based 月份下标。 */
const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
}

/**
 * 把各种时间戳文本解析成可比较的毫秒时刻。
 * 解析不出来时返回 null，调用方退回按出现顺序记录。
 * @param text - {@link extractTimestamp} 返回的时间戳文本。
 * @returns 本地时区下的毫秒时刻，或 null。
 */
export function parseTimestampMoment(text: string): number | null {
  // 2026-12-03T01:23:45 / 2026-12-03 01:23:45
  const iso = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/.exec(text)
  if (iso !== null) {
    const [, y, mo, d, h, mi, s] = iso
    return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s))
  }
  // 03/Dec/2026:01:23:45
  const nginx = /^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})/.exec(text)
  if (nginx !== null) {
    const [, d, mon, y, h, mi, s] = nginx
    const month = MONTHS[mon!.toLowerCase()]
    if (month === undefined) return null
    return Date.UTC(Number(y), month, Number(d), Number(h), Number(mi), Number(s))
  }
  // Dec  3 01:23:45 —— 没有年份，按同一年处理。
  const syslog = /^([A-Za-z]{3})\s+(\d{1,2}) (\d{2}):(\d{2}):(\d{2})$/.exec(text)
  if (syslog !== null) {
    const [, mon, d, h, mi, s] = syslog
    const month = MONTHS[mon!.toLowerCase()]
    if (month === undefined) return null
    const now = new Date()
    return Date.UTC(now.getUTCFullYear(), month, Number(d), Number(h), Number(mi), Number(s))
  }
  return null
}

/**
 * 判断一行是否为"问题行"。
 * @param line - 单行日志文本。
 * @returns 命中错误关键词或可报告 HTTP 状态码时为 true。
 */
export function isProblemLine(line: string): boolean {
  if (ERROR_KEYWORD.test(line)) return true
  const status = HTTP_STATUS.exec(line)
  if (status?.[1] === undefined) return false
  return isReportableStatus(Number(status[1]))
}

/**
 * 把一行归一化成聚类键：抹掉每次都不同的部分，保留语义。
 * @param line - 单行日志文本。
 * @returns 归一化后的模式字符串；调用方应对结果做长度截断。
 */
export function normalizeLine(line: string): string {
  let out = line
  // 顺序重要：先抹时间戳（否则其中的数字会被当作 IP 片段）。
  for (const pattern of TIMESTAMP_PATTERNS) out = out.replace(pattern, '<ts>')
  // IPv4。
  out = out.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>')
  // nginx 风格 `123#123`、`[pid 123]`、`#123` 的进程号。
  out = out.replace(/\b\d+#\d+\b/g, '<pid>')
  out = out.replace(/\bpid[ =:]\d+/gi, 'pid <n>')
  // `port 8080`、`:8080`。
  out = out.replace(/\bport \d+/gi, 'port <n>')
  // 十六进制地址与 UUID。
  out = out.replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
  out = out.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
  // 剩余的长数字串（耗时、字节数、自增 id）。前后允许紧跟单位字母，
  // 否则 `123456ms` 这类连写数字不会被 \b 命中。
  out = out.replace(/(?<![0-9a-z])\d{4,}(?![0-9])/gi, '<num>')
  // 折叠空白，便于相同语义的行落到同一个键。
  return out.replace(/\s+/g, ' ').trim()
}

/** 聚类键的最大长度，防止超长行把摘要撑大。 */
const MAX_PATTERN_LENGTH = 200

/** 样本行的最大长度。 */
const MAX_SAMPLE_LENGTH = 300

/** 单个聚类最多保留的样本数量（只需一条即可）。 */
const CLUSTERS_KEPT = 20

/** `topErrors` 保留的条数上限。 */
const TOP_ERRORS_KEPT = 20

/** 截断到指定字符数，不切断代理对。 */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  let cut = max
  const previous = text.charCodeAt(cut - 1)
  const current = text.charCodeAt(cut)
  if (previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff) cut -= 1
  return `${text.slice(0, cut)}…`
}

/** 聚类在构造过程中的可变形态。 */
interface MutableCluster {
  pattern: string
  count: number
  firstSeen: string | null
  lastSeen: string | null
  sample: string
  firstLine: number
}

/**
 * 把一段日志文本提取成结构化摘要。
 *
 * 只统计"问题行"，正常行只计入 `totalLines`。这样摘要的规模与错误数量相关，
 * 与日志总长度无关。
 * @param text - 日志文本（调用方已按输入字节上限截取）。
 * @param options - `truncatedInput` 表示输入是否被截断过；`maxLines` 限制扫描行数。
 * @returns 结构化摘要，字段受 `extractMaxOutputBytes` 约束由调用方截断。
 */
export function summarizeLog(
  text: string,
  options: { truncatedInput: boolean; scannedBytes: number; maxLines?: number },
): LogSummary {
  const lines = text.split('\n')
  const scanLimit = options.maxLines ?? lines.length
  const clusters = new Map<string, MutableCluster>()
  const statusCounts = new Map<string, number>()
  const topErrorCounts = new Map<string, { count: number; firstLine: number }>()
  let earliest: string | null = null
  let latest: string | null = null
  let earliestMoment: number | null = null
  let latestMoment: number | null = null
  let totalLines = 0

  for (let index = 0; index < lines.length && index < scanLimit; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim().length === 0) continue
    totalLines += 1

    const timestamp = extractTimestamp(line)
    if (timestamp !== null) {
      // 不同日志格式的时间戳文本不可直接比较字符串；用解析后的时刻决定首末，
      // 文本只作为展示值。无法解析时按出现顺序记录，不参与比较。
      const moment = parseTimestampMoment(timestamp)
      if (moment === null) {
        if (earliest === null) earliest = timestamp
        latest = timestamp
      } else {
        if (earliestMoment === null || moment < earliestMoment) {
          earliest = timestamp
          earliestMoment = moment
        }
        if (latestMoment === null || moment > latestMoment) {
          latest = timestamp
          latestMoment = moment
        }
      }
    }

    const status = HTTP_STATUS.exec(line)
    if (status?.[1] !== undefined) {
      const code = status[1]
      if (isReportableStatus(Number(code))) {
        statusCounts.set(code, (statusCounts.get(code) ?? 0) + 1)
      }
    }

    if (!isProblemLine(line)) continue

    const pattern = truncate(normalizeLine(line), MAX_PATTERN_LENGTH)
    const existing = clusters.get(pattern)
    if (existing === undefined) {
      clusters.set(pattern, {
        pattern,
        count: 1,
        firstSeen: timestamp,
        lastSeen: timestamp,
        sample: truncate(line.trim(), MAX_SAMPLE_LENGTH),
        firstLine: index + 1,
      })
    } else {
      existing.count += 1
      if (existing.firstSeen === null) existing.firstSeen = timestamp
      if (timestamp !== null) existing.lastSeen = timestamp
    }

    const trimmed = truncate(line.trim(), MAX_SAMPLE_LENGTH)
    const bucket = topErrorCounts.get(trimmed)
    if (bucket === undefined) topErrorCounts.set(trimmed, { count: 1, firstLine: index + 1 })
    else bucket.count += 1
  }

  const errorClusters: ErrorCluster[] = [...clusters.values()]
    .sort((a, b) => b.count - a.count || a.firstLine - b.firstLine)
    .slice(0, CLUSTERS_KEPT)

  const topErrors = [...topErrorCounts.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].firstLine - b[1].firstLine)
    .slice(0, TOP_ERRORS_KEPT)
    .map(([line]) => line)

  const httpStatus: Record<string, number> = {}
  for (const [code, count] of [...statusCounts.entries()].sort((a, b) => b[1] - a[1])) {
    httpStatus[code] = count
  }

  return {
    totalLines,
    scannedBytes: options.scannedBytes,
    truncatedInput: options.truncatedInput,
    errorClusters,
    httpStatus,
    topErrors,
    timeRange: { earliest, latest },
  }
}

/** 摘要渲染成模型可读文本时的边界，供工具层复用。 */
export const SUMMARY_RENDER_LIMITS = {
  CLUSTERS_KEPT,
  TOP_ERRORS_KEPT,
  MAX_PATTERN_LENGTH,
  MAX_SAMPLE_LENGTH,
} as const
