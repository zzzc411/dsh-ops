/**
 * Redis 适配器：把 `redis-cli INFO`、`SLOWLOG GET`、`CONFIG GET` 的输出变成结构化数据。
 *
 * 解析函数全部是纯函数（输入字符串 → 输出对象），不读文件、不跑命令。
 * 设计理由见 `.agents/notes/proposed/architecture/2026-12-03-nginx-redis-only.md`。
 *
 * 适配器只做"采集 + 阈值判断"：它告诉你"碎片率 2.3 偏高"，不告诉你"为什么高"。
 * 密码只经环境变量传给子进程，不进入命令行、不进入任何返回值和错误信息。
 */

import type {
  AdapterResult,
  RedisInspection,
  RedisSlowlogEntry,
  RediKeyspaceEntry,
} from '../types.ts'

/** Redis 适配器的命令执行器：接收 argv 数组与额外环境变量，返回标准输出。 */
export type RedisCommandRunner = (
  argv: readonly string[],
  env: Readonly<Record<string, string>>,
) => Promise<string>

/** 判定"命中率过低 / 碎片率过高"的阈值。 */
export interface RedisThresholds {
  /** 碎片率上限；超过即告警。 */
  fragmentation: number
  /** 命中率下限（0..1）；低于即告警。 */
  hitRate: number
}

/** 慢日志命令摘要的最大长度。 */
const MAX_COMMAND_LENGTH = 200

/**
 * 评估内存碎片率所需的最小已用内存。
 *
 * 低于这个量级时碎片率主要由分配器的固定开销决定，与真实的碎片化无关，
 * 对它的告警会变成每次巡检都出现的噪音。
 */
const MIN_BYTES_FOR_FRAGMENTATION_WARNING = 16 * 1024 * 1024

/** `INFO` 里需要提取的标量字段，键是 INFO 的键名，值是它在 `RedisInspection` 上的落点。 */
const INFO_STRING_FIELDS: Readonly<Record<string, 'version'>> = {
  redis_version: 'version',
}

/** `INFO` 里需要提取的整数字段。 */
const INFO_INTEGER_FIELDS: Readonly<Record<string, keyof RedisInspection>> = {
  uptime_in_seconds: 'uptimeSeconds',
  connected_clients: 'connectedClients',
  used_memory: 'usedMemoryBytes',
  maxmemory: 'maxMemoryBytes',
}

/** `INFO` 里需要提取的浮点字段。 */
const INFO_FLOAT_FIELDS: Readonly<Record<string, keyof RedisInspection>> = {
  mem_fragmentation_ratio: 'fragmentationRatio',
}

/** `INFO` 的 keyspace 段：`db0:keys=1234,expires=12,avg_ttl=0`。 */
const KEYSPACE_LINE = /^db(\d+)\s*:\s*(.+)$/

/** `INFO` 的持久化状态字段：要保留原文（`ok` / `err` / 缺失）。 */
const PERSISTENCE_FIELDS: readonly string[] = [
  'rdb_last_bgsave_status',
  'aof_last_bgrewrite_status',
  'rdb_last_bgsave_time_sec',
  'aof_last_rewrite_time_sec',
  'loading',
]

/** `maxmemory 0` 在 Redis 里表示"不限制"，对外暴露成 null。 */
function maxMemoryOrNull(bytes: number | null): number | null {
  return bytes === null || bytes === 0 ? null : bytes
}

/**
 * 解析 keyspace 行里 `k=v` 的部分。
 * @param body - 冒号之后的文本，例如 `keys=1234,expires=12,avg_ttl=0`。
 * @returns 键值对；格式不对时返回 null。
 */
function parseKeyspaceBody(body: string): { keys: number; expires: number } | null {
  let keys: number | null = null
  let expires = 0
  for (const part of body.split(',')) {
    const [rawKey, rawValue] = part.split('=')
    if (rawKey === undefined || rawValue === undefined) continue
    const value = Number.parseInt(rawValue.trim(), 10)
    if (!Number.isFinite(value)) continue
    if (rawKey.trim() === 'keys') keys = value
    else if (rawKey.trim() === 'expires') expires = value
  }
  return keys === null ? null : { keys, expires }
}

/**
 * 解析 `redis-cli INFO` 的输出。
 *
 * `INFO` 是 `# 段名` 分节、`key:value` 行的格式，行尾可能有 `\r`。未知字段忽略；
 * 值为空或非数字的已知字段按"未知"处理，不写成 0，以免把缺失误报成健康的零值。
 * @param text - `INFO` 的完整输出（默认全部段）。
 * @returns 已识别字段的部分结果；`keyspace`、`persistence`、`hitRate` 总是被填上。
 */
