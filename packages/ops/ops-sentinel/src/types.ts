/**
 * ops-sentinel 的公共类型。
 *
 * 本文件只放类型，不含运行时代码。工具的输出 schema 在各自工具文件里声明；
 * 这里放的是工具之间共享、且适配器也参与构造的中间结构。
 */

/** 日志聚类的一条：同一归一化模式的行聚合后的结果。 */
export interface ErrorCluster {
  /** 归一化后的模式文本（时间戳、PID、IP、端口已替换为占位符）。 */
  pattern: string
  /** 该模式在扫描范围内出现的次数。 */
  count: number
  /** 首次出现的时间戳文本；日志行内没有可识别时间时为 null。 */
  firstSeen: string | null
  /** 最后一次出现的时间戳文本；日志行内没有可识别时间时为 null。 */
  lastSeen: string | null
  /** 一条未归一化的原始样本行，供模型判断严重性。 */
  sample: string
  /** 该模式首次出现的 1-based 行号。 */
  firstLine: number
}

/** `ops_read_log` 在 summary 模式下返回的结构化摘要。 */
export interface LogSummary {
  /** 扫描范围内的总行数。 */
  totalLines: number
  /** 实际读入的字节数。 */
  scannedBytes: number
  /** 输入是否因超过 `extractMaxInputBytes` 而只读了尾部。 */
  truncatedInput: boolean
  /** 错误聚类，按出现次数降序。 */
  errorClusters: ErrorCluster[]
  /** HTTP 状态码分布，仅当行内能识别到状态码时出现。 */
  httpStatus: Record<string, number>
  /** 最高频的未归一化错误行，去重后按出现次数降序。 */
  topErrors: string[]
  /** 行内可识别的时间范围。 */
  timeRange: { earliest: string | null; latest: string | null }
}

/** 采集类适配器的统一结果：成功的数据或非致命的告警。 */
export interface AdapterResult<T> {
  /** 采集到的结构化数据；完全无法采集时为 null。 */
  data: T | null
  /** 非致命问题，例如 stub_status 未开启、Redis 密码缺失。 */
  warnings: string[]
}

/** nginx 的一台上游服务器。 */
export interface NginxUpstreamServer {
  /** 上游地址，含端口（如 `127.0.0.1:8080`）。 */
  address: string
  /** 是否标记为 backup。 */
  backup: boolean
  /** 是否已标记 down。 */
  down: boolean
}

/** nginx 的一个 upstream 块。 */
export interface NginxUpstream {
  /** upstream 名称。 */
  name: string
  /** 成员服务器列表。 */
  servers: NginxUpstreamServer[]
}

/** `ops_inspect_nginx` 采集到的配置与状态。 */
export interface NginxInspection {
  /** `nginx -v` 报告的版本字符串。 */
  version: string | null
  /** `worker_processes` 指令的值。 */
  workerProcesses: string | null
  /** `worker_connections` 指令的值（事件块内）。 */
  workerConnections: number | null
  /** 配置中定义的 upstream 块。 */
  upstreams: NginxUpstream[]
  /** 配置中出现的 access_log 路径。 */
  accessLogs: string[]
  /** 配置中出现的 error_log 路径。 */
  errorLogs: string[]
  /** `stub_status` 的输出；未开启时为 null。 */
  stubStatus: NginxStubStatus | null
}

/** `stub_status` 模块输出的连接与请求计数。 */
export interface NginxStubStatus {
  /** 当前活跃连接数。 */
  active: number
  /** 累计接受的连接数。 */
  accepted: number
  /** 累计处理的连接数。 */
  handled: number
  /** 累计请求数。 */
  requests: number
  /** 正在读取请求头的连接数。 */
  reading: number
  /** 正在写响应的连接数。 */
  writing: number
  /** keep-alive 空闲等待的连接数。 */
  waiting: number
}

/** `ops_inspect_redis` 采集到的运行状态。 */
export interface RedisInspection {
  /** Redis 版本。 */
  version: string | null
  /** 运行秒数。 */
  uptimeSeconds: number | null
  /** 当前客户端连接数。 */
  connectedClients: number | null
  /** 已用内存字节数。 */
  usedMemoryBytes: number | null
  /** maxmemory 字节数；未设置上限时为 null。 */
  maxMemoryBytes: number | null
  /** 内存碎片率；无法计算时为 null。 */
  fragmentationRatio: number | null
  /** 命中率，0..1；无读写记录时为 null。 */
  hitRate: number | null
  /** 各 db 的键数量。 */
  keyspace: RediKeyspaceEntry[]
  /** 最近的慢日志条目。 */
  slowlog: RedisSlowlogEntry[]
  /** 持久化状态：`rdb_last_bgsave_status` 等。 */
  persistence: Record<string, string>
}

/** Redis keyspace 的一个 db 条目。 */
export interface RediKeyspaceEntry {
  /** db 编号。 */
  db: number
  /** 键数量。 */
  keys: number
  /** 带过期时间的键数量。 */
  expires: number
}

/** Redis 慢日志的一条记录。 */
export interface RedisSlowlogEntry {
  /** 慢日志 id。 */
  id: number
  /** 执行耗时，微秒。 */
  durationUs: number
  /** 命令摘要，已截断。 */
  command: string
  /** 发生时间，Unix 秒。 */
  timestamp: number
}

/** 巡检发现的一条问题。 */
export interface Finding {
  /** 严重程度。 */
  severity: 'P0' | 'P1' | 'P2' | 'P3'
  /** 一句话标题。 */
  title: string
  /** 证据：来自哪个工具、看到了什么。 */
  evidence: string
  /** 建议的处置方式；本 agent 无执行权限。 */
  suggestion: string
}
