import { afterEach, describe, expect, it } from 'vitest'
import {
  inspectNginx,
  parseNginxConfig,
  parseNginxVersion,
  parseStubStatus,
} from '../src/adapters/nginx.ts'
import {
  computeHitRate,
  evaluateRedisWarnings,
  parseRedisInfo,
  parseRedisSlowlog,
} from '../src/adapters/redis.ts'
import { hasRedisPasswordFromEnv, redisPasswordFromEnv } from '../src/adapters/credentials.ts'

/** 一份接近真实的 `nginx -T` 输出：主配置 + include 进来的站点配置。 */
const NGINX_T = `# configuration file /etc/nginx/nginx.conf:
worker_processes auto;
error_log /var/log/nginx/error.log warn;
pid /run/nginx.pid;

events {
    worker_connections 1024;
}

http {
    access_log /var/log/nginx/access.log combined;

    upstream api_cluster {
        server 127.0.0.1:8080 weight=5;
        server 127.0.0.1:8081 backup;
        server 127.0.0.1:8082 down;
    }

    upstream static_pool {
        server unix:/run/static.sock;
    }

    include /etc/nginx/conf.d/*.conf;
}

# configuration file /etc/nginx/conf.d/site.conf:
server {
    listen 80;
    access_log /var/log/nginx/site.access.log main buffer=32k;
    error_log /var/log/nginx/site.error.log;
    location / {
        proxy_pass http://api_cluster;
    }
}
`

describe('parseNginxConfig', () => {
  it('解析 worker 指令、upstream、日志路径', () => {
    const config = parseNginxConfig(NGINX_T)
    expect(config.workerProcesses).toBe('auto')
    expect(config.workerConnections).toBe(1024)
    expect(config.accessLogs).toEqual([
      '/var/log/nginx/access.log',
      '/var/log/nginx/site.access.log',
    ])
    expect(config.errorLogs).toEqual([
      '/var/log/nginx/error.log',
      '/var/log/nginx/site.error.log',
    ])
    expect(config.upstreams.map((upstream) => upstream.name)).toEqual(['api_cluster', 'static_pool'])
  })

  it('识别 upstream 成员的 backup 与 down 标记', () => {
    const config = parseNginxConfig(NGINX_T)
    const [cluster] = config.upstreams
    expect(cluster?.servers).toEqual([
      { address: '127.0.0.1:8080', backup: false, down: false },
      { address: '127.0.0.1:8081', backup: true, down: false },
      { address: '127.0.0.1:8082', backup: false, down: true },
    ])
    expect(cluster?.servers[0]?.address).toBe('127.0.0.1:8080')
    expect(cluster?.servers[1]?.backup).toBe(true)
    expect(cluster?.servers[2]?.down).toBe(true)
  })

  it('保留 unix socket 形态的上游地址', () => {
    const config = parseNginxConfig(NGINX_T)
    expect(config.upstreams[1]?.servers[0]?.address).toBe('unix:/run/static.sock')
  })

  it('多个 upstream 各自独立，不会串成员', () => {
    const config = parseNginxConfig(NGINX_T)
    expect(config.upstreams[0]?.servers).toHaveLength(3)
    expect(config.upstreams[1]?.servers).toHaveLength(1)
  })

  it('取最后一次出现的指令值（后加载覆盖前面的）', () => {
    const config = parseNginxConfig('worker_processes 2;\n# configuration file b.conf:\nworker_processes 4;')
    expect(config.workerProcesses).toBe('4')
  })

  it('缺失的指令回落为 null 与空数组', () => {
    const config = parseNginxConfig('http { server { listen 80; } }')
    expect(config.workerProcesses).toBeNull()
    expect(config.workerConnections).toBeNull()
    expect(config.upstreams).toEqual([])
    expect(config.accessLogs).toEqual([])
    expect(config.errorLogs).toEqual([])
  })

  it('access_log off 不计入路径', () => {
    const config = parseNginxConfig('access_log off; error_log off;')
    expect(config.accessLogs).toEqual([])
    expect(config.errorLogs).toEqual([])
  })

  it('同一路径只出现一次', () => {
    const config = parseNginxConfig('access_log /var/log/nginx/a.log;\naccess_log /var/log/nginx/a.log;')
    expect(config.accessLogs).toEqual(['/var/log/nginx/a.log'])
  })

  it('输入为空时返回空摘要，不抛错', () => {
    expect(parseNginxConfig('')).toEqual({
      workerProcesses: null,
      workerConnections: null,
      upstreams: [],
      accessLogs: [],
      errorLogs: [],
    })
  })
})

