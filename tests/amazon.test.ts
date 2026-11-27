import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { runWorkflow } from '../packages/workflow-core/engine'
import { validateFlow } from '../packages/workflow-core/graph'
import { allNodes } from '../plugins/all'
import { catalog, amazonRankingFlow, createNode } from '../plugins/registry'
import { calculateSellerSpriteTk, calculateBusinessTk } from '../plugins/amazon/signature'
import { parseAmazonDeliveryDetailHtml } from '../plugins/amazon/parser'
import { createServices } from '../apps/workflow-worker/services'
import type { RunEvent } from '../packages/node-sdk'

let dir: string
let mockServer: Server | undefined

async function startMockServer(
  handler: RequestListener,
): Promise<{ url: string; server: Server }> {
  const server = createServer(handler)
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return { url: `http://127.0.0.1:${port}`, server }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'seller-flow-amazon-'))
})

afterEach(async () => {
  delete process.env.SELLER_FLOW_AMAZON_BASE_URL
  delete process.env.SELLER_FLOW_SELLERSPRITE_LOGIN_URL
  delete process.env.SELLER_FLOW_SELLERSPRITE_EXT_URL
  if (mockServer) {
    mockServer.close()
    mockServer.closeAllConnections()
    mockServer = undefined
  }
  await rm(dir, { recursive: true, force: true })
})

