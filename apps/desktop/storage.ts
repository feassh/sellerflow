import { readFile, writeFile, rename, mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { validateFlow } from '../../packages/workflow-core/graph'
import { catalog } from '../../plugins/registry'
import type { Flow } from '../../packages/node-sdk'

export async function readFlow(path: string) {
  return validateFlow(JSON.parse(await readFile(path, 'utf8')), catalog)
}
export async function writeFlow(path: string, flow: Flow) {
  const valid = validateFlow(flow, catalog)
  await mkdir(dirname(path), { recursive: true })
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(valid, null, 2), 'utf8')
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}
