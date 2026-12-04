// @ts-nocheck
/**
 * 运维监控主页面（占位版）。
 *
 * @ts-nocheck 的原因见 client/index.ts：client 半区的 DSH 包类型在 npm 上是
 * 另一条发布线。React 类型由根 package.json 提供，运行时契约由 slots 注册校验。
 *
 * 组件只接 props（client/AGENTS.md 的 ctx discipline）。
 */

/** 页面数据（由注册处的 inject 注入）。 */
export interface OpsMonitorProps {
  heading: string
  intro: string
  files: readonly { name: string; desc: string }[]
}

/** 占位主页：说明当前状态与配置文件位置。 */
export function OpsMonitorPage(props: OpsMonitorProps) {
  return (
    <div style={{ padding: 24, maxWidth: 640 }}>
      <h1 style={{ fontSize: 20, marginBottom: 8 }}>{props.heading}</h1>
      <p style={{ lineHeight: 1.6 }}>{props.intro}</p>
      <ul style={{ lineHeight: 1.8 }}>
        {props.files.map((file) => (
          <li key={file.name}>
            <code>{file.name}</code> — {file.desc}
          </li>
        ))}
      </ul>
    </div>
  )
}