describe('parseStubStatus', () => {
  const STATUS = `Active connections: 291
server accepts handled requests
 16630948 16630948 31070465
Reading: 6 Writing: 179 Waiting: 106
`

  it('解析连接与请求计数', () => {
    expect(parseStubStatus(STATUS)).toEqual({
      active: 291,
      accepted: 16630948,
      handled: 16630948,
      requests: 31070465,
      reading: 6,
      writing: 179,
      waiting: 106,
    })
  })

  it('容忍 CRLF 与多余空白', () => {
    expect(parseStubStatus(STATUS.replace(/\n/g, '\r\n'))?.active).toBe(291)
    expect(parseStubStatus('Active connections: 0\nserver accepts handled requests\n 0 0 0\nReading: 0 Writing: 0 Waiting: 0')?.waiting)
      .toBe(0)
  })

  it('全部为 0 时返回 0 而不是 null', () => {
    const parsed = parseStubStatus(
      'Active connections: 0\nserver accepts handled requests\n 0 0 0\nReading: 0 Writing: 0 Waiting: 0\n',
    )
    expect(parsed).not.toBeNull()
    expect(parsed?.active).toBe(0)
  })

  it('stub_status 未开启时返回 null', () => {
    expect(parseStubStatus('')).toBeNull()
    expect(parseStubStatus('<html><body><h1>404 Not Found</h1></body></html>')).toBeNull()
  })

  it('缺少任意一段时返回 null', () => {
    expect(parseStubStatus('Active connections: 291\nReading: 6 Writing: 179 Waiting: 106')).toBeNull()
    expect(parseStubStatus('Active connections: 291\nserver accepts handled requests\n 1 1 1')).toBeNull()
  })
})

describe('parseNginxVersion', () => {
  it('从 nginx -v 输出取版本', () => {
    expect(parseNginxVersion('nginx version: nginx/1.24.0')).toBe('1.24.0')
  })

  it('去掉发行版前缀', () => {
    expect(parseNginxVersion('nginx version: openresty/1.21.4.1')).toBe('1.21.4.1')
  })

  it('兼容 nginx -V 的多行输出', () => {
    expect(
      parseNginxVersion('nginx version: nginx/1.25.3\nbuilt by gcc 13.2.0\nconfigure arguments: --with-http_stub_status_module'),
    ).toBe('1.25.3')
  })

  it('裸版本号也能识别', () => {
    expect(parseNginxVersion('1.24.0')).toBe('1.24.0')
  })

  it('不是版本输出时返回 null', () => {
    expect(parseNginxVersion('nginx: [emerg] unknown directive')).toBeNull()
    expect(parseNginxVersion('')).toBeNull()
  })
})

