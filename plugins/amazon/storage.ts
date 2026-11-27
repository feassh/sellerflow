import { DatabaseSync } from 'node:sqlite'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parsePriceField, type Currency } from './config'
import type { ProductSellerSpriteData } from './sellersprite'

export interface AmazonStoreProduct {
  asin: string
  rank: number | null
  title: string
  price: string
  image: string
  productUrl: string
  categoryName: string
  sellerSprite?: ProductSellerSpriteData | null
  deliveryDays?: string | null
  hasDeliveryDetail?: boolean
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS crawl_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_name TEXT NOT NULL UNIQUE,
    task_type TEXT NOT NULL,
    marketplace TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'failed', 'cancelled')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    completed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS crawled_products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL,
    asin TEXT NOT NULL,
    rank INTEGER NOT NULL,
    title TEXT NOT NULL,
    currency TEXT NOT NULL,
    price_amount REAL NOT NULL,
    original_price TEXT,
    image_url TEXT NOT NULL,
    product_url TEXT NOT NULL,
    category_name TEXT NOT NULL,
    seller_type TEXT,
    sellersprite_units INTEGER,
    sellersprite_available INTEGER,
    has_sellersprite_data INTEGER NOT NULL DEFAULT 0 CHECK(has_sellersprite_data IN (0, 1)),
    delivery_days TEXT,
    has_delivery_detail INTEGER NOT NULL DEFAULT 0 CHECK(has_delivery_detail IN (0, 1)),
    is_read INTEGER NOT NULL DEFAULT 0 CHECK(is_read IN (0, 1)),
    crawled_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    FOREIGN KEY (task_id) REFERENCES crawl_tasks(id) ON DELETE CASCADE,
    UNIQUE(task_id, asin)
  );

  CREATE INDEX IF NOT EXISTS idx_products_task_id ON crawled_products(task_id);
  CREATE INDEX IF NOT EXISTS idx_products_asin ON crawled_products(asin);
  CREATE INDEX IF NOT EXISTS idx_products_price_rank ON crawled_products(price_amount, rank);
  CREATE INDEX IF NOT EXISTS idx_products_sellersprite_flag ON crawled_products(has_sellersprite_data);
  CREATE INDEX IF NOT EXISTS idx_products_delivery_detail_flag ON crawled_products(task_id, has_delivery_detail);

  CREATE TABLE IF NOT EXISTS product_bsr_ranks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    task_id INTEGER NOT NULL,
    asin TEXT NOT NULL,
    rank INTEGER NOT NULL,
    is_main INTEGER NOT NULL DEFAULT 0 CHECK(is_main IN (0, 1)),
    bsr_id TEXT NOT NULL,
    label TEXT NOT NULL,
    text TEXT NOT NULL,
    href TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    FOREIGN KEY (product_id) REFERENCES crawled_products(id) ON DELETE CASCADE,
    FOREIGN KEY (task_id) REFERENCES crawl_tasks(id) ON DELETE CASCADE,
    UNIQUE(product_id, bsr_id, rank, is_main)
  );

  CREATE INDEX IF NOT EXISTS idx_bsr_product_id ON product_bsr_ranks(product_id);
  CREATE INDEX IF NOT EXISTS idx_bsr_task_id ON product_bsr_ranks(task_id);
