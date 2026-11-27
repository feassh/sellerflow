import type { Definition, FlowNode } from '../packages/node-sdk'
import {
  definitions as coreDefinitions,
  sampleFlow,
  summary as coreSummary,
} from './builtin/definitions'
import {
  AMAZON_GROUP_NAME,
  amazonDefinitions,
  amazonRankingFlow,
  amazonSummary,
} from './amazon/definitions'

export const CORE_GROUP_NAME = '内置核心节点'

export interface LibraryGroupSpec {
  id: string
  name: string
  icon: 'core' | 'amazon'
  categories: string[]
  definitions: Definition[]
}

const taggedCoreDefinitions: Definition[] = coreDefinitions.map((d) => ({
  ...d,
  group: CORE_GROUP_NAME,
}))

export const libraryGroupSpecs: LibraryGroupSpec[] = [
  {
    id: 'builtin-core',
    name: CORE_GROUP_NAME,
    icon: 'core',
    categories: ['输入与请求', '数据处理', '存储与导出'],
    definitions: taggedCoreDefinitions,
  },
  {
    id: 'builtin-amazon',
    name: AMAZON_GROUP_NAME,
    icon: 'amazon',
    categories: ['账号与会话', '排行榜采集', '数据补全', '数据存储'],
    definitions: amazonDefinitions,
  },
]

export const definitions: Definition[] = [
  ...taggedCoreDefinitions,
  ...amazonDefinitions,
]

export const catalog = new Map<string, Definition>(definitions.map((d) => [d.type, d]))

export function createNode(type: string, x: number, y: number): FlowNode {
  const def = catalog.get(type)!
  return {
    id: crypto.randomUUID(),
    type,
    version: def.version,
    position: { x, y },
    config: Object.fromEntries(def.fields.map((f) => [f.key, f.initial])),
  }
}

export function summary(n: FlowNode): string {
  return amazonSummary(n) ?? coreSummary(n)
}

export { sampleFlow, amazonRankingFlow }