describe('inspectNginx', () => {
  it('合并版本、配置与 stub_status', async () => {
    const result = await inspectNginx(
      async (argv) => {
        if (argv[0] === 'nginx' && argv[1] === '-v') return 'nginx version: nginx/1.24.0'
        if (argv[0] === 'nginx') return NGINX_T
        return 'Active connections: 1\nserver accepts handled requests\n 2 2 3\nReading: 0 Writing: 1 Waiting: 0'
      },
      { stubStatusUrl: 'http://127.0.0.1/nginx_status' },
    )
    expect(result.data?.version).toBe('1.24.0')
    expect(result.data?.workerConnections).toBe(1024)
    expect(result.data?.stubStatus?.requests).toBe(3)
    expect(result.warnings).toEqual([])
  })

  it('stub_status 未开启时返回 warning 而不是抛错', async () => {
    const result = await inspectNginx(
      async (argv) => (argv[0] === 'nginx' && argv[1] === '-v' ? 'nginx version: nginx/1.24.0' : NGINX_T),
      { stubStatusUrl: 'http://127.0.0.1/nginx_status' },
    )
    expect(result.data?.stubStatus).toBeNull()
    expect(result.warnings.join('\n')).toContain('stub_status')
  })

  it('命令失败折叠成 warning', async () => {
    const result = await inspectNginx(async () => {
      throw new Error('spawn nginx ENOENT')
    })
    expect(result.data).toBeNull()
    // 版本与配置两条命令失败，加上未配置 stub_status 地址的一条提示。
    expect(result.warnings).toHaveLength(3)
    expect(result.warnings.filter((warning) => warning.includes('ENOENT'))).toHaveLength(2)
    expect(result.warnings.some((warning) => warning.includes('stub_status'))).toBe(true)
  })

  it('全部成员 down 的上游给出告警', async () => {
    const result = await inspectNginx(async () => 'upstream dead_pool {\n server 127.0.0.1:9000 down;\n server 127.0.0.1:9001 down;\n}')
    expect(result.warnings.some((warning) => warning.includes('dead_pool'))).toBe(true)
  })
})

/** 一份接近真实的 `redis-cli INFO` 输出（含 CRLF 与 keyspace 段）。 */
const REDIS_INFO = [
  '# Server',
  'redis_version:7.2.4',
  'uptime_in_seconds:86400',
  'tcp_port:6379',
  '',
  '# Clients',
  'connected_clients:12',
  '',
  '# Memory',
  'used_memory:104857600',
  'maxmemory:0',
  'mem_fragmentation_ratio:2.34',
  '',
  '# Persistence',
  'loading:0',
  'rdb_last_bgsave_status:ok',
  'aof_last_bgrewrite_status:err',
  '',
  '# Stats',
  'keyspace_hits:900',
  'keyspace_misses:100',
  '',
  '# Keyspace',
  'db0:keys=1234,expires=12,avg_ttl=0',
  'db1:keys=7,expires=0,avg_ttl=0',
  '',
].join('\r\n')

describe('parseRedisInfo', () => {
  it('解析标量字段', () => {
    const data = parseRedisInfo(REDIS_INFO)
    expect(data.version).toBe('7.2.4')
    expect(data.uptimeSeconds).toBe(86400)
    expect(data.connectedClients).toBe(12)
    expect(data.usedMemoryBytes).toBe(104857600)
    expect(data.fragmentationRatio).toBe(2.34)
  })

  it('maxmemory 为 0 表示无上限，暴露成 null', () => {
    expect(parseRedisInfo(REDIS_INFO).maxMemoryBytes).toBeNull()
    expect(parseRedisInfo('maxmemory:1073741824').maxMemoryBytes).toBe(1073741824)
  })

  it('解析 keyspace 的多个 db', () => {
    expect(parseRedisInfo(REDIS_INFO).keyspace).toEqual([
      { db: 0, keys: 1234, expires: 12 },
      { db: 1, keys: 7, expires: 0 },
    ])
  })

  it('保留持久化状态原文', () => {
    expect(parseRedisInfo(REDIS_INFO).persistence).toMatchObject({
      rdb_last_bgsave_status: 'ok',
      aof_last_bgrewrite_status: 'err',
      loading: '0',
    })
  })

  it('同时给出命中率', () => {
    expect(parseRedisInfo(REDIS_INFO).hitRate).toBeCloseTo(0.9, 10)
  })

  it('值为 0 的整数字段保持 0，不被当作缺失', () => {
    const data = parseRedisInfo('connected_clients:0\nuptime_in_seconds:0')
    expect(data.connectedClients).toBe(0)
    expect(data.uptimeSeconds).toBe(0)
  })

  it('缺失字段不写进结果', () => {
    const data = parseRedisInfo('# Server\nredis_version:7.2.4\n')
    expect(data.connectedClients).toBeUndefined()
    expect(data.hitRate).toBeNull()
    expect(data.keyspace).toEqual([])
  })

  it('无 keyspace 段时返回空数组', () => {
    expect(parseRedisInfo('redis_version:6.0.0').keyspace).toEqual([])
  })

  it('输入为空时不抛错', () => {
    const data = parseRedisInfo('')
    expect(data.version).toBeUndefined()
    expect(data.keyspace).toEqual([])
    expect(data.hitRate).toBeNull()
  })
})

