// @ts-nocheck
/**
 * 运维监控主页面：模块卡片列表 + 选中模块的详情页。
 *
 * 设计取向：这是给运维在压力下看的屏。核心问题是"哪个模块在跑、哪个停了"，
 * 所以每张卡左侧有一条状态轨（signature）承载这个判断，其余保持安静。
 *
 * 颜色全部取自 DSH 宿主主题 token（--dsw-alias-*），跟着明暗主题走；
 * 只有状态色用宿主的状态语义 token，不硬编码。
 *
 * 等宽体只用于运维数据：cron、工具名、时间戳 —— 它们是仪器读数，不是正文。
 */
import { useState, useSyncExternalStore } from 'react'
import type { ConfigStore, ModuleConfig } from './config-store.ts'

/** 从注册处注入的数据。 */
export interface OpsMonitorProps {
  store: ConfigStore
  allTools: string[]
  note: string
  /** 插件页配置入口传入的视图；侧边栏整页不带这个字段。 */
  view?: 'summary' | 'page'
}

/** 等宽字体栈：运维读数专用。 */
const MONO = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace'

/**
 * 巡检健康度。
 *
 * - `live`：启用且有过巡检记录 —— 绿
 * - `stale`：启用但没跑过 —— 琥珀，这是真正需要人看一眼的状态
 * - `off`：停用 —— 灰
 */
type Health = 'live' | 'stale' | 'off'

/**
 * 从模块状态推出健康度。
 * @param m - 模块配置。
 * @returns 健康度。
 */
function healthOf(m: ModuleConfig): Health {
  if (!m.enabled) return 'off'
  return m.lastPatrol === '—' ? 'stale' : 'live'
}

/** 健康度对应的状态色 token。 */
const HEALTH_COLOR: Record<Health, string> = {
  live: 'var(--dsw-alias-state-success-primary, #2e7d32)',
  stale: 'var(--dsw-alias-state-warn-primary, #b26a00)',
  off: 'var(--dsw-alias-state-idle-primary, #8a8a8a)',
}

/** 健康度的一句话说明。 */
const HEALTH_LABEL: Record<Health, string> = {
  live: '巡检中',
  stale: '待首次巡检',
  off: '已停用',
}

/** 工具按职责分组，避免 13 个开关平铺成一堵墙。 */
const TOOL_GROUPS: readonly { label: string; tools: readonly string[] }[] = [
  { label: '中间件', tools: ['ops_inspect_nginx', 'ops_inspect_redis'] },
  { label: '系统', tools: ['ops_inspect_disk', 'ops_inspect_process', 'ops_inspect_service', 'ops_inspect_cert'] },
  { label: '日志与链路', tools: ['ops_read_log', 'ops_agent_traces'] },
  { label: '知识库', tools: ['ops_recall', 'ops_record_lesson'] },
  { label: '产出与调度', tools: ['ops_report', 'ops_schedule'] },
  { label: '执行', tools: ['bash'] },
]

/** 卡片列表页。 */
function CardList({ modules, onSelect }: { modules: ModuleConfig[]; onSelect: (id: string) => void }) {
  return (
    <div style={{
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
      gap: 14,
    }}>
      {modules.map(m => {
        const health = healthOf(m)
        return (
          <button
            key={m.id}
            type="button"
            onClick={() => onSelect(m.id)}
            style={{
              position: 'relative',
              textAlign: 'left',
              padding: '16px 18px 16px 22px',
              // 宿主的 border-l1 近乎全透明（#0000000a），用它当卡片描边等于没有边框。
              // 这里用文字色的低透明度，深浅主题都能读出来。
              border: '1px solid color-mix(in srgb, var(--dsw-alias-label-primary, #333) 14%, transparent)',
              borderRadius: 10,
              background: 'var(--dsw-alias-bg-layer-1, transparent)',
              color: 'var(--dsw-alias-label-primary, inherit)',
              cursor: 'pointer',
              overflow: 'hidden',
            }}
          >
            {/* 状态轨：这张卡唯一用力的地方。 */}
            <span aria-hidden style={{
              position: 'absolute', left: 0, top: 0, bottom: 0, width: 3,
              background: HEALTH_COLOR[health],
            }} />

            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
              <strong style={{ fontSize: 15 }}>{m.title}</strong>
              <span style={{
                fontSize: 11,
                color: HEALTH_COLOR[health],
                whiteSpace: 'nowrap',
              }}>{HEALTH_LABEL[health]}</span>
            </div>

            <div style={{
              marginTop: 10,
              display: 'grid',
              gridTemplateColumns: 'auto 1fr',
              columnGap: 10,
              rowGap: 5,
              fontSize: 12,
              color: 'var(--dsw-alias-label-secondary, #666)',
            }}>
              <span>工具</span>
              <span style={{ fontFamily: MONO }}>{m.tools.length} 项</span>
              <span>定时</span>
              <span style={{ fontFamily: MONO }}>{m.schedule.enabled ? m.schedule.cron : '未启用'}</span>
              <span>上次</span>
              <span style={{ fontFamily: MONO }}>{m.lastPatrol}</span>
            </div>
          </button>
        )
      })}
    </div>
  )
}