`

function safeSqliteFileName(name: string): string {
  if (
    !/^[\p{L}\p{N}_-][\p{L}\p{N} ._-]{0,100}$/u.test(name) ||
    !/\.(sqlite|db)$/i.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name)
  ) {
    throw new Error('请输入有效的数据库文件名（如 amazon-ranking.sqlite）')
  }
  return name
}

export class AmazonSqliteStore {
  public readonly filePath: string
  private readonly db: DatabaseSync

  private constructor(filePath: string) {
    this.filePath = filePath
    this.db = new DatabaseSync(filePath)
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec(SCHEMA_SQL)
  }

  public static async open(rootDir: string, fileName: string): Promise<AmazonSqliteStore> {
    const safeName = safeSqliteFileName(fileName)
    await mkdir(rootDir, { recursive: true })
    return new AmazonSqliteStore(join(rootDir, safeName))
  }

  public createTask(taskName: string, taskType: string, marketplace: string): number {
    const existing = this.db
      .prepare('SELECT id FROM crawl_tasks WHERE task_name = ?')
      .get(taskName) as { id: number } | undefined
    const finalName = existing ? `${taskName}-${Date.now()}` : taskName
    const stmt = this.db.prepare(
      'INSERT INTO crawl_tasks (task_name, task_type, marketplace, status) VALUES (?, ?, ?, ?)',
    )
    const res = stmt.run(finalName, taskType, marketplace, 'running')
    return Number(res.lastInsertRowid)
  }

  public updateTaskStatus(taskId: number, status: 'completed' | 'failed' | 'cancelled'): void {
    this.db
      .prepare(
        `UPDATE crawl_tasks
         SET status = ?, completed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE id = ? AND status = 'running'`,
      )
      .run(status, taskId)
  }

  public upsertProducts(
    taskId: number,
    products: AmazonStoreProduct[],
    defaultCurrency: Currency = 'JPY',
  ): number {
    if (products.length === 0) return 0

    const insertProduct = this.db.prepare(`
      INSERT INTO crawled_products (
        task_id, asin, rank, title, currency, price_amount, original_price,
        image_url, product_url, category_name,
        seller_type, sellersprite_units, sellersprite_available, has_sellersprite_data,
        delivery_days, has_delivery_detail
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(task_id, asin) DO UPDATE SET
        rank = excluded.rank,
        title = excluded.title,
        currency = excluded.currency,
        price_amount = excluded.price_amount,
        original_price = excluded.original_price,
        image_url = excluded.image_url,
        product_url = excluded.product_url,
        category_name = CASE
          WHEN crawled_products.category_name LIKE '%' || excluded.category_name || '%' THEN crawled_products.category_name
          ELSE crawled_products.category_name || ' | ' || excluded.category_name
        END,
        seller_type = CASE
          WHEN excluded.has_sellersprite_data = 1 THEN excluded.seller_type
          ELSE crawled_products.seller_type
        END,
        sellersprite_units = CASE
          WHEN excluded.has_sellersprite_data = 1 THEN excluded.sellersprite_units
          ELSE crawled_products.sellersprite_units
        END,
        sellersprite_available = CASE
          WHEN excluded.has_sellersprite_data = 1 THEN excluded.sellersprite_available
          ELSE crawled_products.sellersprite_available
        END,
        has_sellersprite_data = CASE
          WHEN excluded.has_sellersprite_data = 1 THEN 1
          ELSE crawled_products.has_sellersprite_data
        END,
        delivery_days = CASE
          WHEN excluded.has_delivery_detail = 1 THEN excluded.delivery_days
          ELSE crawled_products.delivery_days
        END,
        has_delivery_detail = CASE
          WHEN excluded.has_delivery_detail = 1 THEN 1
          ELSE crawled_products.has_delivery_detail
        END
    `)
    const selectProductId = this.db.prepare(
      'SELECT id FROM crawled_products WHERE task_id = ? AND asin = ?',
    )
    const deleteBsr = this.db.prepare('DELETE FROM product_bsr_ranks WHERE product_id = ?')
    const insertBsr = this.db.prepare(`
      INSERT INTO product_bsr_ranks (
        product_id, task_id, asin, rank, is_main, bsr_id, label, text, href
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(product_id, bsr_id, rank, is_main) DO UPDATE SET
        label = excluded.label,
        text = excluded.text,
        href = excluded.href
    `)

    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const item of products) {
        if (!item.asin) continue
        const rawPrice = item.price || ''
        const { currency, amount } = parsePriceField(rawPrice, defaultCurrency)
        const ss = item.sellerSprite || undefined
        const hasSs = ss ? 1 : 0
        const hasDelivery = item.hasDeliveryDetail || item.deliveryDays != null ? 1 : 0

        insertProduct.run(
          taskId,
          item.asin,
          item.rank ?? 0,
          item.title || '',
          currency,
          amount,
          rawPrice,
          item.image || '',
          item.productUrl || '',
          item.categoryName || '未分类',
          ss?.sellerType ?? null,
          ss?.units ?? null,
          ss?.available ?? null,
          hasSs,
          item.deliveryDays ?? null,
          hasDelivery,
        )

        if (!ss || !ss.bsrList.length) continue
        const row = selectProductId.get(taskId, item.asin) as { id: number } | undefined
        if (!row) continue

        deleteBsr.run(row.id)
        for (const bsr of ss.bsrList) {
          insertBsr.run(
            row.id,
            taskId,
            item.asin,
            bsr.rank,
            bsr.main ? 1 : 0,
            bsr.id,
            bsr.label,
            bsr.text,
            bsr.href,
          )
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return products.length
  }

  public close(): void {
    this.db.close()
  }
}
