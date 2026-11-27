import {
  createBatchChannel,
  isRowStream,
  type Execute,
  type Implementation,
  type Row,
} from '../../packages/node-sdk'
import { AmazonHttpClient, retryWithRecovery } from './client'
import {
  CRAWL_TASK_TYPE_NAMES,
  createAmazonProductDetailUrl,
  createAmazonRankingUrl,
  createCompactTimestamp,
  getErrorMessage,
  isAbortError,
  resolveAmazonMarketplace,
  throwIfAborted,
  type AmazonMarketplace,
  type AmazonMarketplaceConfig,
  type CrawlTaskType,
} from './config'
import { amazonDefinitions } from './definitions'
import {
  parseAmazonDeliveryDetailHtml,
  parseAmazonPagination,
  parseAmazonRankingCategories,
  parseAmazonRankingChildCategories,
  parseAmazonRankingHtml,
  type AmazonCategory,
} from './parser'
import {
  SellerSpriteAuthenticationError,
  SellerSpriteSession,
  buildSellerSpriteDetailsByAsin,
  parseSellerSpriteAccounts,
  type ProductSellerSpriteData,
} from './sellersprite'
import { AmazonSqliteStore, type AmazonStoreProduct } from './storage'

export interface AmazonRuntimeSession {
  marketplace: AmazonMarketplace
  marketplaceConfig: AmazonMarketplaceConfig
  cookies: string
  address: string
  client: AmazonHttpClient
  accountSession?: SellerSpriteSession
}

interface AmazonStreamMeta extends Record<string, unknown> {
  session?: AmazonRuntimeSession
  accountSession?: SellerSpriteSession
  marketplace?: AmazonMarketplace
  taskType?: CrawlTaskType
}

function parseNonNegativeNumber(raw: string, label: string, fallback: number): number {
  const value = raw.trim() === '' ? fallback : Number(raw)
  if (!Number.isFinite(value) || value < 0) throw new Error(`${label}必须为非负数字`)
  return value
}

