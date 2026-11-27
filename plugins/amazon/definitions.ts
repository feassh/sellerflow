import type { Definition, Flow, FlowNode } from '../../packages/node-sdk'

const accountPort = { id: 'account', label: '账号会话', type: 'account' } as const
const sessionPort = { id: 'session', label: '站点会话', type: 'session' } as const
const rowsPort = { id: 'rows', label: '商品流', type: 'rows' } as const

export const AMAZON_GROUP_NAME = '内置亚马逊节点'

export const amazonDefinitions: Definition[] = [
  {
    type: 'amazon.sellersprite_account',
    version: '1.0.0',
    name: '卖家精灵账号',
    group: AMAZON_GROUP_NAME,
    category: '账号与会话',
    color: 'orange',
    description: '前置登录卖家精灵并支持多账号轮换',
    inputs: [],
    outputs: [accountPort],
    fields: [
      {
        key: 'accounts',
        label: '账号列表',
        initial: '',
        control: 'textarea',
        hint: '每行一个账号，格式为「邮箱,密码」或「邮箱:密码」（支持明文或 32 位 MD5）。多账号在 Token 失效时自动轮换。',
      },
      {
        key: 'verifyOnStart',
        label: '启动前登录校验',
        initial: 'yes',
        control: 'select',
        options: [
          ['yes', '启动时立即登录校验（推荐）'],
          ['no', '仅校验格式，采集补全时再登录'],
        ],
      },
    ],
  },
  {
    type: 'amazon.session',
    version: '1.0.0',
    name: '亚马逊站点会话',
    group: AMAZON_GROUP_NAME,
    category: '账号与会话',
    color: 'blue',
    description: '获取站点 Cookie 与本地配送地址',
    inputs: [{ ...accountPort, optional: true }],
    outputs: [sessionPort],
    fields: [
      {
        key: 'marketplace',
        label: '目标站点',
        initial: 'JP',
        control: 'select',
        options: [
          ['JP', '日本站 (Amazon.co.jp)'],
          ['US', '美国站 (Amazon.com)'],
          ['UK', '英国站 (Amazon.co.uk)'],
          ['DE', '德国站 (Amazon.de)'],
        ],
      },
      {
        key: 'zipCode',
        label: '配送邮编（可选）',
        initial: '',
        hint: '留空使用站点默认邮编（JP: 169-0074 / US: 10001 / UK: SW1A 1AA / DE: 10115）。',
      },
      {
        key: 'minDelay',
        label: '最小请求间隔（秒）',
        initial: '1.5',
      },
      {
        key: 'maxDelay',
        label: '最大请求间隔（秒）',
        initial: '3.5',
      },
    ],
  },
  {
    type: 'amazon.ranking_crawler',
    version: '1.0.0',
    name: '亚马逊排行榜采集',
    group: AMAZON_GROUP_NAME,
    category: '排行榜采集',
    color: 'teal',
    description: '递归 DFS 持续遍历全级类目与分页',
    inputs: [sessionPort],
    outputs: [rowsPort],
    fields: [
      {
        key: 'taskType',
        label: '排行榜类型',
        initial: 'best_sellers',
        control: 'select',
        options: [
          ['best_sellers', '销售排行榜 (Best Sellers)'],
          ['new_releases', '新品排行榜 (New Releases)'],
        ],
      },
      {
        key: 'categoryFilter',
        label: '顶级类目筛选（可选）',
        initial: '',
        control: 'textarea',
        hint: '留空采集全部顶级分类；每行填写一个关键词，仅遍历名称匹配的顶级分类。',
      },
      {
        key: 'maxDepth',
        label: '最大递归深度',
        initial: '10',
        hint: '第 1 层作为导航入口向下递归，第 2 层起抓取商品与分页。',
      },
      {
        key: 'maxPagesPerCategory',
        label: '单类目最大页数',
        initial: '0',
        hint: '填 0 表示持续抓取该类目全部分页直到结束。',
      },
      {
        key: 'cooldownMinutes',
        label: '风控冷却重试（分钟）',
        initial: '10',
        hint: '遭遇风控或网络异常时等待冷却后从断点继续重试，填 0 表示不冷却直接报错。',
      },
    ],
  },
  {
    type: 'amazon.sellersprite_enrich',
    version: '1.0.0',
    name: '卖家精灵竞品补全',
    group: AMAZON_GROUP_NAME,
    category: '数据补全',
    color: 'purple',
    description: '逐批补全月销量、上架时间与 BSR',
    inputs: [rowsPort, { ...accountPort, optional: true }],
    outputs: [rowsPort],
    fields: [
      {
        key: 'onError',
        label: '接口异常策略',
        initial: 'continue',
        control: 'select',
        options: [
          ['continue', '保留亚马逊基础数据继续（推荐）'],
          ['abort', '立即中止任务'],
        ],
        hint: '账号全部失效时无论策略如何都会中止任务。若上游已前置卖家精灵账号则自动复用，无需重复连线。',
      },
    ],
  },
  {
    type: 'amazon.delivery_detail',
    version: '1.0.0',
    name: '配送天数采集',
    group: AMAZON_GROUP_NAME,
    category: '数据补全',
    color: 'indigo',
    description: '并发抓取详情页并解析配送天数',
    inputs: [rowsPort, { ...sessionPort, optional: true }],
    outputs: [rowsPort],
    fields: [
      {
        key: 'concurrency',
        label: '详情并发数',
        initial: '5',
        hint: '建议 1–10；过高容易触发亚马逊详情页风控。',
      },
      {
        key: 'cooldownMinutes',
        label: '风控冷却重试（分钟）',
        initial: '10',
        hint: '触发风控时等待冷却后自动从当前商品重试，填 0 表示不冷却直接标记失败。',
      },
    ],
  },
  {
    type: 'amazon.sqlite_store',
    version: '1.0.0',
    name: '亚马逊 SQLite 入库',
    group: AMAZON_GROUP_NAME,
    category: '数据存储',
    color: 'green',
    description: '实时写入任务、商品主表与 BSR 排名',
    inputs: [rowsPort],
    outputs: [rowsPort],
    fields: [
      {
        key: 'file',
        label: '数据库文件名',
        initial: 'amazon-ranking.sqlite',
        hint: '自动建表 crawl_tasks、crawled_products、product_bsr_ranks，按任务与 ASIN 去重更新。',
      },
      {
        key: 'taskName',
        label: '任务名称（可选）',
        initial: '',
        hint: '留空自动按当前时间戳生成任务名。',
      },
    ],
  },
]

