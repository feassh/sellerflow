import React from 'react'
import {
  BaseEdge,
  Handle,
  Position,
  getBezierPath,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import {
  Braces,
  Database,
  DatabaseZap,
  FileSpreadsheet,
  Filter,
  Globe2,
  GlobeLock,
  KeyRound,
  Sparkles,
  Trophy,
  Truck,
  Type,
  Check,
  X,
  LoaderCircle,
  GripVertical,
} from 'lucide-react'
import type { FlowNode, RunEvent } from '../../../packages/node-sdk'
import { catalog, summary } from '../../../plugins/registry'

const icons = {
  'core.string': Type,
  'core.http': Globe2,
  'core.json': Braces,
  'core.filter': Filter,
  'core.sqlite': Database,
  'core.csv': FileSpreadsheet,
  'amazon.sellersprite_account': KeyRound,
  'amazon.session': GlobeLock,
  'amazon.ranking_crawler': Trophy,
  'amazon.sellersprite_enrich': Sparkles,
  'amazon.delivery_detail': Truck,
  'amazon.sqlite_store': DatabaseZap,
}
export function Badge({ type, small = false }: { type: string; small?: boolean }) {
  const Icon = icons[type as keyof typeof icons] ?? Type
  return (
    <span className={'badge ' + catalog.get(type)!.color + (small ? ' small' : '')}>
      <Icon size={small ? 15 : 18} strokeWidth={1.85} />
    </span>
  )
}
export type CanvasNode = Node<{ model: FlowNode; event?: RunEvent }, 'flow'>
export function NodeCard({ data, selected }: NodeProps<CanvasNode>) {
  const { model, event } = data,
    def = catalog.get(model.type)!
  return (
    <div
      className={'node-card ' + def.color + (selected ? ' selected' : '')}
      data-testid={'node-' + model.type}
      data-state={event?.state || 'idle'}
    >
      <div className="node-top">
        <Badge type={model.type} />
        <div>
          <small>{def.category}</small>
          <strong>{model.label || def.name}</strong>
        </div>
        <span className={'node-state ' + (event?.state || '')}>
          {event?.state === 'success' ? (
            <Check size={13} strokeWidth={2.4} />
          ) : event?.state === 'failed' ? (
            <X size={13} strokeWidth={2.4} />
          ) : event?.state === 'running' ? (
            <LoaderCircle size={13} />
          ) : (
            <GripVertical size={14} />
          )}
        </span>
      </div>
      <code title={summary(model)}>{summary(model)}</code>
      {Array.from({ length: Math.max(def.inputs.length, def.outputs.length) }, (_, i) => (
        <div key={i} className="port-labels" style={{ position: 'relative' }}>
          <span>
            {def.inputs[i]?.label}
            {def.inputs[i]?.optional ? ' (可选)' : ''}
          </span>
          <span>{def.outputs[i]?.label}</span>
          {def.inputs[i] && (
            <Handle
              type="target"
              id={def.inputs[i].id}
              position={Position.Left}
              className={def.inputs[i].optional ? 'optional-handle' : undefined}
              style={{ left: -15 }}
            />
          )}
          {def.outputs[i] && (
            <Handle
              type="source"
              id={def.outputs[i].id}
              position={Position.Right}
              style={{ right: -15 }}
            />
          )}
        </div>
      ))}
    </div>
  )
}
export function WireView(props: EdgeProps) {
  const { sourceX: x, sourceY: y, targetX: tx, targetY: ty } = props
  let [path] = getBezierPath(props)
  if (x > tx && ty - y > 85) {
    // Wrap to the next row through its gutter, keeping both port tangents horizontal.
    const mid = (y + ty) / 2 - 25,
      r = 10
    path =
      'M ' +
      x +
      ' ' +
      y +
      ' h 16 q ' +
      r +
      ' 0 ' +
      r +
      ' ' +
      r +
      ' V ' +
      (mid - r) +
      ' q 0 ' +
      r +
      ' -' +
      r +
      ' ' +
      r +
      ' H ' +
      (tx - 16) +
      ' q -' +
      r +
      ' 0 -' +
      r +
      ' ' +
      r +
      ' V ' +
      (ty - r) +
      ' q 0 ' +
      r +
      ' ' +
      r +
      ' ' +
      r +
      ' H ' +
      tx
  }
  const state = (props.data as { state?: string } | undefined)?.state
  return (
    <BaseEdge
      path={path}
      id={props.id}
      className={'wire-path' + (props.selected ? ' selected' : '') + (state ? ' ' + state : '')}
      interactionWidth={18}
    />
  )
}
