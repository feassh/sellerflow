import { flowSchema, type Flow, type Definition, type DataType } from '../node-sdk'

function compatible(a: DataType, b: DataType) {
  return a === b || (a === 'rows' && b === 'json') || (a === 'json' && b === 'rows')
}
export function validateFlow(data: unknown, defs: Map<string, Definition>, runnable = false): Flow {
  const flow = flowSchema.parse(data)
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]))
  if (nodes.size !== flow.nodes.length) throw new Error('节点 ID 重复')
  if (runnable && !nodes.size) throw new Error('请先添加节点')
  for (const n of nodes.values()) {
    const d = defs.get(n.type)
    if (!d || d.version !== n.version) throw new Error('不支持的节点类型或版本：' + n.type)
    for (const f of d.fields) {
      if (typeof n.config[f.key] !== 'string') throw new Error(d.name + ' 缺少参数：' + f.label)
      if (f.options && !f.options.some(([v]) => v === n.config[f.key]))
        throw new Error(d.name + ' 参数无效：' + f.label)
    }
  }
  const ids = new Set<string>()
  const incoming = new Map(flow.nodes.map((n) => [n.id, new Set<string>()]))
  const children = new Map(flow.nodes.map((n) => [n.id, [] as string[]]))
  for (const e of flow.edges) {
    const source = nodes.get(e.source),
      target = nodes.get(e.target)
    const output = source && defs.get(source.type)?.outputs.find((p) => p.id === e.sourcePort)
    const input = target && defs.get(target.type)?.inputs.find((p) => p.id === e.targetPort)
    if (!output || !input || !compatible(output.type, input.type))
      throw new Error('端口不存在或数据类型不兼容')
    if (ids.has(e.id)) throw new Error('连线 ID 重复')
    if (incoming.get(e.target)!.has(e.targetPort)) throw new Error('输入端口已有连线')
    ids.add(e.id)
    incoming.get(e.target)!.add(e.targetPort)
    children.get(e.source)!.push(e.target)
  }
  const indegree = new Map(Array.from(incoming, ([id, ports]) => [id, ports.size]))
  const queue = flow.nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id)
  for (let i = 0; i < queue.length; i++)
    for (const child of children.get(queue[i])!) {
      const count = indegree.get(child)! - 1
      indegree.set(child, count)
      if (!count) queue.push(child)
    }
  if (queue.length !== nodes.size) throw new Error('不能创建循环连线')
  if (runnable)
    for (const n of nodes.values()) {
      const d = defs.get(n.type)!
      if (d.inputs.some((p) => !p.optional && !incoming.get(n.id)!.has(p.id)))
        throw new Error((n.label || d.name) + ' 缺少输入连线')
    }
  return flow
}
