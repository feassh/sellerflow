import {
  createBatchChannel,
  isRowStream,
  type Execute,
  type Implementation,
  type Row,
} from '../../packages/node-sdk'
import { catalog } from './definitions'

function records(value: unknown): Row[] {
  if (!Array.isArray(value) || !value.every((v) => v !== null && typeof v === 'object' && !Array.isArray(v)))
    throw new Error('此节点需要对象数组，请检查 JSON 取值路径')
  return value
}
function lookup(value: unknown, path: string): unknown {
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
    value = (value as Row)[key]
  }
  return value
}
function numeric(value: unknown): number {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return NaN
  return Number(value)
}
function filterRows(rows: Row[], c: Record<string, string>): Row[] {
  if (!c.field.trim()) throw new Error('请输入筛选字段')
  const number = numeric(c.value)
  if (['gte', 'lte'].includes(c.operator) && !Number.isFinite(number))
    throw new Error('比较值需要是有效数字')
  return rows.filter((row) => {
    const v = lookup(row, c.field)
    if (v === undefined) return false
    switch (c.operator) {
      case 'gte':
        return Number.isFinite(numeric(v)) && numeric(v) >= number
      case 'lte':
        return Number.isFinite(numeric(v)) && numeric(v) <= number
      case 'contains':
        return typeof v === 'string' && v.includes(c.value)
      case 'eq':
        return String(v) === c.value
      default:
        throw new Error('未知比较运算符')
    }
  })
}
const implementations: Record<string, Execute> = {
  'core.string': async (_, c) => ({ outputs: { text: c.value } }),
  'core.http': async (input, c, ctx) => {
    const ms = Number(c.timeout)
    if (!Number.isInteger(ms) || ms < 1 || ms > 300000) throw new Error('超时必须是 1–300000 毫秒之间的整数')
    return { outputs: { text: await ctx.services.request(String(input.text), c.method, ms, ctx.signal) } }
  },
  'core.json': async (input, c) => {
    let value: unknown
    try {
      value = JSON.parse(String(input.text))
    } catch {
      throw new Error('响应内容不是有效的 JSON')
    }
    if (c.path.trim()) value = lookup(value, c.path.trim())
    if (value === undefined) throw new Error('找不到 JSON 路径：' + c.path)
    return { outputs: { json: value } }
  },
  'core.filter': async (input, c, ctx) => {
    if (isRowStream(input.json)) {
      // Validate config upfront before opening downstream stream.
      filterRows([], c)
      const upstream = input.json.subscribe()
      const channel = createBatchChannel(input.json.meta)
      ctx.openStream({ rows: channel.stream })
      let totalIn = 0
      let totalOut = 0
      const previewSample: Row[] = []
      try {
        for await (const batch of upstream) {
          if (ctx.signal.aborted) throw ctx.signal.reason ?? new Error('运行已停止')
          totalIn += batch.rows.length
          const matched = filterRows(batch.rows, c)
          totalOut += matched.length
          if (matched.length > 0) {
            if (previewSample.length < 20) {
              previewSample.push(...matched.slice(0, 20 - previewSample.length))
            }
            await channel.push({ ...batch, rows: matched }, ctx.signal)
            ctx.log(`已过滤 ${totalIn} 条，保留 ${totalOut} 条`, { preview: previewSample })
          }
        }
        channel.close()
        return {
          outputs: { rows: channel.stream },
          message: `已过滤 ${totalIn} 条，保留 ${totalOut} 条`,
          preview: previewSample,
        }
      } catch (err) {
        channel.fail(err)
        throw err
      }
    }
    const rows = filterRows(records(input.json), c)
    return { outputs: { rows } }
  },
  'core.sqlite': async (input, c, ctx) => {
    if (isRowStream(input.rows)) {
      const upstream = input.rows.subscribe()
      const channel = createBatchChannel(input.rows.meta)
      ctx.openStream({ rows: channel.stream })
      let totalWritten = 0
      let artifactPath = ''
      const previewSample: Row[] = []
      try {
        for await (const batch of upstream) {
          if (ctx.signal.aborted) throw ctx.signal.reason ?? new Error('运行已停止')
          if (batch.rows.length > 0) {
            artifactPath = await ctx.services.writeDatabase(c.file, c.table, batch.rows)
            totalWritten += batch.rows.length
            if (previewSample.length < 20) {
              previewSample.push(...batch.rows.slice(0, 20 - previewSample.length))
            }
            ctx.log(`已写入 ${batch.rows.length} 条，累计 ${totalWritten} 条`, {
              preview: previewSample,
              artifact: artifactPath,
            })
            await channel.push(batch, ctx.signal)
          }
        }
        if (!artifactPath) {
          artifactPath = await ctx.services.writeDatabase(c.file, c.table, [])
        }
        channel.close()
        return {
          outputs: { rows: channel.stream },
          message: `共写入 ${totalWritten} 条记录`,
          preview: previewSample,
          artifact: artifactPath,
        }
      } catch (err) {
        channel.fail(err)
        throw err
      }
    }
    return {
      outputs: { rows: input.rows },
      artifact: await ctx.services.writeDatabase(c.file, c.table, records(input.rows)),
    }
  },
  'core.csv': async (input, c, ctx) => {
    if (isRowStream(input.rows)) {
      const upstream = input.rows.subscribe()
      const collected: Row[] = []
      for await (const batch of upstream) {
        if (ctx.signal.aborted) throw ctx.signal.reason ?? new Error('运行已停止')
        collected.push(...batch.rows)
        ctx.log(`已缓冲 ${collected.length} 条记录待导出`)
      }
      const artifact = await ctx.services.exportCsv(c.file, collected)
      return {
        outputs: {},
        message: `共导出 ${collected.length} 条记录`,
        preview: collected.slice(0, 20),
        artifact,
      }
    }
    return {
      outputs: {},
      preview: input.rows,
      artifact: await ctx.services.exportCsv(c.file, records(input.rows)),
    }
  },
}
export const builtins = new Map<string, Implementation>(
  Array.from(catalog, ([type, definition]) => [type, { definition, execute: implementations[type] }]),
)