/** 一个开关键。 */
function Toggle({ label, hint, checked, onChange }: {
  label: string
  hint?: string
  checked: boolean
  onChange: () => void
}) {
  return (
    <label style={{
      display: 'flex', alignItems: 'flex-start', gap: 10,
      padding: '10px 0', cursor: 'pointer',
    }}>
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        style={{ marginTop: 2, flexShrink: 0 }}
      />
      <span>
        <span style={{ display: 'block', fontSize: 13 }}>{label}</span>
        {hint !== undefined && (
          <span style={{
            display: 'block', fontSize: 11, marginTop: 2,
            color: 'var(--dsw-alias-label-secondary, #666)',
          }}>{hint}</span>
        )}
      </span>
    </label>
  )
}

/** 详情页。 */
function Detail({
  module: mod, actions, onBack,
}: {
  module: ModuleConfig
  actions: ConfigStore['actions']
  onBack: () => void
}) {
  const health = healthOf(mod)
  return (
    <div style={{ maxWidth: 720 }}>
      <button
        type="button"
        onClick={onBack}
        style={{
          marginBottom: 18, padding: '4px 10px', cursor: 'pointer',
          background: 'transparent', color: 'var(--dsw-alias-label-secondary, #666)',
          border: '1px solid color-mix(in srgb, var(--dsw-alias-label-primary, #333) 22%, transparent)', borderRadius: 6, fontSize: 12,
        }}
      >← 返回</button>

      <header style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 4 }}>
        <h2 style={{ fontSize: 19, margin: 0 }}>{mod.title}</h2>
        <span style={{ fontSize: 12, color: HEALTH_COLOR[health] }}>{HEALTH_LABEL[health]}</span>
      </header>
      <p style={{
        margin: '0 0 22px', fontSize: 12, fontFamily: MONO,
        color: 'var(--dsw-alias-label-secondary, #666)',
      }}>
        上次巡检 {mod.lastPatrol}
      </p>

      <section style={{
        borderTop: '1px solid color-mix(in srgb, var(--dsw-alias-label-primary, #333) 12%, transparent)',
        paddingTop: 6,
      }}>
        <Toggle
          label="启用此模块"
          hint="停用后该模块不再参与巡检与定时任务"
          checked={mod.enabled}
          onChange={() => actions.toggleModule(mod.id)}
        />
        <Toggle
          label="开放 shell 能力"
          hint="默认只读；开放后模型可在该模块调用 bash"
          checked={mod.allowShell}
          onChange={() => actions.toggleShell(mod.id)}
        />
        <Toggle
          label="定时巡检"
          hint={mod.schedule.enabled ? `按 cron 表达式自动运行` : '仅手动触发'}
          checked={mod.schedule.enabled}
          onChange={() => actions.toggleSchedule(mod.id)}
        />
      </section>

      <section style={{
        borderTop: '1px solid color-mix(in srgb, var(--dsw-alias-label-primary, #333) 12%, transparent)',
        marginTop: 8, paddingTop: 16,
      }}>
        <div style={{
          fontSize: 11, letterSpacing: '.04em',
          color: 'var(--dsw-alias-label-secondary, #666)', marginBottom: 8,
        }}>定时表达式</div>
        <input
          type="text"
          value={mod.schedule.cron}
          onChange={e => actions.setCron(mod.id, e.target.value)}
          spellCheck={false}
          style={{
            width: 200, padding: '7px 10px',
            background: 'var(--dsw-alias-bg-base, transparent)',
            color: 'var(--dsw-alias-label-primary, inherit)',
            border: '1px solid color-mix(in srgb, var(--dsw-alias-label-primary, #333) 22%, transparent)',
            borderRadius: 6, fontFamily: MONO, fontSize: 13,
          }}
        />
        <span style={{
          marginLeft: 10, fontSize: 11,
          color: 'var(--dsw-alias-label-secondary, #666)',
        }}>分 时 日 月 周</span>
      </section>

      <section style={{
        borderTop: '1px solid color-mix(in srgb, var(--dsw-alias-label-primary, #333) 12%, transparent)',
        marginTop: 16, paddingTop: 16,
      }}>
        <div style={{
          fontSize: 11, letterSpacing: '.04em',
          color: 'var(--dsw-alias-label-secondary, #666)', marginBottom: 12,
        }}>可用工具</div>
        <div style={{ display: 'grid', gap: 10 }}>
          {TOOL_GROUPS.map(group => (
            <div key={group.label} style={{
              display: 'grid', gridTemplateColumns: '88px 1fr', gap: 12, alignItems: 'start',
            }}>
              <div style={{
                fontSize: 11, paddingTop: 5,
                color: 'var(--dsw-alias-label-secondary, #666)',
              }}>{group.label}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {group.tools.map(tool => {
                  const on = mod.tools.includes(tool)
                  return (
                    <button
                      key={tool}
                      type="button"
                      onClick={() => actions.toggleTool(mod.id, tool)}
                      aria-pressed={on}
                      style={{
                        padding: '5px 9px',
                        fontFamily: MONO, fontSize: 11,
                        cursor: 'pointer',
                        borderRadius: 5,
                        // 选中态用实心反色：宿主没有可用的强调色（brand 就是文字色），
                        // 所以对比靠"填充 vs 描边"表达，而不是靠色相。
                        border: '1px solid var(--dsw-alias-label-primary, #333)',
                        background: on
                          ? 'var(--dsw-alias-label-primary, #333)'
                          : 'transparent',
                        color: on
                          ? 'var(--dsw-alias-bg-base, #fff)'
                          : 'var(--dsw-alias-label-secondary, #666)',
                        fontWeight: on ? 600 : 400,
                      }}
                    >{tool.replace(/^ops_/, '')}</button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </section>

      <button
        type="button"
        onClick={() => actions.activate(mod.id)}
        style={{
          marginTop: 24, padding: '9px 18px', cursor: 'pointer', fontSize: 13,
          borderRadius: 7, fontWeight: 600,
          border: '1px solid var(--dsw-alias-label-primary, #333)',
          background: 'var(--dsw-alias-label-primary, #333)',
          color: 'var(--dsw-alias-bg-base, #fff)',
        }}
      >在工作区激活</button>
    </div>
  )
}

/**
 * 页面入口。
 *
 * 同一个组件同时服务两个 slot：
 *   - `main`（侧边栏整页）：不带 `view`，渲染完整卡片/详情界面；
 *   - `plugins.row.config`（插件页的配置入口）：带 `view`，`summary` 只渲染一句话。
 */
export function OpsMonitorPage(props: OpsMonitorProps) {
  const [selected, setSelected] = useState<string | null>(null)
  const config = useSyncExternalStore(
    props.store.hooks.config.subscribe,
    props.store.hooks.config.getSnapshot,
  )
  const mod = selected ? config.modules.find(m => m.id === selected) : undefined

  if (props.view === 'summary') {
    return <span>四个模块的巡检开关、工具白名单与定时频率</span>
  }

  return (
    <div style={{ padding: '28px 32px 40px', maxWidth: 960 }}>
      <header style={{ marginBottom: 22 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>运维监控</h1>
        <p style={{
          margin: '6px 0 0', fontSize: 12,
          color: 'var(--dsw-alias-label-secondary, #666)',
        }}>{props.note}</p>
      </header>
      {mod
        ? <Detail module={mod} actions={props.store.actions} onBack={() => setSelected(null)} />
        : <CardList modules={config.modules} onSelect={setSelected} />}
    </div>
  )
}