const amazonCatalog = new Map(amazonDefinitions.map((d) => [d.type, d]))

export function amazonSummary(n: FlowNode): string | null {
  const c = n.config
  switch (n.type) {
    case 'amazon.sellersprite_account': {
      const count = (c.accounts || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#')).length
      return count > 0 ? `已配置 ${count} 个账号` : '请填写卖家精灵账号'
    }
    case 'amazon.session':
      return `${c.marketplace || 'JP'} · ${c.zipCode || '默认邮编'} · ${c.minDelay}-${c.maxDelay}s`
    case 'amazon.ranking_crawler': {
      const typeLabel = c.taskType === 'new_releases' ? '新品榜' : '销售榜'
      const pages = c.maxPagesPerCategory === '0' ? '全部分页' : `最多 ${c.maxPagesPerCategory} 页`
      return `${typeLabel} · DFS≤${c.maxDepth} · ${pages}`
    }
    case 'amazon.sellersprite_enrich':
      return c.onError === 'abort' ? '失败中止' : '流式补全 · 失败降级'
    case 'amazon.delivery_detail':
      return `并发 ${c.concurrency} · 冷却 ${c.cooldownMinutes}m`
    case 'amazon.sqlite_store':
      return c.taskName ? `${c.file} / ${c.taskName}` : c.file
    default:
      return null
  }
}

export function createAmazonNode(type: string, x: number, y: number): FlowNode {
  const def = amazonCatalog.get(type)!
  return {
    id: crypto.randomUUID(),
    type,
    version: def.version,
    position: { x, y },
    config: Object.fromEntries(def.fields.map((f) => [f.key, f.initial])),
  }
}

export function amazonRankingFlow(): Flow {
  const order = [
    'amazon.sellersprite_account',
    'amazon.session',
    'amazon.ranking_crawler',
    'amazon.sellersprite_enrich',
    'amazon.delivery_detail',
    'amazon.sqlite_store',
  ]
  const nodes = order.map((type, i) =>
    createAmazonNode(type, (i % 3) * 284, Math.floor(i / 3) * 236),
  )
  const wires: [number, number, string, string][] = [
    [0, 1, 'account', 'account'],
    [1, 2, 'session', 'session'],
    [2, 3, 'rows', 'rows'],
    [3, 4, 'rows', 'rows'],
    [4, 5, 'rows', 'rows'],
  ]
  return {
    id: crypto.randomUUID(),
    name: '亚马逊排行榜持续采集',
    schemaVersion: '1.0',
    nodes,
    edges: wires.map(([src, dst, sp, tp]) => ({
      id: crypto.randomUUID(),
      source: nodes[src].id,
      target: nodes[dst].id,
      sourcePort: sp,
      targetPort: tp,
    })),
  }
}
