import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { runWorkflow } from '../packages/workflow-core/engine'
import { validateFlow } from '../packages/workflow-core/graph'
import { builtins } from '../plugins/builtin'
import { sampleFlow, catalog, createNode } from '../plugins/builtin/definitions'
import { createServices } from '../apps/workflow-worker/services'
import { readFlow, writeFlow } from '../apps/desktop/storage'
import type { RunEvent } from '../packages/node-sdk'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'seller-flow-test-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})
describe('six-node workflow', () => {
  it('runs real HTTP and verifies both artifacts after an aflow round trip', async () => {
    const flow = sampleFlow(),
      path = join(dir, 'sample.aflow')
    flow.viewport = { x: 21, y: 22, zoom: 0.75 }
    await writeFlow(path, flow)
    const actual = await readFlow(path)
    expect(actual).toEqual(flow)
    const events: RunEvent[] = []
    const result = await runWorkflow(
      actual,
      builtins,
      createServices(dir, 'test'),
      new AbortController().signal,
      (e) => events.push(e),
    )
    expect(result, events.find((e) => e.state === 'failed')?.message).toBe('success')
    const done = events.filter((e) => e.state === 'success')
    expect(done).toHaveLength(6)
    const db = new DatabaseSync(done[4].artifact!)
    try {
      expect(
        db
          .prepare("SELECT json_extract(data,'$.price') AS price FROM products ORDER BY id")
          .all()
          .map((r) => r.price),
      ).toEqual([129, 269, 159])
    } finally {
      db.close()
    }
    const csv = await readFile(done[5].artifact!, 'utf8')
    expect(csv).toContain('"SF-103","无线键盘","269","18"')
    expect(csv).not.toContain('SF-102')
    expect(done[3].preview).toContain('SF-104')
  })
  it('rejects cycles, invalid ports and duplicate inputs; permits incomplete drafts', () => {
    const flow = sampleFlow()
    expect(() => validateFlow({ ...flow, edges: [] }, catalog)).not.toThrow()
    expect(() => validateFlow({ ...flow, edges: [] }, catalog, true)).toThrow('缺少输入')
    expect(() =>
      validateFlow({ ...flow, edges: [...flow.edges, { ...flow.edges[0], id: 'extra' }] }, catalog),
    ).toThrow('已有连线')
    expect(() =>
      validateFlow({ ...flow, edges: [{ ...flow.edges[0], targetPort: 'absent' }] }, catalog),
    ).toThrow('端口')
    expect(() =>
      validateFlow(
        { ...flow, edges: [{ ...flow.edges[0], source: flow.nodes[1].id, sourcePort: 'text' }] },
        catalog,
      ),
    ).toThrow('循环')
  })
  it('blocks dependent nodes on errors while another branch completes', async () => {
    const flow = sampleFlow(),
      events: RunEvent[] = []
    flow.nodes[0].config.value = 'invalid url'
    const independent = createNode('core.string', 0, 0)
    flow.nodes.push(independent)
    expect(
      await runWorkflow(flow, builtins, createServices(dir, 'failure'), new AbortController().signal, (e) =>
        events.push(e),
      ),
    ).toBe('failed')
    expect(events.find((e) => e.nodeId === independent.id && e.state === 'success')).toBeTruthy()
    expect(events.filter((e) => e.state === 'failed')).toHaveLength(1)
    expect(events.filter((e) => e.state === 'skipped')).toHaveLength(4)
  })
  it('cancels downstream nodes', async () => {
    const flow = sampleFlow(),
      events: RunEvent[] = [],
      cancel = new AbortController()
    const status = await runWorkflow(flow, builtins, createServices(dir, 'stop'), cancel.signal, (e) => {
      events.push(e)
      if (e.state === 'success') cancel.abort()
    })
    expect(status).toBe('cancelled')
    expect(events.filter((e) => e.state === 'cancelled')).toHaveLength(5)
  })
  it('waits for both parents and routes named ports independently of node order', async () => {
    const a = createNode('core.string', 0, 0),
      b = createNode('core.string', 0, 80)
    a.config.value = 'left'
    b.config.value = 'right'
    const joinNode = { ...createNode('core.string', 200, 0), type: 'test.join' }
    const registry = new Map(builtins)
    registry.set('test.join', {
      definition: {
        ...catalog.get('core.string')!,
        type: 'test.join',
        inputs: [
          { id: 'a', label: 'A', type: 'text' },
          { id: 'b', label: 'B', type: 'text' },
        ],
      },
      execute: async (inputs) => ({ outputs: { text: inputs.a + ' / ' + inputs.b } }),
    })
    const flow = {
      ...sampleFlow(),
      nodes: [joinNode, b, a],
      edges: [a, b].map((n, i) => ({
        id: n.id,
        source: n.id,
        target: joinNode.id,
        sourcePort: 'text',
        targetPort: i ? 'b' : 'a',
      })),
    }
    const events: RunEvent[] = []
    expect(
      await runWorkflow(flow, registry, createServices(dir, 'join'), new AbortController().signal, (e) =>
        events.push(e),
      ),
    ).toBe('success')
    expect(events.slice(0, 2).map((e) => e.state)).toEqual(['running', 'running'])
    expect(events.at(-1)?.preview).toBe('left / right')
  })
  it('handles quoted CSV fields and empty results, and keeps sibling files distinct', async () => {
    const svc = createServices(dir, 'export')
    const [a, b] = await Promise.all([
      svc.exportCsv('a.csv', [{ text: 'a,"b"' }]),
      svc.exportCsv('a.csv', []),
    ])
    expect(a).not.toBe(b)
    expect(await readFile(a, 'utf8')).toContain('"a,""b"""')
    expect(await readFile(b, 'utf8')).toBe('\uFEFF')
    await expect(svc.writeDatabase('../a.sqlite', 'test', [])).rejects.toThrow()
  })
})