function parsePositiveInt(raw: string, label: string, min = 1, max = 100): number {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label}必须是 ${min}–${max} 之间的整数`)
  }
  return value
}

function toStoreProduct(row: Row, fallbackCategory = '未分类'): AmazonStoreProduct {
  const sellerSprite =
    row.sellerSprite && typeof row.sellerSprite === 'object'
      ? (row.sellerSprite as ProductSellerSpriteData)
      : undefined
  return {
    asin: String(row.asin ?? ''),
    rank: typeof row.rank === 'number' ? row.rank : Number(row.rank) || null,
    title: String(row.title ?? ''),
    price: String(row.price ?? ''),
    image: String(row.image ?? ''),
    productUrl: String(row.productUrl ?? ''),
    categoryName: String(row.categoryName ?? fallbackCategory),
    sellerSprite,
    deliveryDays:
      row.deliveryDays === undefined || row.deliveryDays === null ? null : String(row.deliveryDays),
    hasDeliveryDetail: row.hasDeliveryDetail === true || row.deliveryDays !== undefined,
  }
}

async function mapWithConcurrency<TItem, TResult>(
  items: TItem[],
  concurrency: number,
  signal: AbortSignal,
  handler: (item: TItem) => Promise<TResult>,
): Promise<TResult[]> {
  const results = new Array<TResult>(items.length)
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, concurrency), items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        throwIfAborted(signal)
        const idx = nextIndex++
        results[idx] = await handler(items[idx])
      }
    }),
  )
  return results
}

const implementations: Record<string, Execute> = {
  'amazon.sellersprite_account': async (_, c, ctx) => {
    const accounts = parseSellerSpriteAccounts(c.accounts || '')
    if (accounts.length === 0) {
      throw new Error('请先在「卖家精灵账号」节点中填写至少一个可用账号（邮箱,密码）')
    }
    const session = new SellerSpriteSession(accounts)
    if (c.verifyOnStart !== 'no') {
      await session.ensureSession((msg) => ctx.log(msg), ctx.signal)
    }
    return {
      outputs: { account: session },
      message:
        c.verifyOnStart !== 'no'
          ? `账号 [${session.getActiveUsername()}] 已登录就绪（共 ${accounts.length} 个备选）`
          : `已加载 ${accounts.length} 个卖家精灵账号`,
      preview: {
        activeAccount: session.getActiveUsername() || '(延迟登录)',
        totalAccounts: accounts.length,
        verified: c.verifyOnStart !== 'no',
      },
    }
  },

  'amazon.session': async (input, c, ctx) => {
    const marketplace = (c.marketplace || 'JP') as AmazonMarketplace
    const minDelay = parseNonNegativeNumber(c.minDelay, '最小请求间隔', 1.5)
    const maxDelay = parseNonNegativeNumber(c.maxDelay, '最大请求间隔', 3.5)
    const client = new AmazonHttpClient(minDelay, maxDelay)
    const cookieRes = await client.getCookies(
      marketplace,
      c.zipCode || '',
      (msg) => ctx.log(msg),
      ctx.signal,
    )
    const accountSession = input.account instanceof SellerSpriteSession ? input.account : undefined
    const runtimeSession: AmazonRuntimeSession = {
      marketplace,
      marketplaceConfig: cookieRes.marketplaceConfig,
      cookies: cookieRes.cookies,
      address: cookieRes.address,
      client,
      accountSession,
    }
    return {
      outputs: { session: runtimeSession },
      message: `${marketplace} 会话就绪 · ${cookieRes.address}`,
      preview: {
        marketplace,
        baseUrl: cookieRes.marketplaceConfig.baseUrl,
        address: cookieRes.address,
        handshakeSuccess: cookieRes.success,
        hasSellerSpriteAccount: Boolean(accountSession),
      },
    }
  },

  'amazon.ranking_crawler': async (input, c, ctx) => {
    const rawSession = input.session as AmazonRuntimeSession | undefined
    if (!rawSession || !rawSession.client) {
      throw new Error('缺少有效的亚马逊站点会话，请连接「亚马逊站点会话」节点')
    }
    const session = rawSession

    const taskType = (c.taskType === 'new_releases' ? 'new_releases' : 'best_sellers') as CrawlTaskType
    const maxDepth = parsePositiveInt(c.maxDepth || '10', '最大递归深度', 1, 20)
    const maxPages = parseNonNegativeNumber(c.maxPagesPerCategory || '0', '单类目最大页数', 0)
    const cooldownMs = Math.round(
      parseNonNegativeNumber(c.cooldownMinutes || '10', '风控冷却时间', 10) * 60_000,
    )
    const filterKeywords = (c.categoryFilter || '')
      .split(/\r?\n/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)

    const meta: AmazonStreamMeta = {
      session,
      accountSession: session.accountSession,
      marketplace: session.marketplace,
      taskType,
    }
    const channel = createBatchChannel(meta)
    ctx.openStream({ rows: channel.stream })

    const visitedUrls = new Set<string>()
    const activePath: string[] = []
    let totalProducts = 0
    let totalPages = 0
    let visitedCategories = 0
    const previewSample: Row[] = []

    const fetchHtml = (url: string, scope: string) =>
      retryWithRecovery(() => session.client.fetchHtml(url, session.cookies, ctx.signal), {
        scope,
        cooldownMs,
        onLog: (msg) => ctx.log(msg),
        signal: ctx.signal,
      })

    async function crawlCategoryPages(category: AmazonCategory, fullPath: string): Promise<void> {
      let currentUrl = category.href
      let page = 1
      let hasMore = true
      const visitedPages = new Set<string>()

      while (hasMore) {
        throwIfAborted(ctx.signal)
        if (maxPages > 0 && page > maxPages) break
        if (visitedPages.has(currentUrl)) {
          ctx.log(`[警告] 检测到分页循环，停止该类目翻页: ${fullPath}`)
          break
        }
        visitedPages.add(currentUrl)
        ctx.log(`[采集中] ${fullPath} · 第 ${page} 页...`)

        const html = await fetchHtml(currentUrl, `${fullPath} 第 ${page} 页`)
        throwIfAborted(ctx.signal)

        const parsed = parseAmazonRankingHtml(html, session.marketplaceConfig.baseUrl)
        totalPages++
        if (parsed.length > 0) {
          const rows: Row[] = parsed.map((item) => ({
            ...item,
            categoryName: fullPath,
            marketplace: session.marketplace,
            taskType,
          }))
          totalProducts += rows.length
          if (previewSample.length < 20) {
            previewSample.push(...rows.slice(0, 20 - previewSample.length))
          }
          await channel.push({ rows, category: fullPath, page, meta }, ctx.signal)
          ctx.log(
            `[已抓取] ${fullPath} 第 ${page} 页：${rows.length} 个商品（累计 ${totalProducts} 个）`,
            { preview: previewSample },
          )
        } else {
          ctx.log(`[跳过] ${fullPath} 第 ${page} 页解析到 0 个商品`)
        }

        const pagination = parseAmazonPagination(html, currentUrl)
        hasMore = pagination.hasNextPage && Boolean(pagination.nextPageUrl)
        if (hasMore) {
          currentUrl = pagination.nextPageUrl
          page = pagination.currentPage ? pagination.currentPage + 1 : page + 1
        }
      }
    }

    async function traverse(category: AmazonCategory, depth: number): Promise<void> {
      throwIfAborted(ctx.signal)
      if (visitedUrls.has(category.href)) return
      visitedUrls.add(category.href)
      visitedCategories++
      activePath.push(category.name)
      const fullPath = activePath.join(' > ')

      try {
        if (depth === 1) {
          ctx.log(`[首级类目] 进入 [${category.name}]，开始递归子分类...`)
        } else {
          await crawlCategoryPages(category, fullPath)
        }

        if (depth < maxDepth) {
          const navHtml = await fetchHtml(category.href, `子分类导航 [${fullPath}]`)
          throwIfAborted(ctx.signal)
          const children = parseAmazonRankingChildCategories(navHtml, category.href)
          if (children.length > 0) {
            ctx.log(`[子分类] ${fullPath} 下发现 ${children.length} 个子分类`)
            for (const child of children) {
              throwIfAborted(ctx.signal)
              await traverse(child, depth + 1)
            }
          }
        }
      } finally {
        activePath.pop()
      }
    }

    try {
      const entryUrl = createAmazonRankingUrl(session.marketplaceConfig.baseUrl, taskType)
      ctx.log(
        `[启动] ${session.marketplaceConfig.siteName} ${CRAWL_TASK_TYPE_NAMES[taskType]}，正在读取顶级类目...`,
      )
      const entryHtml = await fetchHtml(entryUrl, `排行榜入口页 (${entryUrl})`)
      let topCategories = parseAmazonRankingCategories(entryHtml, session.marketplaceConfig.baseUrl)
      if (topCategories.length === 0) {
        throw new Error('未能从排行榜入口页解析到任何顶级分类')
      }
      if (filterKeywords.length > 0) {
        topCategories = topCategories.filter((cat) =>
          filterKeywords.some((kw) => cat.name.toLowerCase().includes(kw)),
        )
        if (topCategories.length === 0) {
          throw new Error('顶级类目筛选关键词未匹配到任何分类')
        }
      }

      ctx.log(`[就绪] 共待采集 ${topCategories.length} 个顶级分类，启动持续 DFS 遍历...`)
      for (const category of topCategories) {
        throwIfAborted(ctx.signal)
        await traverse(category, 1)
        ctx.log(`[完成类目] 顶级分类 [${category.name}] 全部子层级采集完毕`)
      }

      channel.close()
      return {
        outputs: { rows: channel.stream },
        message: `采集完成：${totalProducts} 个商品 / ${totalPages} 页 / ${visitedCategories} 个类目`,
        preview: previewSample,
      }
    } catch (error) {
      channel.fail(error)
      throw error
    }
  },

  'amazon.sellersprite_enrich': async (input, c, ctx) => {
    const streamMeta = isRowStream(input.rows) ? (input.rows.meta as AmazonStreamMeta | undefined) : undefined
    const accountSession =
      input.account instanceof SellerSpriteSession
        ? input.account
        : streamMeta?.accountSession ?? streamMeta?.session?.accountSession
    if (!accountSession) {
      throw new Error('缺少卖家精灵账号会话：请前置连接「卖家精灵账号」节点')
    }
    const marketplace: AmazonMarketplace = streamMeta?.marketplace || 'JP'
    const abortOnError = c.onError === 'abort'

    async function enrichBatch(rows: Row[]): Promise<{ enrichedRows: Row[]; enrichedCount: number }> {
      const asins = rows.map((r) => String(r.asin ?? '')).filter(Boolean)
      if (asins.length === 0) return { enrichedRows: rows, enrichedCount: 0 }
      try {
        const res = await accountSession!.fetchQuickViewWithRetry(
          asins,
          marketplace,
          (msg) => ctx.log(msg),
          ctx.signal,
        )
        const detailsMap = buildSellerSpriteDetailsByAsin(res)
        let enrichedCount = 0
        const enrichedRows = rows.map((row) => {
          const details = detailsMap.get(String(row.asin ?? ''))
          if (!details) return row
          enrichedCount++
          return {
            ...row,
            sellerSprite: details,
            sellerType: details.sellerType ?? null,
            sellerspriteUnits: details.units ?? null,
            sellerspriteAvailable: details.available ?? null,
          }
        })
        return { enrichedRows, enrichedCount }
      } catch (error) {
        if (isAbortError(error) || error instanceof SellerSpriteAuthenticationError || abortOnError) {
          throw error
        }
        ctx.log(`[警告] 卖家精灵补全失败，保留亚马逊基础数据：${getErrorMessage(error)}`)
        return { enrichedRows: rows, enrichedCount: 0 }
      }
    }

    if (isRowStream(input.rows)) {
      const upstream = input.rows.subscribe()
      const channel = createBatchChannel(input.rows.meta)
      ctx.openStream({ rows: channel.stream })
      let totalProcessed = 0
      let totalEnriched = 0
      const previewSample: Row[] = []
      try {
        for await (const batch of upstream) {
          throwIfAborted(ctx.signal)
          const { enrichedRows, enrichedCount } = await enrichBatch(batch.rows)
          totalProcessed += enrichedRows.length
          totalEnriched += enrichedCount
          if (previewSample.length < 20) {
            previewSample.push(...enrichedRows.slice(0, 20 - previewSample.length))
          }
          await channel.push({ ...batch, rows: enrichedRows }, ctx.signal)
          ctx.log(`已补全 ${totalEnriched}/${totalProcessed} 个商品的卖家精灵数据`, {
            preview: previewSample,
          })
        }
        channel.close()
        return {
          outputs: { rows: channel.stream },
          message: `补全完成：${totalEnriched}/${totalProcessed} 个商品`,
          preview: previewSample,
        }
      } catch (error) {
        channel.fail(error)
        throw error
      }
    }

    const plainRows = Array.isArray(input.rows) ? (input.rows as Row[]) : []
    const { enrichedRows, enrichedCount } = await enrichBatch(plainRows)
    return {
      outputs: { rows: enrichedRows },
      message: `补全完成：${enrichedCount}/${enrichedRows.length} 个商品`,
      preview: enrichedRows.slice(0, 20),
    }
  },

  'amazon.delivery_detail': async (input, c, ctx) => {
    const concurrency = parsePositiveInt(c.concurrency || '5', '详情并发数', 1, 30)
    const cooldownMs = Math.round(
      parseNonNegativeNumber(c.cooldownMinutes || '10', '风控冷却时间', 10) * 60_000,
    )
    const streamMeta = isRowStream(input.rows) ? (input.rows.meta as AmazonStreamMeta | undefined) : undefined
    const rawSession = (input.session as AmazonRuntimeSession | undefined) ?? streamMeta?.session
    if (!rawSession || !rawSession.client) {
      throw new Error('缺少亚马逊站点会话：请前置连接「亚马逊站点会话」节点')
    }
    const session = rawSession

    async function enrichDeliveryBatch(rows: Row[]): Promise<{ outRows: Row[]; ok: number; fail: number }> {
      let ok = 0
      let fail = 0
      const outRows = await mapWithConcurrency(rows, concurrency, ctx.signal, async (row) => {
        const asin = String(row.asin ?? '')
        if (!asin) return row
        const detailUrl = createAmazonProductDetailUrl(session.marketplaceConfig.baseUrl, asin)
        try {
          const html = await retryWithRecovery(
            () => session.client.fetchHtml(detailUrl, session.cookies, ctx.signal),
            {
              scope: `商品 ${asin} 详情页`,
              cooldownMs,
              onLog: (msg) => ctx.log(msg),
              signal: ctx.signal,
            },
          )
          const { deliveryDays } = parseAmazonDeliveryDetailHtml(html, session.marketplace)
          ok++
          return { ...row, deliveryDays, hasDeliveryDetail: true }
        } catch (error) {
          if (isAbortError(error)) throw error
          fail++
          ctx.log(`[详情失败] ${asin}: ${getErrorMessage(error)}`)
          return { ...row, deliveryDays: null, hasDeliveryDetail: false }
        }
      })
      return { outRows, ok, fail }
    }

    if (isRowStream(input.rows)) {
      const upstream = input.rows.subscribe()
      const channel = createBatchChannel(input.rows.meta)
      ctx.openStream({ rows: channel.stream })
      let totalOk = 0
      let totalFail = 0
      const previewSample: Row[] = []
      try {
        for await (const batch of upstream) {
          throwIfAborted(ctx.signal)
          ctx.log(`[详情] 并发抓取本批 ${batch.rows.length} 个商品配送天数（并发 ${concurrency}）...`)
          const { outRows, ok, fail } = await enrichDeliveryBatch(batch.rows)
          totalOk += ok
          totalFail += fail
          if (previewSample.length < 20) {
            previewSample.push(...outRows.slice(0, 20 - previewSample.length))
          }
          await channel.push({ ...batch, rows: outRows }, ctx.signal)
          ctx.log(`[详情] 累计回填成功 ${totalOk} 个，失败 ${totalFail} 个`, {
            preview: previewSample,
          })
        }
        channel.close()
        return {
          outputs: { rows: channel.stream },
          message: `配送天数采集完成：成功 ${totalOk} / 失败 ${totalFail}`,
          preview: previewSample,
        }
      } catch (error) {
        channel.fail(error)
        throw error
      }
    }

    const plainRows = Array.isArray(input.rows) ? (input.rows as Row[]) : []
    const { outRows, ok, fail } = await enrichDeliveryBatch(plainRows)
    return {
      outputs: { rows: outRows },
      message: `配送天数采集完成：成功 ${ok} / 失败 ${fail}`,
      preview: outRows.slice(0, 20),
    }
  },

  'amazon.sqlite_store': async (input, c, ctx) => {
    const streamMeta = isRowStream(input.rows) ? (input.rows.meta as AmazonStreamMeta | undefined) : undefined
    const marketplace = streamMeta?.marketplace || 'JP'
    const taskType = streamMeta?.taskType || 'best_sellers'
    const marketplaceConfig = resolveAmazonMarketplace(marketplace)
    const taskName = (c.taskName || '').trim() || createCompactTimestamp()

    if (isRowStream(input.rows)) {
      // Subscribe and open downstream stream synchronously before any await so no batches are missed.
      const upstream = input.rows.subscribe()
      const channel = createBatchChannel(input.rows.meta)
      ctx.openStream({ rows: channel.stream })
      let store: AmazonSqliteStore | null = null
      let taskId = 0
      let totalSaved = 0
      const previewSample: Row[] = []
      try {
        store = await AmazonSqliteStore.open(
          ctx.services.outputDir,
          c.file || 'amazon-ranking.sqlite',
        )
        taskId = store.createTask(taskName, taskType, marketplace)
        for await (const batch of upstream) {
          throwIfAborted(ctx.signal)
          const items = batch.rows.map((r) => toStoreProduct(r, batch.category || '未分类'))
          if (items.length > 0) {
            store.upsertProducts(taskId, items, marketplaceConfig.currency)
            totalSaved += items.length
            if (previewSample.length < 20) {
              previewSample.push(...batch.rows.slice(0, 20 - previewSample.length))
            }
            ctx.log(
              `[写入DB] 本批入库 ${items.length} 个商品（累计 ${totalSaved} 个 · 任务 ${taskName}）`,
              { preview: previewSample, artifact: store.filePath },
            )
            await channel.push(batch, ctx.signal)
          }
        }
        store.updateTaskStatus(taskId, 'completed')
        channel.close()
        return {
          outputs: { rows: channel.stream },
          message: `入库完成：累计 ${totalSaved} 条商品（任务 ${taskName}）`,
          preview: previewSample,
          artifact: store.filePath,
        }
      } catch (error) {
        if (store && taskId) {
          store.updateTaskStatus(
            taskId,
            ctx.signal.aborted || isAbortError(error) ? 'cancelled' : 'failed',
          )
        }
        channel.fail(error)
        throw error
      } finally {
        store?.close()
      }
    }

    const store = await AmazonSqliteStore.open(
      ctx.services.outputDir,
      c.file || 'amazon-ranking.sqlite',
    )
    const taskId = store.createTask(taskName, taskType, marketplace)
    try {
      const plainRows = Array.isArray(input.rows) ? (input.rows as Row[]) : []
      const items = plainRows.map((r) => toStoreProduct(r))
      store.upsertProducts(taskId, items, marketplaceConfig.currency)
      store.updateTaskStatus(taskId, 'completed')
      return {
        outputs: { rows: plainRows },
        message: `入库完成：${items.length} 条商品（任务 ${taskName}）`,
        preview: plainRows.slice(0, 20),
        artifact: store.filePath,
      }
    } catch (error) {
      store.updateTaskStatus(
        taskId,
        ctx.signal.aborted || isAbortError(error) ? 'cancelled' : 'failed',
      )
      throw error
    } finally {
      store.close()
    }
  },
}

export const amazonNodes = new Map<string, Implementation>(
  amazonDefinitions.map((definition) => [
    definition.type,
    { definition, execute: implementations[definition.type] },
  ]),
)