describe('computeHitRate', () => {
  it('常规计算', () => {
    expect(computeHitRate(900, 100)).toBeCloseTo(0.9, 10)
    expect(computeHitRate(1, 0)).toBe(1)
    expect(computeHitRate(0, 5)).toBe(0)
  })

  it('0/0 返回 null', () => {
    expect(computeHitRate(0, 0)).toBeNull()
  })

  it('负数按 0 处理', () => {
    expect(computeHitRate(-3, 0)).toBeNull()
    expect(computeHitRate(-3, 3)).toBe(0)
  })
})

/** 两条慢日志记录，第二条带一个很长的命令名与额外的参数。 */
const SLOWLOG = `1) 1) (integer) 14
   2) (integer) 1609459200
   3) (integer) 12345
   4) 1) "GET"
      2) "somekey"
   5) "127.0.0.1:6379"
   6) "client"
2) 1) (integer) 13
   2) (integer) 1609459100
   3) (integer) 99000
   4) 1) "${'X'.repeat(300)}"
      2) "anotherkey"
   5) "127.0.0.1:6379"
   6) "client"
`

describe('parseRedisSlowlog', () => {
  it('解析多条记录', () => {
    const entries = parseRedisSlowlog(SLOWLOG)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toEqual({ id: 14, timestamp: 1609459200, durationUs: 12345, command: 'GET' })
    expect(entries[1]?.id).toBe(13)
    expect(entries[1]?.durationUs).toBe(99000)
  })

  it('命令摘要截断到 200 字符', () => {
    const entries = parseRedisSlowlog(SLOWLOG)
    expect(entries[1]?.command).toHaveLength(200)
    expect(entries[1]?.command).not.toContain('anotherkey')
  })

  it('只取命令名，不带键名', () => {
    expect(parseRedisSlowlog(SLOWLOG)[0]?.command).toBe('GET')
  })

  it('空输出返回空数组', () => {
    expect(parseRedisSlowlog('')).toEqual([])
    expect(parseRedisSlowlog('(empty array)\n')).toEqual([])
  })

  it('字段不全的记录被跳过', () => {
    const partial = SLOWLOG.split('2) 1) (integer) 13')[0] ?? ''
    expect(parseRedisSlowlog(`${partial}2) 1) (integer) 13\n   2) (integer) 1609459100\n`)).toHaveLength(1)
  })

  it('单条记录也能解析', () => {
    const entries = parseRedisSlowlog(SLOWLOG.split('2) 1) (integer) 13')[0] ?? '')
    expect(entries).toHaveLength(1)
    expect(entries[0]?.id).toBe(14)
  })
})

