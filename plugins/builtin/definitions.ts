import type { Definition, Flow, FlowNode } from '../../packages/node-sdk'

const text = { id: 'text', label: '文本', type: 'text' } as const
const json = { id: 'json', label: 'JSON', type: 'json' } as const
const rows = { id: 'rows', label: '记录', type: 'rows' } as const
export const sampleUrl = 'sample://catalog'
export const definitions: Definition[] = [
  {
    type: 'core.string',
    version: '1.0.0',
    name: '字符串输入',
    category: '输入与请求',
    color: 'teal',
    description: '提供文本或请求地址',
    inputs: [],
    outputs: [text],
    fields: [
      {
        key: 'value',
        label: '文本内容',
        initial: sampleUrl,
        control: 'textarea',
        hint: '输入文本、HTTP 地址或本机示例地址 sample://catalog。',
      },
    ],
  },
  {
    type: 'core.http',
    version: '1.0.0',
    name: 'HTTP 请求',
    category: '输入与请求',
    color: 'blue',
    description: '从接口获取响应',
    inputs: [{ ...text, label: '地址' }],
    outputs: [{ ...text, label: '响应' }],
    fields: [
      {
        key: 'method',
        label: '请求方法',
        initial: 'GET',
        control: 'select',
        options: [
          ['GET', 'GET'],
          ['POST', 'POST（空请求体）'],
        ],
      },
      { key: 'timeout', label: '超时（毫秒）', initial: '15000' },
    ],
  },
  {
    type: 'core.json',
    version: '1.0.0',
    name: 'JSON 解析',
    category: '数据处理',
    color: 'orange',
    description: '解析文本并提取数据',
    inputs: [text],
    outputs: [json],
    fields: [
      {
        key: 'path',
        label: '取值路径',
        initial: '',
        hint: '留空返回完整 JSON，可用点号提取嵌套字段，例如 data.items。',
      },
    ],
  },
  {
    type: 'core.filter',
    version: '1.0.0',
    name: '数据过滤',
    category: '数据处理',
    color: 'purple',
    description: '保留满足条件的记录',
    inputs: [json],
    outputs: [rows],
    fields: [
      { key: 'field', label: '筛选字段', initial: 'price' },
      {
        key: 'operator',
        label: '比较运算符',
        initial: 'gte',
        control: 'select',
        options: [
          ['gte', '大于等于（≥）'],
          ['lte', '小于等于（≤）'],
          ['eq', '等于（=）'],
          ['contains', '包含文本'],
        ],
      },
      { key: 'value', label: '比较值', initial: '100' },
    ],
  },
  {
    type: 'core.sqlite',
    version: '1.0.0',
    name: 'SQLite 写入',
    category: '存储与导出',
    color: 'indigo',
    description: '追加记录至本地数据库',
    inputs: [rows],
    outputs: [rows],
    fields: [
      { key: 'file', label: '数据库文件名', initial: 'catalog.sqlite' },
      { key: 'table', label: '数据表', initial: 'products', hint: '每条记录以 JSON 保存在 data 列中。' },
    ],
  },
  {
    type: 'core.csv',
    version: '1.0.0',
    name: 'CSV 导出',
    category: '存储与导出',
    color: 'green',
    description: '生成表格文件',
    inputs: [rows],
    outputs: [],
    fields: [
      {
        key: 'file',
        label: 'CSV 文件名',
        initial: 'catalog.csv',
        hint: '每次运行生成独立文件，使用 UTF-8 编码。',
      },
    ],
  },
]
export const catalog = new Map(definitions.map((def) => [def.type, def]))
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
export function sampleFlow(): Flow {
  const nodes = definitions.map((def, i) => createNode(def.type, (i % 3) * 284, Math.floor(i / 3) * 236))
  return {
    id: crypto.randomUUID(),
    name: '商品数据处理',
    schemaVersion: '1.0',
    nodes,
    edges: nodes
      .slice(1)
      .map((n, i) => ({
        id: crypto.randomUUID(),
        source: nodes[i].id,
        target: n.id,
        sourcePort: definitions[i].outputs[0].id,
        targetPort: definitions[i + 1].inputs[0].id,
      })),
  }
}
export function summary(n: FlowNode): string {
  const c = n.config
  switch (n.type) {
    case 'core.string':
      return c.value || '空字符串'
    case 'core.http':
      return c.method + ' · ' + c.timeout + ' ms'
    case 'core.json':
      return c.path || '$（根节点）'
    case 'core.filter':
      return (
        c.field + ' ' + ({ gte: '≥', lte: '≤', eq: '=', contains: '包含' }[c.operator] || '') + ' ' + c.value
      )
    case 'core.sqlite':
      return c.file + ' / ' + c.table
    default:
      return c.file
  }
}
