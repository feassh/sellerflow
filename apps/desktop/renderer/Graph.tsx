import React, { useEffect, useState } from 'react'
import {
  Background,
  MiniMap,
  Panel,
  ReactFlow,
  useNodesState,
  useReactFlow,
  type Edge,
  type Viewport,
  type Connection,
} from '@xyflow/react'
import { Maximize, Minus, Plus, MousePointer2, Map as MapIcon } from 'lucide-react'
import type { Flow, FlowNode, RunEvent, Wire } from '../../../packages/node-sdk'
import { catalog } from '../../../plugins/registry'
import { validateFlow } from '../../../packages/workflow-core/graph'
import { NodeCard, WireView, type CanvasNode } from './Nodes'

const nodeTypes = { flow: NodeCard },
  edgeTypes = { wire: WireView }
interface Props {
  flow: Flow
  selected: string | null
  edge: string | null
  results: Map<string, RunEvent>
  busy: boolean
  theme: 'dark' | 'light'
  select: (id: string | null, edge?: string) => void
  move: (nodes: FlowNode[]) => void
  viewport: (v: Viewport) => void
  add: (type: string, x: number, y: number) => void
  connect: (wire: Wire) => void
  error: (message: string) => void
}
export function Graph(p: Props) {
  const { fitView, zoomIn, zoomOut, screenToFlowPosition } = useReactFlow()
  const [map, setMap] = useState(false)
  const [zoom, setZoom] = useState(p.flow.viewport?.zoom ?? 1)
  const toCanvas = (n: FlowNode): CanvasNode => ({
    id: n.id,
    type: 'flow',
    position: n.position,
    selected: p.selected === n.id,
    data: { model: n, event: p.results.get(n.id) },
  })
  const [nodes, setNodes, changeNodes] = useNodesState<CanvasNode>(p.flow.nodes.map(toCanvas))
  useEffect(() => {
    setNodes((previous) => {
      const byId = new Map(previous.map((n) => [n.id, n]))
      return p.flow.nodes.map((n) => ({ ...byId.get(n.id), ...toCanvas(n) }))
    })
  }, [p.flow.nodes, p.selected, p.results, setNodes])
  const edges: Edge[] = p.flow.edges.map((e) => ({
    ...e,
    type: 'wire',
    sourceHandle: e.sourcePort,
    targetHandle: e.targetPort,
    selected: p.edge === e.id,
    data: { state: p.results.get(e.source)?.state },
  }))
  function wire(c: Connection): Wire {
    return {
      id: 'edge-' + crypto.randomUUID(),
      source: c.source,
      target: c.target,
      sourcePort: c.sourceHandle!,
      targetPort: c.targetHandle!,
    }
  }
  return (
    <div
      className="graph"
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(e) => {
        e.preventDefault()
        const type = e.dataTransfer.getData('application/seller-flow-node')
        if (p.busy || !catalog.has(type)) return
        const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY })
        p.add(type, pos.x, pos.y)
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={changeNodes}
        onNodeClick={(_, n) => p.select(n.id)}
        onEdgeClick={(_, e) => p.select(null, e.id)}
        onPaneClick={() => p.select(null)}
        onNodeDragStop={(_, node) =>
          p.move(p.flow.nodes.map((n) => (n.id === node.id ? { ...n, position: node.position } : n)))
        }
        onConnect={(c) => {
          const e = wire(c)
          try {
            validateFlow({ ...p.flow, edges: [...p.flow.edges, e] }, catalog)
            p.connect(e)
          } catch (err) {
            p.error((err as Error).message)
          }
        }}
        nodesDraggable={!p.busy}
        nodesConnectable={!p.busy}
        deleteKeyCode={null}
        multiSelectionKeyCode={null}
        selectionKeyCode={null}
        minZoom={0.25}
        maxZoom={2}
        defaultViewport={p.flow.viewport}
        fitView={!p.flow.viewport}
        fitViewOptions={{ padding: 0.17, maxZoom: 1.18 }}
        onMove={(_, v) => setZoom(v.zoom)}
        onMoveEnd={(_, v) => p.viewport(v)}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          color={p.theme === 'dark' ? '#252c3a' : '#ced5e2'}
          gap={20}
          size={1.25}
        />
        {!p.flow.nodes.length && <div className="canvas-empty">从左侧拖入第一个节点</div>}
        {map && (
          <MiniMap
            position="bottom-right"
            nodeColor={p.theme === 'dark' ? '#4c8bf5' : '#5b82d6'}
            maskColor={p.theme === 'dark' ? 'rgba(10, 12, 16, 0.72)' : 'rgba(240, 243, 248, 0.78)'}
            style={{ width: 148, height: 90 }}
          />
        )}
        <Panel position="bottom-left" className="tools">
          <span title="选择和移动">
            <MousePointer2 size={15} />
          </span>
          <i />
          <button title="缩小" onClick={() => void zoomOut()}>
            <Minus size={14} />
          </button>
          <b>{Math.round(zoom * 100)}%</b>
          <button title="放大" onClick={() => void zoomIn()}>
            <Plus size={14} />
          </button>
          <i />
          <button
            title="适应画布"
            onClick={() => void fitView({ padding: 0.17, maxZoom: 1.18, duration: 200 })}
          >
            <Maximize size={14} />
          </button>
          <button
            title="切换缩略图"
            className={map ? 'active' : ''}
            aria-pressed={map}
            onClick={() => setMap(!map)}
          >
            <MapIcon size={14} />
          </button>
        </Panel>
      </ReactFlow>
    </div>
  )
}
