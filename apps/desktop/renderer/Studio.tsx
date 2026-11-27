import React, { useEffect, useRef, useState } from 'react'
import { useReactFlow } from '@xyflow/react'
import {
  Activity,
  Blocks,
  ChevronRight,
  CloudCheck,
  Cpu,
  FilePlus2,
  FolderOpen,
  GitBranch,
  GripVertical,
  Layers3,
  Moon,
  Pencil,
  Play,
  Save,
  Search,
  ShoppingBag,
  Square,
  Sun,
  Workflow,
  X,
} from 'lucide-react'
import type { Flow, FlowNode, RunEvent } from '../../../packages/node-sdk'
import {
  amazonRankingFlow,
  createNode,
  definitions,
  libraryGroupSpecs,
  sampleFlow,
} from '../../../plugins/registry'
import { Graph } from './Graph'
import { Badge } from './Nodes'
import { Inspector, Monitor } from './Panels'

function message(e: unknown) {
  return (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': Error: /,
    '',
  )
}
export function Studio() {
  const [flow, setFlow] = useState<Flow | null>(null)
  const [selected, select] = useState<string | null>(null),
    [edge, setEdge] = useState<string | null>(null)
  const [events, setEvents] = useState<RunEvent[]>([]),
    [latestByNode, setLatestByNode] = useState<Map<string, RunEvent>>(() => new Map()),
    [tab, setTab] = useState<'log' | 'preview'>('log')
  const [busy, setBusy] = useState(false),
    [status, setStatus] = useState('就绪')
  const [saved, setSaved] = useState('正在加载'),
    [notice, setNotice] = useState('')
  const [search, setSearch] = useState(''),
    [collapsed, setCollapsed] = useState<Record<string, boolean>>({}),
    [revision, setRevision] = useState(0),
    [renaming, setRenaming] = useState(false)
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return window.localStorage.getItem('seller-flow-theme') === 'light' ? 'light' : 'dark'
    } catch {
      return 'dark'
    }
  })
  const canvas = useRef<HTMLDivElement>(null),
    runLock = useRef(false)
  const rf = useReactFlow()
  const node = flow?.nodes.find((n) => n.id === selected)
  const results = latestByNode
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      window.localStorage.setItem('seller-flow-theme', theme)
    } catch {
      // ignore storage restriction
    }
  }, [theme])
  function load(data: Flow) {
    setFlow(data)
    select(data.nodes[0]?.id ?? null)
    setEdge(null)
    setRevision((v) => v + 1)
    setEvents([])
    setLatestByNode(new Map())
    setStatus('就绪')
    setNotice('')
    setTab('log')
    setRenaming(false)
  }
  useEffect(() => {
    window.flowAPI
      .restore()
      .then((f) => load(f ?? sampleFlow()))
      .catch((e) => setNotice(message(e)))
    return window.flowAPI.onEvent((e) => {
      setEvents((all) => {
        const next = [...all, e]
        return next.length > 400 ? next.slice(next.length - 400) : next
      })
      setLatestByNode((prev) => {
        const next = new Map(prev)
        const existing = next.get(e.nodeId)
        next.set(e.nodeId, {
          ...e,
          preview: e.preview ?? existing?.preview,
          artifact: e.artifact ?? existing?.artifact,
        })
        return next
      })
    })
  }, [])
  useEffect(() => {
    if (!flow) return
    let current = true
    setSaved('保存中')
    window.flowAPI
      .remember(flow)
      .then(() => {
        if (current) setSaved('已自动保存')
      })
      .catch((e) => {
        if (current) {
          setSaved('保存失败')
          setNotice(message(e))
        }
      })
    return () => {
      current = false
    }
  }, [flow])
  function change(fn: (f: Flow) => Flow) {
    if (runLock.current) return
    setFlow((f) => f && fn(f))
    setEvents([])
    setLatestByNode(new Map())
    setStatus('就绪')
  }
  function choose(id: string | null, link?: string) {
    select(id)
    setEdge(link ?? null)
  }
  function remove() {
    if ((!selected && !edge) || busy) return
    change((f) => ({
      ...f,
      nodes: f.nodes.filter((n) => n.id !== selected),
      edges: f.edges.filter((e) => e.id !== edge && e.source !== selected && e.target !== selected),
    }))
    choose(null)
  }
  function add(type: string, x?: number, y?: number) {
    if (busy || !flow) return
    const bounds = canvas.current!.getBoundingClientRect()
    const pos = rf.screenToFlowPosition({
      x: bounds.left + bounds.width / 2,
      y: bounds.top + bounds.height / 2,
    })
    const offset = (flow.nodes.length % 4) * 22
    const n = createNode(type, x ?? pos.x - 100 + offset, y ?? pos.y - 54 + offset)
    change((f) => ({ ...f, nodes: [...f.nodes, n] }))
    choose(n.id)
  }
  function patch(p: Partial<FlowNode>) {
    change((f) => ({ ...f, nodes: f.nodes.map((n) => (n.id === selected ? { ...n, ...p } : n)) }))
  }
  async function save() {
    if (!flow) return
    try {
      if (await window.flowAPI.save(flow)) setNotice('工作流文件已保存')
    } catch (e) {
      setNotice(message(e))
    }
  }
  async function open() {
    try {
      const file = await window.flowAPI.open()
      if (file) load(file)
    } catch (e) {
      setNotice(message(e))
    }
  }
  async function run() {
    if (!flow || runLock.current) return
    runLock.current = true
    setBusy(true)
    setEvents([])
    setLatestByNode(new Map())
    setNotice('')
    setStatus('运行中')
    setTab('log')
    try {
      const state = await window.flowAPI.run(flow)
      setStatus({ success: '运行成功', failed: '运行失败', cancelled: '已停止' }[state])
    } catch (e) {
      setStatus('运行失败')
      setNotice(message(e))
    } finally {
      runLock.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void save()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        void run()
        return
      }
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault()
        remove()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })
  function blank() {
    if (
      flow?.nodes.length &&
      !window.confirm('新建工作流会替换当前工作区。需要保留的工作流可先保存为文件。继续新建？')
    )
      return
    load({ schemaVersion: '1.0', id: crypto.randomUUID(), name: '未命名工作流', nodes: [], edges: [] })
  }
  const query = search.toLowerCase().trim()
  const libraryGroups = libraryGroupSpecs.map((spec) => ({
    ...spec,
    nodes: spec.definitions.filter((d) =>
      (d.name + d.type + d.description + d.category + (d.group || '')).toLowerCase().includes(query),
    ),
  }))
  const totalMatches = libraryGroups.reduce((sum, g) => sum + g.nodes.length, 0)
  const toggleGroup = (key: string) =>
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))
  return (
    <div className="studio">
      <header className="top">
        <div className="brand">
          <div className="logo">
            <Workflow size={17} strokeWidth={2.2} />
          </div>
          Seller<span>Flow</span>
        </div>
        <div className="breadcrumb">
          <Layers3 size={14} />
          工作空间
          <ChevronRight size={13} />
          <strong>工作流编辑器</strong>
        </div>
        <div className="actions">
          <button
            type="button"
            className="icon-btn"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
            aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          <span className="action-divider" aria-hidden="true" />
          <button onClick={() => void open()} disabled={busy} title="打开工作流文件">
            <FolderOpen />
            打开
          </button>
          <button disabled={!flow || busy} onClick={() => void save()} title="保存工作流 (Ctrl+S)">
            <Save />
            保存
          </button>
          {busy ? (
            <button
              className="danger"
              onClick={() => void window.flowAPI.stop().catch((e) => setNotice(message(e)))}
            >
              <Square size={13} fill="currentColor" />
              停止运行
            </button>
          ) : (
            <button
              className="primary"
              disabled={!flow}
              onClick={() => void run()}
              title="运行工作流 (Ctrl+Enter)"
            >
              <Play size={13} fill="currentColor" />
              运行工作流
            </button>
          )}
        </div>
      </header>
      <aside className="library">
        <div className="side-title">
          <span>
            <Blocks size={16} />
            节点库
          </span>
          <b>{definitions.length}</b>
        </div>
        <div className="search">
          <Search size={14} />
          <input
            aria-label="搜索节点"
            placeholder="搜索节点…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              type="button"
              className="search-clear"
              aria-label="清除搜索"
              onClick={() => setSearch('')}
            >
              <X size={13} />
            </button>
          )}
        </div>
        <div className="lib-scroll">
          {libraryGroups.map((pkg) => {
            if (!pkg.nodes.length) return null
            const pkgOpen = query.length > 0 || !collapsed[pkg.id]
            const categoryNames = Array.from(
              new Set([...pkg.categories, ...pkg.nodes.map((d) => d.category)]),
            )
            return (
              <section className="lib-l1" key={pkg.id}>
                <button
                  type="button"
                  className={'lib-l1-toggle' + (pkgOpen ? ' open' : '')}
                  aria-expanded={pkgOpen}
                  onClick={() => toggleGroup(pkg.id)}
                >
                  <ChevronRight size={14} className="lib-chevron" />
                  <span className={'lib-l1-icon ' + pkg.icon}>
                    {pkg.icon === 'amazon' ? <ShoppingBag size={13} /> : <Cpu size={13} />}
                  </span>
                  <span className="lib-l1-title">{pkg.name}</span>
                  <b>{pkg.nodes.length}</b>
                </button>
                {pkgOpen && (
                  <div className="lib-l1-body">
                    {categoryNames.map((cat) => {
                      const list = pkg.nodes.filter((d) => d.category === cat)
                      if (!list.length) return null
                      const catKey = pkg.id + ':' + cat
                      const catOpen = query.length > 0 || !collapsed[catKey]
                      return (
                        <div className="lib-l2" key={catKey}>
                          <button
                            type="button"
                            className={'lib-l2-toggle' + (catOpen ? ' open' : '')}
                            aria-expanded={catOpen}
                            onClick={() => toggleGroup(catKey)}
                          >
                            <ChevronRight size={13} className="lib-chevron" />
                            <span>{cat}</span>
                            <small>{list.length}</small>
                          </button>
                          {catOpen && (
                            <div className="lib-l2-body">
                              {list.map((d) => (
                                <button
                                  className="lib-node"
                                  key={d.type}
                                  disabled={busy || !flow}
                                  draggable={!busy}
                                  onDragStart={(e) => {
                                    e.dataTransfer.setData('application/seller-flow-node', d.type)
                                    e.dataTransfer.effectAllowed = 'copy'
                                  }}
                                  onClick={() => add(d.type)}
                                  title={'拖入画布或点击添加' + d.name}
                                >
                                  <Badge type={d.type} small />
                                  <span className="lib-node-meta">
                                    <strong>{d.name}</strong>
                                    <small>{d.description}</small>
                                  </span>
                                  <GripVertical size={13} />
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            )
          })}
          {!totalMatches && <p className="empty-aside">未找到节点</p>}
        </div>
        <div className="lib-footer">
          <button className="new-flow" disabled={busy} onClick={blank}>
            <FilePlus2 size={15} />
            新建工作流
          </button>
        </div>
      </aside>
      <main className="work">
        <div className="work-head">
          <div className="title-block">
            <div className="eyeline">
              <GitBranch size={13} />
              工作流画布
            </div>
            {renaming ? (
              <input
                className="name-edit"
                autoFocus
                aria-label="工作流名称"
                defaultValue={flow?.name}
                onBlur={(e) => {
                  const name = e.target.value.trim()
                  if (name) setFlow((f) => f && { ...f, name })
                  setRenaming(false)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                  if (e.key === 'Escape') setRenaming(false)
                }}
              />
            ) : (
              <button
                className="flow-name"
                title="重命名工作流"
                disabled={busy || !flow}
                onClick={() => setRenaming(true)}
              >
                {flow?.name ?? '工作区'}
                <Pencil size={13} />
              </button>
            )}
          </div>
          <span className="counts">
            {flow?.nodes.length ?? 0} 个节点
            <i /> {flow?.edges.length ?? 0} 条连线
          </span>
        </div>
        <div ref={canvas} className="graph-wrap">
          {flow && (
            <Graph
              key={revision}
              flow={flow}
              selected={selected}
              edge={edge}
              results={results}
              busy={busy}
              theme={theme}
              select={choose}
              move={(nodes) => setFlow((f) => f && { ...f, nodes })}
              viewport={(v) =>
                setFlow((f) =>
                  f && f.viewport?.x === v.x && f.viewport?.y === v.y && f.viewport?.zoom === v.zoom
                    ? f
                    : f && { ...f, viewport: v },
                )
              }
              add={add}
              connect={(e) => change((f) => ({ ...f, edges: [...f.edges, e] }))}
              error={setNotice}
            />
          )}
          {flow && !flow.nodes.length && (
            <div className="empty-actions">
              <button className="load-example" onClick={() => load(sampleFlow())}>
                载入六节点示例
              </button>
              <button className="load-example amazon-template" onClick={() => load(amazonRankingFlow())}>
                载入亚马逊排行榜采集模板
              </button>
            </div>
          )}
          {notice && (
            <div className="notice" role="status">
              {notice}
              <button title="关闭提示" onClick={() => setNotice('')}>
                <X size={14} />
              </button>
            </div>
          )}
        </div>
        {flow && (
          <Monitor
            flow={flow}
            events={events}
            node={node}
            result={results.get(selected ?? '')}
            tab={tab}
            change={setTab}
            outputs={() => void window.flowAPI.showOutputs().catch((e) => setNotice(message(e)))}
          />
        )}
      </main>
      <Inspector
        node={node}
        result={results.get(selected ?? '')}
        busy={busy}
        edge={!!edge}
        patch={patch}
        remove={remove}
      />
      <footer>
        <span
          className={'status-dot ' + (busy ? 'busy' : status === '运行失败' ? 'bad' : '')}
        />
        {status}
        <i />
        <Activity size={13} />
        本地执行引擎
        <span className="foot-right">
          <CloudCheck size={14} />
          {saved}
        </span>
      </footer>
    </div>
  )
}
