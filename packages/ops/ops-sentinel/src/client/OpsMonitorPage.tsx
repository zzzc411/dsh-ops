// @ts-nocheck
/**
 * 运维监控主页面：模块卡片列表 + 选中模块的详情页。
 *
 * 交互全部可用；数据在浏览器会话内，host 通道接入后替换数据源。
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

/** 卡片列表页。 */
function CardList({ modules, onSelect }: { modules: ModuleConfig[]; onSelect: (id: string) => void }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12 }}>
      {modules.map(m => (
        <button
          key={m.id}
          type="button"
          onClick={() => onSelect(m.id)}
          style={{
            textAlign: 'left', padding: 14, border: '1px solid var(--dsw-border, #444)',
            borderRadius: 8, background: 'var(--dsw-surface, transparent)', cursor: 'pointer',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <span style={{
              width: 8, height: 8, borderRadius: '50%',
              background: m.enabled ? '#2e7d32' : '#999',
            }} />
            <strong>{m.title}</strong>
          </div>
          <div style={{ fontSize: 12, opacity: 0.7 }}>
            {m.enabled ? '已启用' : '已停用'} · {m.tools.length} 个工具
          </div>
          <div style={{ fontSize: 12, opacity: 0.7 }}>
            {m.schedule.enabled ? `定时 ${m.schedule.cron}` : '无定时'}
          </div>
          <div style={{ fontSize: 12, opacity: 0.7 }}>上次：{m.lastPatrol}</div>
        </button>
      ))}
    </div>
  )
}

/** 详情页。 */
function Detail({
  module: mod, allTools, actions, onBack,
}: {
  module: ModuleConfig
  allTools: string[]
  actions: ConfigStore['actions']
  onBack: () => void
}) {
  return (
    <div style={{ maxWidth: 560 }}>
      <button type="button" onClick={onBack} style={{ marginBottom: 12, cursor: 'pointer' }}>← 返回</button>
      <h2 style={{ fontSize: 18, marginBottom: 14 }}>{mod.title}</h2>

      <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <input type="checkbox" checked={mod.enabled} onChange={() => actions.toggleModule(mod.id)} />
        启用此模块
      </label>

      <div style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>可用工具</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {allTools.map(tool => (
            <label key={tool} style={{
              display: 'flex', alignItems: 'center', gap: 4,
              padding: '4px 8px', border: '1px solid var(--dsw-border, #444)', borderRadius: 6,
              fontSize: 12,
            }}>
              <input
                type="checkbox"
                checked={mod.tools.includes(tool)}
                onChange={() => actions.toggleTool(mod.id, tool)}
              />
              {tool}
            </label>
          ))}
        </div>
      </div>

      <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <input type="checkbox" checked={mod.allowShell} onChange={() => actions.toggleShell(mod.id)} />
        开放 shell 能力（bash）
      </label>
      <div style={{ fontSize: 12, opacity: 0.6, marginBottom: 16 }}>
        默认只读。开放后模型可调用 bash；由 tools.restrict 按会话控制。
      </div>

      <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <input type="checkbox" checked={mod.schedule.enabled} onChange={() => actions.toggleSchedule(mod.id)} />
        定时巡检
      </label>
      <label style={{ display: 'block', marginBottom: 16 }}>
        <span style={{ fontSize: 12, opacity: 0.7 }}>cron（分 时 日 月 周）</span>
        <input
          type="text" value={mod.schedule.cron}
          onChange={e => actions.setCron(mod.id, e.target.value)}
          style={{
            display: 'block', width: '100%', marginTop: 4, padding: 6,
            background: 'var(--dsw-input, transparent)', color: 'inherit',
            border: '1px solid var(--dsw-border, #444)', borderRadius: 6,
          }}
        />
      </label>

      <label style={{ display: 'block', marginBottom: 16 }}>
        <span style={{ fontSize: 12, opacity: 0.7 }}>提示词</span>
        <textarea
          value={mod.prompt}
          onChange={e => actions.setPrompt(mod.id, e.target.value)}
          rows={4}
          style={{
            display: 'block', width: '100%', marginTop: 4, padding: 8,
            background: 'var(--dsw-input, transparent)', color: 'inherit',
            border: '1px solid var(--dsw-border, #444)', borderRadius: 6, resize: 'vertical',
          }}
        />
      </label>

      <button
        type="button"
        onClick={() => actions.activate(mod.id)}
        style={{ padding: '8px 16px', cursor: 'pointer', borderRadius: 6 }}
      >
        在工作区激活
      </button>
    </div>
  )
}

/**
 * 页面入口。
 *
 * 同一个组件同时服务两个 slot：
 *   - `main`（侧边栏整页）：不带 `view`，渲染完整卡片/详情界面；
 *   - `plugins.row.config`（插件页的配置入口）：带 `view`，`summary` 只渲染一句话，
 *     `page` 渲染表单。
 */
export function OpsMonitorPage(props: OpsMonitorProps) {
  const [selected, setSelected] = useState<string | null>(null)
  const config = useSyncExternalStore(
    props.store.hooks.config.subscribe,
    props.store.hooks.config.getSnapshot,
  )
  const mod = selected ? config.modules.find(m => m.id === selected) : undefined

  // 插件页的 summary：一行说明，供列表摘要使用。
  if (props.view === 'summary') {
    return <span>四个模块的巡检开关、工具白名单与定时频率</span>
  }

  return (
    <div style={{ padding: 24, maxWidth: 900 }}>
      <h1 style={{ fontSize: 20, marginBottom: 4 }}>运维监控</h1>
      <p style={{ fontSize: 12, opacity: 0.6, marginBottom: 20 }}>{props.note}</p>
      {mod
        ? <Detail module={mod} allTools={props.allTools} actions={props.store.actions} onBack={() => setSelected(null)} />
        : <CardList modules={config.modules} onSelect={setSelected} />}
    </div>
  )
}
