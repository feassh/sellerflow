import React from 'react'
import {
  Box,
  CircleDot,
  FolderOpen,
  ListTree,
  SlidersHorizontal,
  Terminal,
  Trash2,
} from 'lucide-react'
import { catalog } from '../../../plugins/registry'
import type { Flow, FlowNode, RunEvent } from '../../../packages/node-sdk'
import { Badge } from './Nodes'

export const stateText = {
  running: '运行中',
  success: '成功',
  failed: '失败',
  skipped: '已跳过',
  cancelled: '已停止',
}
interface InspectorProps {
  node?: FlowNode
  result?: RunEvent
  busy: boolean
  edge: boolean
  patch: (patch: Partial<FlowNode>) => void
  remove: () => void
}
export function Inspector({ node, result, busy, edge, patch, remove }: InspectorProps) {
  const def = node && catalog.get(node.type)!
  return (
    <aside className="inspector">
      <div className="side-title">
        <span>
          <SlidersHorizontal size={15} />
          节点属性
        </span>
      </div>
      {!node || !def ? (
        <div className="empty-aside">
          <Box size={22} />
          {edge ? '已选中连线' : '选择节点以编辑参数'}
          {edge && (
            <button disabled={busy} onClick={remove}>
              删除连线
            </button>
          )}
        </div>
      ) : (
        <div className="inspector-scroll">
          <div className="identity">
            <Badge type={def.type} />
            <div>
              <strong>{def.name}</strong>
              <code>{def.type}</code>
            </div>
          </div>
          <div className="section-title">基本信息</div>
          <label>
            节点名称
            <input
              disabled={busy}
              value={node.label ?? def.name}
              onChange={(e) => patch({ label: e.target.value })}
            />
          </label>
          <div className="rule" />
          <div className="section-title">参数配置</div>
          {def.fields.map((f) => (
            <label key={f.key}>
              {f.label}
              {f.control === 'textarea' ? (
                <textarea
                  spellCheck={false}
                  disabled={busy}
                  value={node.config[f.key]}
                  onChange={(e) => patch({ config: { ...node.config, [f.key]: e.target.value } })}
                />
              ) : f.control === 'select' ? (
                <select
                  disabled={busy}
                  value={node.config[f.key]}
                  onChange={(e) => patch({ config: { ...node.config, [f.key]: e.target.value } })}
                >
                  {f.options!.map(([v, t]) => (
                    <option key={v} value={v}>
                      {t}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={f.control === 'password' ? 'password' : 'text'}
                  disabled={busy}
                  value={node.config[f.key]}
                  onChange={(e) => patch({ config: { ...node.config, [f.key]: e.target.value } })}
                />
              )}
              {f.hint && <small>{f.hint}</small>}
            </label>
          ))}
          <div className="rule" />
          <div className="section-title">端口</div>
          {(
            [
              ['输入', def.inputs],
              ['输出', def.outputs],
            ] as const
          ).flatMap(([label, ports]) =>
            ports.map((port) => (
              <div className="port-row" key={label + port.id}>
                <CircleDot size={14} />
                {label} · {port.label}
                {port.optional && <em className="port-opt">可选</em>}
                <code>{port.type}</code>
              </div>
            )),
          )}
          {result && (
            <div className={'result-line ' + result.state}>
              {stateText[result.state]} · {result.message}
              {result.duration !== undefined ? ` (${result.duration} ms)` : ''}
            </div>
          )}
          <button className="delete" disabled={busy} onClick={remove}>
            <Trash2 size={14} />
            删除节点
          </button>
        </div>
      )}
    </aside>
  )
}
interface MonitorProps {
  flow: Flow
  events: RunEvent[]
  node?: FlowNode
  result?: RunEvent
  tab: 'log' | 'preview'
  change: (tab: 'log' | 'preview') => void
  outputs: () => void
}
export function Monitor({ flow, events, node, result, tab, change, outputs }: MonitorProps) {
  return (
    <section className="monitor">
      <div className="monitor-head">
        <button className={tab === 'log' ? 'active' : ''} onClick={() => change('log')}>
          <Terminal size={14} />
          执行日志 <b>{events.length}</b>
        </button>
        <button className={tab === 'preview' ? 'active' : ''} onClick={() => change('preview')}>
          <ListTree size={14} />
          数据预览
        </button>
        <button className="output-link" onClick={outputs} title="打开输出目录">
          <FolderOpen size={14} />
          <span>输出目录</span>
        </button>
      </div>
      {tab === 'log' ? (
        events.length ? (
          <div className="logs">
            {events
              .slice()
              .reverse()
              .map((e, i) => {
                const n = flow.nodes.find((n) => n.id === e.nodeId)
                return (
                  <div key={events.length - i} className="log-row">
                    <time>{new Date(e.time).toLocaleTimeString('zh-CN', { hour12: false })}</time>
                    <b className={e.state}>{stateText[e.state]}</b>
                    <strong>{n?.label || catalog.get(n?.type || '')?.name}</strong>
                    <span>{e.message}</span>
                    {e.duration !== undefined && <small>{e.duration} ms</small>}
                  </div>
                )
              })}
          </div>
        ) : (
          <div className="monitor-empty">
            <Terminal size={20} />
            <span>等待运行工作流</span>
            <small>节点执行状态与耗时将在这里显示</small>
          </div>
        )
      ) : (
        <div className="preview">
          {node && result ? (
            <>
              <strong>
                {node.label || catalog.get(node.type)!.name} · {result.message}
              </strong>
              {result.artifact && <p>{result.artifact}</p>}
              <pre>{result.preview ?? stateText[result.state]}</pre>
            </>
          ) : (
            <div className="monitor-empty">
              <ListTree size={20} />
              <span>{node ? '运行后可查看该节点的输出' : '选择节点查看输出'}</span>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
