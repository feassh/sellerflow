import { DatabaseSync } from 'node:sqlite'
import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, writeFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { sampleUrl } from '../../plugins/builtin/definitions'
import type { Row, Services } from '../../packages/node-sdk'

const sample = [
  { sku: 'SF-101', name: '桌面收纳架', price: 129, stock: 24 },
  { sku: 'SF-102', name: '便携笔记本', price: 39, stock: 56 },
  { sku: 'SF-103', name: '无线键盘', price: 269, stock: 18 },
  { sku: 'SF-104', name: '铝合金支架', price: 159, stock: 32 },
]
function fileName(name: string, ext: RegExp) {
  if (
    !/^[\p{L}\p{N}_-][\p{L}\p{N} ._-]{0,100}$/u.test(name) ||
    !ext.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name)
  )
    throw new Error('请输入有效的文件名及扩展名')
  return name
}
async function request(address: string, method: string, timeout: number, signal: AbortSignal) {
  const server =
    address === sampleUrl
      ? createServer((req, res) => {
          res.writeHead(200, { 'Content-Type': 'application/json;charset=utf-8' })
          res.end(JSON.stringify(sample))
        })
      : undefined
  try {
    if (server) {
      await new Promise<void>((resolve, reject) =>
        server.once('error', reject).listen(0, '127.0.0.1', resolve),
      )
      address = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/catalog'
    }
    const url = new URL(address)
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('请输入 HTTP 或 HTTPS 地址')
    const response = await fetch(url, {
      method,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('HTTP ' + response.status + ' ' + response.statusText)
    }
    const reader = response.body?.getReader()
    if (!reader) return ''
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 10 * 1024 * 1024) {
        await reader.cancel()
        throw new Error('响应超过 10 MB')
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    server?.close()
    server?.closeAllConnections()
  }
}
function csvCell(value: unknown) {
  const text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)
  return '"' + text.replaceAll('"', '""') + '"'
}
export function createServices(root: string, runId: string): Services {
  return {
    outputDir: root,
    request,
    async writeDatabase(file, table, rows) {
      const path = join(root, fileName(file, /\.(sqlite|db)$/i))
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(table))
        throw new Error('表名仅支持英文字母、数字和下划线，且不能以数字开头')
      await mkdir(root, { recursive: true })
      const db = new DatabaseSync(path)
      try {
        db.exec('PRAGMA journal_mode=WAL')
        const orm = drizzle(async (statement, params) => {
          db.prepare(statement).run(...params)
          return { rows: [] }
        })
        const dataset = sqliteTable(table, {
          id: integer().primaryKey(),
          data: text({ mode: 'json' }).notNull(),
        })
        await orm.transaction(
          async (tx) => {
            await tx.run(
              sql`CREATE TABLE IF NOT EXISTS ${sql.identifier(table)} (id INTEGER PRIMARY KEY, data TEXT NOT NULL)`,
            )
            for (let i = 0; i < rows.length; i += 250) {
              await tx.insert(dataset).values(rows.slice(i, i + 250).map((data) => ({ data })))
            }
          },
          { behavior: 'immediate' },
        )
      } finally {
        db.close()
      }
      return path
    },
    async exportCsv(file, rows: Row[]) {
      const dir = join(root, runId)
      const name = fileName(file, /\.csv$/i)
      // A per-artifact directory allows sibling CSV nodes to share the same file name.
      const destination = join(dir, randomUUID().slice(0, 8))
      const path = join(destination, name)
      const keys = Array.from(new Set(rows.flatMap((row) => Object.keys(row))))
      const lines = keys.length
        ? [keys.map(csvCell).join(','), ...rows.map((row) => keys.map((k) => csvCell(row[k])).join(','))]
        : []
      await mkdir(destination, { recursive: true })
      try {
        await writeFile(path + '.tmp', '\uFEFF' + lines.join('\r\n') + (lines.length ? '\r\n' : ''), 'utf8')
        await rename(path + '.tmp', path)
      } finally {
        await rm(path + '.tmp', { force: true })
      }
      return path
    },
  }
}
