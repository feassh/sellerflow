import {
  isRowStream,
  type Flow,
  type Implementation,
  type Services,
  type RunEvent,
  type State,
  type Wire,
  type PortValues,
} from '../node-sdk'
import { validateFlow } from './graph'

function preview(value: unknown) {
  if (isRowStream(value)) return '（流式数据通道）'
  const sample = Array.isArray(value) ? value.slice(0, 20) : value
  const text = typeof sample === 'string' ? sample : JSON.stringify(sample, null, 2)
  if (!text) return ''
  const clipped = text.length > 8000 || (Array.isArray(value) && value.length > 20)
  return text.slice(0, 8000) + (clipped ? '\n…（预览已截取）' : '')
}

export async function runWorkflow(
  flow: Flow,
  registry: Map<string, Implementation>,
  services: Services,
  signal: AbortSignal,
  emit: (e: RunEvent) => void,
  maxConcurrency = 3,
) {
  validateFlow(flow, new Map(Array.from(registry, ([key, impl]) => [key, impl.definition])), true)
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) throw new Error('并发数必须为正整数')

  const incoming = new Map(flow.nodes.map((n) => [n.id, [] as Wire[]]))
  for (const wire of flow.edges) incoming.get(wire.target)!.push(wire)

  const pending = new Set(flow.nodes)
  const active = new Map<string, Promise<void>>()
  const nonStreamingActive = new Set<string>()
  const streaming = new Set<string>()
  const states = new Map<string, State>()
  const values = new Map<string, PortValues>()
  let wakeLoop: (() => void) | null = null

  const triggerLoop = () => {
    if (wakeLoop) {
      const wake = wakeLoop
      wakeLoop = null
      wake()
    }
  }

  const report = (nodeId: string, state: State, message: string, details: Partial<RunEvent> = {}) => {
    states.set(nodeId, state)
    emit({ nodeId, state, message, time: Date.now(), ...details })
  }

  function schedule(): boolean {
    let progressed = false
    for (const n of Array.from(pending)) {
      if (!pending.has(n)) continue
      const wires = incoming.get(n.id)!
      const upstreamStates = wires.map((wire) => states.get(wire.source))
      const hasStreamingUpstream = wires.some((wire) => streaming.has(wire.source))

      if (signal.aborted) {
        report(n.id, 'cancelled', '已停止')
      } else if (
        upstreamStates.some((s) => s === 'failed' || s === 'skipped' || s === 'cancelled')
      ) {
        report(n.id, 'skipped', '上游节点未完成')
      } else if (
        wires.every((wire) => states.get(wire.source) === 'success' || streaming.has(wire.source)) &&
        (hasStreamingUpstream || nonStreamingActive.size < maxConcurrency)
      ) {
        pending.delete(n)
        progressed = true
        if (!hasStreamingUpstream) nonStreamingActive.add(n.id)
        const task = execute(n).finally(() => {
          active.delete(n.id)
          nonStreamingActive.delete(n.id)
          streaming.delete(n.id)
          triggerLoop()
        })
        active.set(n.id, task)
        continue
      } else {
        continue
      }
      pending.delete(n)
      progressed = true
    }
    return progressed
  }

  async function execute(n: Flow['nodes'][number]) {
    const start = Date.now()
    const impl = registry.get(n.type)!
    report(n.id, 'running', '开始执行')
    try {
      const inputs = Object.fromEntries(
        incoming.get(n.id)!.map((e) => [e.targetPort, values.get(e.source)![e.sourcePort]]),
      )
      const openStream = (outputs: PortValues) => {
        for (const port of impl.definition.outputs) {
          if (!Object.hasOwn(outputs, port.id)) throw new Error('节点缺少输出端口：' + port.id)
        }
        values.set(n.id, outputs)
        streaming.add(n.id)
        nonStreamingActive.delete(n.id)
        // Synchronously schedule downstream stages so stream consumers subscribe before first push.
        schedule()
        triggerLoop()
      }
      const log = (message: string, details?: { preview?: unknown; artifact?: string }) => {
        emit({
          nodeId: n.id,
          state: 'running',
          message,
          time: Date.now(),
          preview: details?.preview !== undefined ? preview(details.preview) : undefined,
          artifact: details?.artifact,
        })
      }

      const result = await impl.execute(inputs, n.config, { services, signal, log, openStream })
      for (const port of impl.definition.outputs) {
        if (!Object.hasOwn(result.outputs, port.id)) throw new Error('节点缺少输出端口：' + port.id)
      }
      values.set(n.id, result.outputs)
      const outputPorts = Object.values(result.outputs)
      const sample = result.preview ?? (outputPorts.length === 1 ? outputPorts[0] : result.outputs)
      const message =
        result.message ?? (Array.isArray(sample) ? sample.length + ' 条记录' : '执行完成')
      report(n.id, 'success', message, {
        duration: Date.now() - start,
        preview: preview(sample),
        artifact: result.artifact,
      })
    } catch (error) {
      report(
        n.id,
        signal.aborted ? 'cancelled' : 'failed',
        error instanceof Error ? error.message : String(error),
        { duration: Date.now() - start },
      )
    }
  }

  while (pending.size || active.size) {
    const progressed = schedule()
    if (active.size) {
      await Promise.race([
        ...active.values(),
        new Promise<void>((resolve) => {
          wakeLoop = resolve
        }),
      ])
    } else if (pending.size && !progressed) {
      throw new Error('工作流无法继续调度')
    }
  }
  if (signal.aborted) return 'cancelled'
  return Array.from(states.values()).includes('failed') ? 'failed' : 'success'
}