export function parseRedisInfo(text: string): Partial<RedisInspection> {
  const result: Partial<RedisInspection> = {}
  const keyspace: RediKeyspaceEntry[] = []
  const persistence: Record<string, string> = {}
  let hits: number | null = null
  let misses: number | null = null

  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue

    // keyspace 行是 `db0:keys=1,...`，先认它；否则冒号会被切成 `db0` 与 `keys=1,...` 两段。
    const keyspaceMatch = KEYSPACE_LINE.exec(trimmed)
    if (keyspaceMatch !== null) {
      const dbNumber = Number.parseInt(keyspaceMatch[1] ?? '', 10)
      const body = keyspaceMatch[2]
      if (!Number.isFinite(dbNumber) || body === undefined) continue
      const parsed = parseKeyspaceBody(body)
      if (parsed !== null) keyspace.push({ db: dbNumber, keys: parsed.keys, expires: parsed.expires })
      continue
    }

    const colon = trimmed.indexOf(':')
    if (colon <= 0) continue
    const key = trimmed.slice(0, colon)
    const value = trimmed.slice(colon + 1).trim()

    if (key === 'keyspace_hits' || key === 'keyspace_misses') {
      const parsed = Number.parseInt(value, 10)
      if (Number.isFinite(parsed)) {
        if (key === 'keyspace_hits') hits = parsed
        else misses = parsed
      }
      continue
    }

    const stringField = INFO_STRING_FIELDS[key]
    if (stringField !== undefined) {
      if (value.length > 0) result.version = value
      continue
    }

    const integerField = INFO_INTEGER_FIELDS[key]
    if (integerField !== undefined) {
      const parsed = Number.parseInt(value, 10)
      if (Number.isFinite(parsed)) {
        // 整数 0 是有效值（`maxmemory 0` 表示不限制），不能用 `||` 兜底。
        assignNumber(result, integerField, integerField === 'maxMemoryBytes' ? maxMemoryOrNull(parsed) : parsed)
      }
      continue
    }

    const floatField = INFO_FLOAT_FIELDS[key]
    if (floatField !== undefined) {
      const parsed = Number.parseFloat(value)
      assignNumber(result, floatField, Number.isFinite(parsed) ? parsed : null)
      continue
    }

    if (PERSISTENCE_FIELDS.includes(key)) {
      persistence[key] = value
      continue
    }
  }

  keyspace.sort((a, b) => a.db - b.db)
  result.keyspace = keyspace
  result.persistence = persistence
  result.hitRate = hits === null || misses === null ? null : computeHitRate(hits, misses)
  return result
}

/** 把数字字段写进部分结果；`exactOptionalPropertyTypes` 下 null 是显式值。 */
function assignNumber(target: Partial<RedisInspection>, field: keyof RedisInspection, value: number | null): void {
  // 这里的键只来自上面的白名单表，值类型只可能是数值字段。
  ;(target as Record<string, number | null>)[field] = value
}

/**
 * 计算缓存命中率。
 * @param hits - `keyspace_hits`（可能为负数，按 0 处理）。
 * @param misses - `keyspace_misses`（可能为负数，按 0 处理）。
 * @returns 0..1 之间的比率；hits + misses 为 0 时返回 null（没有读写记录，命中率无意义）。
 */
export function computeHitRate(hits: number, misses: number): number | null {
  const safeHits = Number.isFinite(hits) && hits > 0 ? hits : 0
  const safeMisses = Number.isFinite(misses) && misses > 0 ? misses : 0
  const total = safeHits + safeMisses
  if (total === 0) return null
  return safeHits / total
}

/** `SLOWLOG GET` 的条目头：`1) 1) (integer) 14`，以 1-based 索引 + `)` 加空格分隔。 */
const SLOWLOG_ENTRY_HEAD = /^\s*\d+\)\s+1\)\s+\(integer\)\s+(-?\d+)\s*$/

/**
 * 解析 `redis-cli SLOWLOG GET N` 的输出。
 *
 * 每条记录六行，形态为：
 * ```text
 * 1) 1) (integer) 14
 *    2) (integer) 1609459200
 *    3) (integer) 12345
 *    4) 1) "GET"
 *       2) "somekey"
 *    5) "127.0.0.1:6379"
 *    6) "client"
 * ```
 * 命令取第 4 项的第一个字符串参数（只有命令名，不带键名，避免把用户数据带进上下文），
 * 截断到 200 字符。缺字段的记录整条跳过，不产出半条数据。
 * @param text - `SLOWLOG GET` 的原始输出。
 * @returns 慢日志条目，按输出顺序；输入为空或不是慢日志输出时返回空数组。
 */