describe('evaluateRedisWarnings', () => {
  const THRESHOLDS = { fragmentation: 2, hitRate: 0.8 }
  /** 超过碎片率告警下限的已用内存，让碎片率评估生效。 */
  const ENOUGH_MEMORY = 64 * 1024 * 1024

  it('碎片率超过阈值时告警', () => {
    const warnings = evaluateRedisWarnings(
      { fragmentationRatio: 2.34, hitRate: 0.99, usedMemoryBytes: ENOUGH_MEMORY },
      THRESHOLDS,
    )
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('碎片率')
    expect(warnings[0]).toContain('2.34')
  })

  // 小数据量下碎片率由分配器固定开销主导，对它的告警会变成每次巡检都出现的噪音。
  it('已用内存低于下限时，高碎片率不告警', () => {
    const warnings = evaluateRedisWarnings(
      { fragmentationRatio: 14.34, hitRate: 0.99, usedMemoryBytes: 1024 * 1024 },
      THRESHOLDS,
    )
    expect(warnings).toEqual([])
  })

  it('已用内存恰好达到下限时，高碎片率照常告警', () => {
    const warnings = evaluateRedisWarnings(
      { fragmentationRatio: 3, hitRate: 0.99, usedMemoryBytes: 16 * 1024 * 1024 },
      THRESHOLDS,
    )
    expect(warnings).toHaveLength(1)
  })

  it('碎片率被抑制时，命中率问题仍然告警', () => {
    const warnings = evaluateRedisWarnings(
      { fragmentationRatio: 14.34, hitRate: 0.1, usedMemoryBytes: 1024 },
      THRESHOLDS,
    )
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('命中率')
  })

  it('命中率低于阈值时告警', () => {
    const warnings = evaluateRedisWarnings({ fragmentationRatio: 1.1, hitRate: 0.55 }, THRESHOLDS)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('命中率')
    expect(warnings[0]).toContain('55.0%')
  })

  it('两项都超阈值时给出两条告警', () => {
    expect(evaluateRedisWarnings(
      { fragmentationRatio: 3, hitRate: 0.1, usedMemoryBytes: ENOUGH_MEMORY },
      THRESHOLDS,
    )).toHaveLength(2)
  })

  it('指标健康时没有告警', () => {
    expect(evaluateRedisWarnings({ fragmentationRatio: 1.2, hitRate: 0.95 }, THRESHOLDS)).toEqual([])
  })

  it('恰好等于阈值不告警（严格大于 / 严格小于）', () => {
    expect(evaluateRedisWarnings(
      { fragmentationRatio: 2, hitRate: 0.8, usedMemoryBytes: ENOUGH_MEMORY },
      THRESHOLDS,
    )).toEqual([])
  })

  it('指标未知时不告警，避免把采集失败报成异常', () => {
    expect(evaluateRedisWarnings({}, THRESHOLDS)).toEqual([])
    expect(evaluateRedisWarnings({ fragmentationRatio: null, hitRate: null }, THRESHOLDS)).toEqual([])
  })

  it('持久化状态非 ok 时告警', () => {
    const warnings = evaluateRedisWarnings(
      { fragmentationRatio: 1, hitRate: 1, persistence: { rdb_last_bgsave_status: 'err' } },
      THRESHOLDS,
    )
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('rdb_last_bgsave_status')
  })
})

describe('redisPasswordFromEnv', () => {
  const VAR = 'OPS_TEST_REDIS_PASSWORD'

  afterEach(() => {
    delete process.env[VAR]
  })

  it('从环境变量读取密码', () => {
    process.env[VAR] = 's3cr3t-value'
    expect(redisPasswordFromEnv(VAR)).toBe('s3cr3t-value')
    expect(hasRedisPasswordFromEnv(VAR)).toBe(true)
  })

  it('变量未设置时返回 null', () => {
    expect(redisPasswordFromEnv(VAR)).toBeNull()
    expect(hasRedisPasswordFromEnv(VAR)).toBe(false)
  })

  it('空白值视为未设置', () => {
    process.env[VAR] = '   '
    expect(redisPasswordFromEnv(VAR)).toBeNull()
  })

  it('空变量名返回 null', () => {
    expect(redisPasswordFromEnv('')).toBeNull()
  })

  it('返回值只含密码本身，不带变量名或其它上下文', () => {
    process.env[VAR] = 's3cr3t-value'
    expect(redisPasswordFromEnv(VAR)).toBe('s3cr3t-value')
    expect(redisPasswordFromEnv(VAR)).not.toContain(VAR)
  })
})