describe('amazon ranking plugin', () => {
  it('computes deterministic SellerSprite tk signatures and parses delivery dates across locales', () => {
    const tk1 = calculateSellerSpriteTk('demo@example.com' + 'e10adc3949ba59abbe56e057f20f883e')
    expect(tk1).toMatch(/^\d+\.\d+$/)
    const biz = calculateBusinessTk('/v2/extension/competitor-lookup/quick-view/JP', {
      asins: 'B0TEST0001,B0TEST0002',
    })
    expect(biz.stringToSign).toBe('B0TEST0001,B0TEST0002')
    expect(biz.tk).toMatch(/^\d+\.\d+$/)

    const refNow = new Date('2026-11-25T03:00:00Z')
    const jpTomorrow = parseAmazonDeliveryDetailHtml(
      '<div id="mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE_LARGE">明日中にお届け</div>',
      'JP',
      refNow,
    )
    expect(jpTomorrow.deliveryDays).toBe('1')

    const jpRange = parseAmazonDeliveryDetailHtml(
      '<div id="deliveryBlockMessage">11月28日 - 11月30日 にお届け</div>',
      'JP',
      refNow,
    )
    expect(jpRange.deliveryDays).toBe('3-5')

    const usDate = parseAmazonDeliveryDetailHtml(
      '<span data-csa-c-delivery-time="November 29"></span>',
      'US',
      refNow,
    )
    expect(usDate.deliveryDays).toBe('4')
  })

  it('validates amazon ranking template and rejects missing SellerSprite accounts', async () => {
    const flow = amazonRankingFlow()
    expect(() => validateFlow(flow, catalog, true)).not.toThrow()

    const events: RunEvent[] = []
    const status = await runWorkflow(
      flow,
      allNodes,
      createServices(dir, 'no-account'),
      new AbortController().signal,
      (e) => events.push(e),
    )
    expect(status).toBe('failed')
    expect(events.find((e) => e.state === 'failed')?.message).toContain('卖家精灵账号')
    expect(events.filter((e) => e.state === 'skipped')).toHaveLength(5)
  })

  it('streams full DFS ranking crawl -> SellerSprite rotation -> delivery detail -> SQLite store', async () => {
    let quickViewCalls = 0
    let loginCalls = 0
    const { url, server } = await startMockServer((req, res) => {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1')
      const path = parsed.pathname

      if (path === '/v2/extension/signin') {
        loginCalls++
        const email = parsed.searchParams.get('email')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        if (email === 'bad@test.com') {
          res.end(JSON.stringify({ code: 'ERR_AUTH', message: '密码错误' }))
          return
        }
        res.end(JSON.stringify({ code: 'OK', data: { token: 'token-' + loginCalls } }))
        return
      }

      if (path.startsWith('/v2/extension/competitor-lookup/quick-view/')) {
        quickViewCalls++
        res.writeHead(200, { 'Content-Type': 'application/json' })
        // First call forces token re-authorization rotation
        if (quickViewCalls === 1) {
          res.end(JSON.stringify({ code: 'ERR_NEED_RE_AUTHORIZED', message: 'token expired' }))
          return
        }
        const asins = (parsed.searchParams.get('asins') || '').split(',').filter(Boolean)
        res.end(
          JSON.stringify({
            code: 'OK',
            data: {
              items: asins.map((asin, idx) => ({
                asin,
                seller_type: idx % 2 === 0 ? 'FBA' : 'AMZ',
                units: 500 + idx * 100,
                available: 1700000000000,
                bsrList: [
                  {
                    rank: 10 + idx,
                    main: true,
                    id: 'sports',
                    label: 'Sports',
                    text: 'Sports & Outdoors',
                    href: '/gp/bestsellers/sports',
                  },
                ],
              })),
            },
          }),
        )
        return
      }

      if (path === '/s') {
        res.writeHead(200, {
          'Content-Type': 'text/html;charset=utf-8',
          'Set-Cookie': ['session-id=111-2222222-3333333; Path=/'],
        })
        res.end('<html>&quot;anti-csrftoken-a2z&quot;:&quot;csrf-1&quot;</html>')
        return
      }

      if (path === '/portal-migration/hz/glow/get-rendered-address-selections') {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
        res.end('<script>var x = { CSRF_TOKEN : "csrf-2" };</script>')
        return
      }

      if (path === '/portal-migration/hz/glow/address-change') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': ['ubid-acbjp=999-8888888-7777777; Path=/'],
        })
        res.end(JSON.stringify({ address: { countryCode: 'JP', state: 'Tokyo', city: 'Shinjuku' } }))
        return
      }

      if (path === '/ranking') {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
        res.end(`
          <ul class="a-unordered-list a-nostyle a-vertical _p13n-zg-nav-tree-all_style_zg-browse-group__88fbz">
            <li><a href="/gp/bestsellers/sports">スポーツ＆アウトドア</a></li>
            <li><a href="/gp/bestsellers/kitchen">ホーム＆キッチン</a></li>
          </ul>
        `)
        return
      }

      if (path === '/gp/bestsellers/sports') {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
        res.end(`
          <div id="zg-left-col">
            <ul>
              <li>
                <span aria-current="page">スポーツ＆アウトドア</span>
                <ul>
                  <li><div class="a-list-item"><a href="/gp/bestsellers/sports/camping">キャンプ</a></div></li>
                  <li><div class="a-list-item"><a href="/gp/bestsellers/sports/fitness">フィットネス</a></div></li>
                </ul>
              </li>
            </ul>
          </div>
        `)
        return
      }

      if (path === '/gp/bestsellers/sports/camping') {
        const pg = parsed.searchParams.get('pg') || '1'
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
        if (pg === '1') {
          res.end(`
            <div id="p13n-asin-index-0" class="p13n-grid-content">
              <div data-asin="B0CAMP0001">
                <span class="zg-bdg-text">#1</span>
                <a class="a-link-normal aok-block" role="link" href="/dp/B0CAMP0001">Camping Tent</a>
                <span class="p13n-sc-price">￥4,980</span>
                <img class="p13n-product-image" src="https://img/tent.jpg" />
              </div>
            </div>
            <nav aria-label="pagination"><ul class="a-pagination">
              <li class="a-selected"><a aria-current="page" href="?pg=1">1</a></li>
              <li class="a-last"><a href="/gp/bestsellers/sports/camping?pg=2">Next</a></li>
            </ul></nav>
          `)
        } else {
          res.end(`
            <div id="p13n-asin-index-0" class="p13n-grid-content">
              <div data-asin="B0CAMP0002">
                <span class="zg-bdg-text">#2</span>
                <a class="a-link-normal aok-block" role="link" href="/dp/B0CAMP0002">Sleeping Bag</a>
                <span class="p13n-sc-price">￥2,680</span>
                <img class="p13n-product-image" src="https://img/bag.jpg" />
              </div>
            </div>
            <nav aria-label="pagination"><ul class="a-pagination">
              <li><a href="?pg=1">1</a></li>
              <li class="a-selected"><a aria-current="page" href="?pg=2">2</a></li>
              <li class="a-last a-disabled"><span>Next</span></li>
            </ul></nav>
          `)
        }
        return
      }

      if (path === '/gp/bestsellers/sports/fitness') {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
        // Deliberately overlaps B0CAMP0001 to verify category merging in SQLite
        res.end(`
          <div id="p13n-asin-index-0" class="p13n-grid-content">
            <div data-asin="B0CAMP0001">
              <span class="zg-bdg-text">#5</span>
              <a class="a-link-normal aok-block" role="link" href="/dp/B0CAMP0001">Camping Tent</a>
              <span class="p13n-sc-price">￥4,980</span>
              <img class="p13n-product-image" src="https://img/tent.jpg" />
            </div>
          </div>
        `)
        return
      }

      if (path.startsWith('/dp/')) {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
        res.end(
          '<div id="mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE_LARGE">明日中にお届け</div>',
        )
        return
      }

      res.writeHead(404)
      res.end('Not Found')
    })
    mockServer = server

    process.env.SELLER_FLOW_AMAZON_BASE_URL = url
    process.env.SELLER_FLOW_SELLERSPRITE_LOGIN_URL = `${url}/v2/extension/signin`
    process.env.SELLER_FLOW_SELLERSPRITE_EXT_URL = url

    const flow = amazonRankingFlow()
    // Configure accounts (1 bad + 1 good to verify rotation), 0 delay, filter to Sports category
    flow.nodes[0].config.accounts = 'bad@test.com,wrongpass\ngood@test.com,secret123'
    flow.nodes[1].config.minDelay = '0'
    flow.nodes[1].config.maxDelay = '0'
    flow.nodes[2].config.categoryFilter = 'スポーツ'
    flow.nodes[2].config.cooldownMinutes = '0'
    flow.nodes[4].config.concurrency = '2'
    flow.nodes[4].config.cooldownMinutes = '0'
    flow.nodes[5].config.file = 'amazon-e2e.sqlite'
    flow.nodes[5].config.taskName = 'test-run-01'

    const events: RunEvent[] = []
    const result = await runWorkflow(
      flow,
      allNodes,
      createServices(dir, 'amazon-run'),
      new AbortController().signal,
      (e) => events.push(e),
    )

    expect(result, events.find((e) => e.state === 'failed')?.message).toBe('success')
    expect(loginCalls).toBeGreaterThanOrEqual(3) // 1 bad + 1 good initial + 1 re-auth after ERR_NEED_RE_AUTHORIZED
    expect(quickViewCalls).toBeGreaterThanOrEqual(4) // 1 expired + 3 real page batches

    const storeDone = events.find((e) => e.nodeId === flow.nodes[5].id && e.state === 'success')
    expect(storeDone?.artifact).toBeTruthy()

    const db = new DatabaseSync(storeDone!.artifact!)
    try {
      const task = db
        .prepare('SELECT task_name, task_type, marketplace, status FROM crawl_tasks WHERE task_name = ?')
        .get('test-run-01') as Record<string, unknown>
      expect(task).toEqual({
        task_name: 'test-run-01',
        task_type: 'best_sellers',
        marketplace: 'JP',
        status: 'completed',
      })

      const products = db
        .prepare(
          'SELECT asin, price_amount, currency, category_name, seller_type, sellersprite_units, has_sellersprite_data, delivery_days, has_delivery_detail FROM crawled_products ORDER BY asin',
        )
        .all() as Array<Record<string, unknown>>
      expect(products).toHaveLength(2)
      expect(products[0]).toMatchObject({
        asin: 'B0CAMP0001',
        price_amount: 4980,
        currency: 'JPY',
        seller_type: 'FBA',
        sellersprite_units: 500,
        has_sellersprite_data: 1,
        delivery_days: '1',
        has_delivery_detail: 1,
      })
      expect(String(products[0].category_name)).toContain('キャンプ')
      expect(String(products[0].category_name)).toContain('フィットネス')
      expect(products[1]).toMatchObject({
        asin: 'B0CAMP0002',
        price_amount: 2680,
        currency: 'JPY',
        has_sellersprite_data: 1,
        delivery_days: '1',
      })

      const bsrCount = (
        db.prepare('SELECT COUNT(*) AS cnt FROM product_bsr_ranks').get() as { cnt: number }
      ).cnt
      expect(bsrCount).toBe(2)
    } finally {
      db.close()
    }
  })

  it('streams Amazon crawler directly into core.sqlite node', async () => {
    const { url, server } = await startMockServer((req, res) => {
      const path = new URL(req.url || '/', 'http://127.0.0.1').pathname
      if (path === '/ranking') {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
        res.end(
          '<ul class="_p13n-zg-nav-tree-all_style_zg-browse-group__88fbz"><li><a href="/cat1">Cat1</a></li></ul>',
        )
        return
      }
      if (path === '/cat1') {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
        res.end(
          '<div id="zg-left-col"><ul><li><span aria-current="page">Cat1</span><ul><li><div class="a-list-item"><a href="/cat1/sub">Sub1</a></div></li></ul></li></ul></div>',
        )
        return
      }
      if (path === '/cat1/sub') {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
        res.end(
          '<div id="p13n-asin-index-0" class="p13n-grid-content"><div data-asin="B0CORE0001"><span class="zg-bdg-text">#1</span><a class="a-link-normal aok-block" role="link" href="/dp/B0CORE0001">Direct Item</a><span class="p13n-sc-price">￥1,200</span></div></div>',
        )
        return
      }
      res.writeHead(404)
      res.end()
    })
    mockServer = server
    process.env.SELLER_FLOW_AMAZON_BASE_URL = url

    const sess = createNode('amazon.session', 0, 0)
    sess.config.minDelay = '0'
    sess.config.maxDelay = '0'
    const crawler = createNode('amazon.ranking_crawler', 280, 0)
    crawler.config.cooldownMinutes = '0'
    const coreSqlite = createNode('core.sqlite', 560, 0)
    coreSqlite.config.file = 'core-stream.sqlite'
    coreSqlite.config.table = 'amazon_items'

    const flow = {
      schemaVersion: '1.0' as const,
      id: 'stream-core-sqlite',
      name: 'Stream to Core SQLite',
      nodes: [sess, crawler, coreSqlite],
      edges: [
        { id: 'e1', source: sess.id, target: crawler.id, sourcePort: 'session', targetPort: 'session' },
        { id: 'e2', source: crawler.id, target: coreSqlite.id, sourcePort: 'rows', targetPort: 'rows' },
      ],
    }

    const events: RunEvent[] = []
    const status = await runWorkflow(
      flow,
      allNodes,
      createServices(dir, 'core-stream'),
      new AbortController().signal,
      (e) => events.push(e),
    )
    expect(status, events.find((e) => e.state === 'failed')?.message).toBe('success')
    const dbPath = events.find((e) => e.nodeId === coreSqlite.id && e.state === 'success')!.artifact!
    const db = new DatabaseSync(dbPath)
    try {
      const rows = db.prepare("SELECT json_extract(data,'$.asin') AS asin FROM amazon_items").all()
      expect(rows).toEqual([{ asin: 'B0CORE0001' }])
    } finally {
      db.close()
    }
  })
})