export function parseRedisSlowlog(text: string): RedisSlowlogEntry[] {
  const lines = text.split('\n').map((line) => line.replace(/\r$/, ''))
  const entries: RedisSlowlogEntry[] = []

  let id: number | null = null
  let timestamp: number | null = null
  let durationUs: number | null = null
  let command: string | null = null
  /** 当前记录里最近一次出现的数组下标；用于区分 `4) 1) "GET"` 与后续的 `2) "somekey"`。 */
  let lastArrayIndex = 0

  const flush = (): void => {
    if (id === null || timestamp === null || durationUs === null || command === null) return
    entries.push({ id, timestamp, durationUs, command })
  }

  for (const line of lines) {
    const head = SLOWLOG_ENTRY_HEAD.exec(line)
    if (head !== null) {
      flush()
      const parsedId = Number.parseInt(head[1] ?? '', 10)
      id = Number.isFinite(parsedId) ? parsedId : null
      timestamp = null
      durationUs = null
      command = null
      lastArrayIndex = 1
      continue
    }
    if (id === null) continue

    // 2) 时间戳、3) 耗时：`<缩进><数组下标>) (integer) <值>`。
    const scalar = /^\s*(\d+)\)\s+\(integer\)\s+(-?\d+)\s*$/.exec(line)
    if (scalar !== null) {
      const index = Number.parseInt(scalar[1] ?? '', 10)
      const value = Number.parseInt(scalar[2] ?? '', 10)
      if (index === 2) timestamp = Number.isFinite(value) ? value : null
      else if (index === 3) durationUs = Number.isFinite(value) ? value : null
      lastArrayIndex = index
      continue
    }

    // 命令数组的首行是 `4) 1) "GET"`，占两个下标；键名 `2) "somekey"` 只有一个下标，
    // 而且元素下标会重新从 1 数起。因此"上一个下标是 3 之后的第一条 bulk string"
    // 才是命令名：读到它之后把 lastArrayIndex 记成 4，后续键名行（previous=2）就被排除。
    const next = /^\s*(\d+)\)/.exec(line)
    const previousArrayIndex = lastArrayIndex
    if (next?.[1] !== undefined) lastArrayIndex = Number.parseInt(next[1], 10)
    if (command !== null) continue
    if (previousArrayIndex !== 3) continue
    // 元素行可能是 `4) 1) "GET"`（一个或两个下标前缀），也可能只有缩进。
    const bulk = /^\s*(?:\d+\)\s+)*(?:"((?:[^"\\]|\\.)*)"|(.*?))\s*$/.exec(line)
    const matched = bulk?.[1] ?? bulk?.[2]
    if (matched === undefined || matched.length === 0) continue
    command = truncateCommand(unquoteEscape(matched))
    lastArrayIndex = 4
  }
  flush()

  return entries
}

/** 按字符截断命令名，不切断代理对。 */
function truncateCommand(command: string): string {
  if (command.length <= MAX_COMMAND_LENGTH) return command
  let cut = MAX_COMMAND_LENGTH
  const previous = command.charCodeAt(cut - 1)
  const current = command.charCodeAt(cut)
  if (previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff) cut -= 1
  return command.slice(0, cut)
}

/** 还原 redis-cli 在引号里做的转义（`\"`、`\\`、`\n` 等），只处理反斜杠序列。 */
function unquoteEscape(value: string): string {
  if (!value.includes('\\')) return value
  return value.replace(/\\(.)/g, (_match, char: string) => {
    if (char === 'n') return '\n'
    if (char === 'r') return '\r'
    if (char === 't') return '\t'
    return char
  })
}

/**
 * 按阈值生成告警文本。
 *
 * 只判断能判断的项：碎片率与命中率未知（null）时不产出告警，避免"采集失败"被报成"指标异常"。
 * @param data - {@link parseRedisInfo} 的结果。
 * @param thresholds - 碎片率上限与命中率下限。
 * @returns 人类可读的告警行；没有问题时空数组。
 */
