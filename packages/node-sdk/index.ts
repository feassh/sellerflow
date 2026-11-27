import { z } from 'zod'

export type DataType = 'text' | 'json' | 'rows' | 'account' | 'session'
export interface Port {
  id: string
  label: string
  type: DataType
  optional?: boolean
}
export interface Field {
  key: string
  label: string
  initial: string
  control?: 'textarea' | 'select' | 'password'
  options?: [string, string][]
  hint?: string
}
export interface Definition {
  type: string
  version: string
  name: string
  group?: string
  category: string
  color: string
  description: string
  inputs: Port[]
  outputs: Port[]
  fields: Field[]
}
export type Config = Record<string, string>
export type Row = Record<string, unknown>

export const ROW_STREAM = Symbol.for('seller-flow.row-stream')

export interface RowBatch {
  rows: Row[]
  category?: string
  page?: number
  meta?: Record<string, unknown>
}

export interface RowStream {
  readonly [ROW_STREAM]: true
  readonly meta?: Record<string, unknown>
  subscribe(): AsyncIterable<RowBatch>
}

export function isRowStream(value: unknown): value is RowStream {
  return (
    value !== null &&
    typeof value === 'object' &&
    ROW_STREAM in value &&
    (value as Record<symbol, unknown>)[ROW_STREAM] === true
  )
}

interface SubscriberState {
  queue: RowBatch[]
  done: boolean
  error?: unknown
  notifyPull?: () => void
  notifySpace?: () => void
}

export interface BatchChannel {
  readonly stream: RowStream
  push(batch: RowBatch, signal?: AbortSignal): Promise<void>
  close(): void
  fail(error: unknown): void
}

export function createBatchChannel(
  meta?: Record<string, unknown>,
  maxBufferedBatches = 16,
): BatchChannel {
  const subscribers = new Set<SubscriberState>()
  let closed = false
  let terminalError: unknown
  let hasError = false

  function notifyAll(): void {
    for (const sub of subscribers) {
      sub.notifyPull?.()
      sub.notifyPull = undefined
      sub.notifySpace?.()
      sub.notifySpace = undefined
    }
  }

  const stream: RowStream = {
    [ROW_STREAM]: true,
    meta,
    subscribe(): AsyncIterable<RowBatch> {
      const sub: SubscriberState = {
        queue: [],
        done: closed,
        error: terminalError,
      }
      subscribers.add(sub)

      return {
        [Symbol.asyncIterator](): AsyncIterator<RowBatch> {
          return {
            async next(): Promise<IteratorResult<RowBatch>> {
              while (sub.queue.length === 0) {
                if (hasError) {
                  subscribers.delete(sub)
                  throw terminalError
                }
                if (closed) {
                  subscribers.delete(sub)
                  return { value: undefined, done: true }
                }
                await new Promise<void>((resolve) => {
                  sub.notifyPull = resolve
                })
              }
              const batch = sub.queue.shift()!
              if (sub.queue.length < maxBufferedBatches && sub.notifySpace) {
                const wake = sub.notifySpace
                sub.notifySpace = undefined
                wake()
              }
              return { value: batch, done: false }
            },
            async return(): Promise<IteratorResult<RowBatch>> {
              subscribers.delete(sub)
              if (sub.notifySpace) {
                const wake = sub.notifySpace
                sub.notifySpace = undefined
                wake()
              }
              return { value: undefined, done: true }
            },
          }
        },
      }
    },
  }

  return {
    stream,
    async push(batch: RowBatch, signal?: AbortSignal): Promise<void> {
      if (closed || hasError) return
      if (signal?.aborted) throw signal.reason ?? new Error('运行已停止')
      // Apply backpressure if any active subscriber buffer is full.
      while (
        !closed &&
        !hasError &&
        Array.from(subscribers).some((s) => s.queue.length >= maxBufferedBatches)
      ) {
        if (signal?.aborted) throw signal.reason ?? new Error('运行已停止')
        const full = Array.from(subscribers).find((s) => s.queue.length >= maxBufferedBatches)!
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            full.notifySpace = undefined
            reject(signal?.reason ?? new Error('运行已停止'))
          }
          full.notifySpace = () => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
          }
          signal?.addEventListener('abort', onAbort, { once: true })
        })
      }
      if (closed || hasError) return
      for (const sub of subscribers) {
        sub.queue.push(batch)
        if (sub.notifyPull) {
          const wake = sub.notifyPull
          sub.notifyPull = undefined
          wake()
        }
      }
    },
    close(): void {
      if (closed || hasError) return
      closed = true
      notifyAll()
    },
    fail(error: unknown): void {
      if (closed || hasError) return
      hasError = true
      terminalError = error
      notifyAll()
    },
  }
}

export interface Services {
  outputDir: string
  request(url: string, method: string, timeout: number, signal: AbortSignal): Promise<string>
  writeDatabase(file: string, table: string, rows: Row[]): Promise<string>
  exportCsv(file: string, rows: Row[]): Promise<string>
}
export interface NodeContext {
  services: Services
  signal: AbortSignal
  log: (message: string, details?: { preview?: unknown; artifact?: string }) => void
  openStream: (outputs: PortValues) => void
}
export type PortValues = Record<string, unknown>
export interface NodeResult {
  outputs: PortValues
  message?: string
  preview?: unknown
  artifact?: string
}
export type Execute = (inputs: PortValues, config: Config, context: NodeContext) => Promise<NodeResult>
export interface Implementation {
  definition: Definition
  execute: Execute
}
export const flowSchema = z.object({
  schemaVersion: z.literal('1.0'),
  id: z.string().min(1),
  name: z.string().min(1),
  viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number().positive() }).optional(),
  nodes: z.array(
    z.object({
      id: z.string().min(1),
      type: z.string(),
      version: z.string(),
      label: z.string().optional(),
      position: z.object({ x: z.number(), y: z.number() }),
      config: z.record(z.string(), z.string()),
    }),
  ),
  edges: z.array(
    z.object({
      id: z.string().min(1),
      source: z.string(),
      target: z.string(),
      sourcePort: z.string(),
      targetPort: z.string(),
    }),
  ),
})
export type Flow = z.infer<typeof flowSchema>
export type FlowNode = Flow['nodes'][number]
export type Wire = Flow['edges'][number]
export type State = 'running' | 'success' | 'failed' | 'skipped' | 'cancelled'
export interface RunEvent {
  nodeId: string
  state: State
  time: number
  message: string
  duration?: number
  preview?: string
  artifact?: string
}
export interface DesktopAPI {
  restore(): Promise<Flow | null>
  remember(flow: Flow): Promise<void>
  save(flow: Flow): Promise<boolean>
  open(): Promise<Flow | null>
  run(flow: Flow): Promise<'success' | 'failed' | 'cancelled'>
  stop(): Promise<void>
  showOutputs(): Promise<void>
  onEvent(cb: (event: RunEvent) => void): () => void
}