export function evaluateRedisWarnings(
  data: Partial<RedisInspection>,
  thresholds: RedisThresholds,
): string[] {
  const warnings: string[] = []

  const fragmentation = data.fragmentationRatio ?? null
  const used = data.usedMemoryBytes ?? 0
  // 碎片率在小数据量下没有意义：只存几 MB 时分配器开销就能把比值推到 10 以上，
  // 此时建议重启或调分配器都是误导。低于下限不告警，读数仍保留在字段里。
  if (fragmentation !== null && fragmentation > thresholds.fragmentation
    && used >= MIN_BYTES_FOR_FRAGMENTATION_WARNING) {
    warnings.push(
      `内存碎片率 ${fragmentation.toFixed(2)} 超过阈值 ${thresholds.fragmentation}，`
      + `已用 ${used} 字节，实际占用更高；建议人工评估重启或调整分配器。`,
    )
  }

  const hitRate = data.hitRate ?? null
  if (hitRate !== null && hitRate < thresholds.hitRate) {
    warnings.push(
      `缓存命中率 ${(hitRate * 100).toFixed(1)}% 低于阈值 ${(thresholds.hitRate * 100).toFixed(1)}%，`
      + '可能存在键过期过快、缓存击穿或访问模式变化。',
    )
  }

  const persistence = data.persistence ?? {}
  for (const field of ['rdb_last_bgsave_status', 'aof_last_bgrewrite_status'] as const) {
    const status = persistence[field]
    if (status !== undefined && status !== 'ok') {
      warnings.push(`持久化状态异常：${field} = ${status}。`)
    }
  }

  return warnings
}

/**
 * 采集 Redis 的运行状态。
 *
 * 四条命令各自独立：单条失败只追加 warning。密码通过 `REDISCLI_AUTH` 环境变量传入
 * （这是 redis-cli 官方支持的取值方式），因此密码不会出现在命令行参数里。
 * @param runner - 命令执行器，接收 argv 与额外环境变量。
 * @param options - `password` 为 null 表示无密码；`thresholds` 用于生成告警；`slowlogCount` 限制条数。
 * @returns 采集结果；四条命令全部失败时 `data` 为 null。
 */
export async function inspectRedis(
  runner: RedisCommandRunner,
  options: {
    password?: string | null
    thresholds?: RedisThresholds
    slowlogCount?: number
    host?: string
    port?: number
  } = {},
): Promise<AdapterResult<RedisInspection>> {
  const warnings: string[] = []
  const env: Record<string, string> = {}
  // 密码只进环境变量，不进 argv、不进日志。
  if (typeof options.password === 'string' && options.password.length > 0) {
    env.REDISCLI_AUTH = options.password
  }
  const common: string[] = ['-h', options.host ?? '127.0.0.1', '-p', String(options.port ?? 6379)]
  const thresholds: RedisThresholds = options.thresholds ?? { fragmentation: 1.5, hitRate: 0.8 }
  const slowlogCount = Math.min(Math.max(Math.trunc(options.slowlogCount ?? 10), 1), 128)

  const data: RedisInspection = {
    version: null,
    uptimeSeconds: null,
    connectedClients: null,
    usedMemoryBytes: null,
    maxMemoryBytes: null,
    fragmentationRatio: null,
    hitRate: null,
    keyspace: [],
    slowlog: [],
    persistence: {},
  }
  let succeeded = false

  try {
    const info = parseRedisInfo(await runner(['redis-cli', ...common, 'INFO'], env))
    Object.assign(data, info)
    succeeded = true
  } catch (error) {
    warnings.push(`执行 \`redis-cli INFO\` 失败：${describeRedisError(error)}`)
  }

  try {
    data.slowlog = parseRedisSlowlog(await runner(['redis-cli', ...common, 'SLOWLOG', 'GET', String(slowlogCount)], env))
    succeeded = true
  } catch (error) {
    warnings.push(`执行 \`redis-cli SLOWLOG GET\` 失败：${describeRedisError(error)}`)
  }

  try {
    const maxMemoryText = await runner(['redis-cli', ...common, 'CONFIG', 'GET', 'maxmemory'], env)
    // CONFIG GET 的回复是两行：`maxmemory` 与值。
    const rawValue = maxMemoryText.split('\n').map((line) => line.trim()).reverse()[1]
    if (rawValue !== undefined) {
      const parsed = Number.parseInt(rawValue, 10)
      if (Number.isFinite(parsed)) data.maxMemoryBytes = maxMemoryOrNull(parsed)
    }
    succeeded = true
  } catch (error) {
    // CONFIG 在部分托管实例上被禁用（例如阿里云 Redis 的部分版本），不是致命错误。
    warnings.push(`执行 \`redis-cli CONFIG GET maxmemory\` 失败，内存上限缺失：${describeRedisError(error)}`)
  }

  if (data.maxMemoryBytes === null && warnings.length === 0) {
    warnings.push('Redis 未设置 maxmemory 上限，内存可能被占满后触发 OOM。')
  }
  if (data.hitRate === null && succeeded) {
    warnings.push('未取得 keyspace_hits / keyspace_misses，命中率无法计算。')
  }
  warnings.push(...evaluateRedisWarnings(data, thresholds))

  return { data: succeeded ? data : null, warnings }
}

/** 把任意异常渲染成一行可读文本，不暴露可能含密码的命令行。 */
export function describeRedisError(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return '未知错误'
}
