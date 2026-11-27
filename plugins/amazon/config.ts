export type AmazonMarketplace = 'JP' | 'US' | 'UK' | 'DE'
export type CrawlTaskType = 'best_sellers' | 'new_releases'
export type Currency = 'JPY' | 'USD' | 'GBP' | 'EUR'

export interface AmazonMarketplaceConfig {
  code: AmazonMarketplace
  domain: string
  siteName: string
  zipCode: string
  fallbackCountry: string
  ubidCookieName: string
  baseUrl: string
  currency: Currency
}

export const AMAZON_MARKETPLACES: Record<AmazonMarketplace, AmazonMarketplaceConfig> = {
  JP: {
    code: 'JP',
    domain: 'www.amazon.co.jp',
    siteName: '日本站 (Amazon.co.jp)',
    zipCode: '169-0074',
    fallbackCountry: '日本',
    ubidCookieName: 'ubid-acbjp',
    baseUrl: 'https://www.amazon.co.jp',
    currency: 'JPY',
  },
  US: {
    code: 'US',
    domain: 'www.amazon.com',
    siteName: '美国站 (Amazon.com)',
    zipCode: '10001',
    fallbackCountry: '美国',
    ubidCookieName: 'ubid-main',
    baseUrl: 'https://www.amazon.com',
    currency: 'USD',
  },
  UK: {
    code: 'UK',
    domain: 'www.amazon.co.uk',
    siteName: '英国站 (Amazon.co.uk)',
    zipCode: 'SW1A 1AA',
    fallbackCountry: '英国',
    ubidCookieName: 'ubid-acbuk',
    baseUrl: 'https://www.amazon.co.uk',
    currency: 'GBP',
  },
  DE: {
    code: 'DE',
    domain: 'www.amazon.de',
    siteName: '德国站 (Amazon.de)',
    zipCode: '10115',
    fallbackCountry: '德国',
    ubidCookieName: 'ubid-acbde',
    baseUrl: 'https://www.amazon.de',
    currency: 'EUR',
  },
}

export const DEFAULT_AMAZON_MARKETPLACE: AmazonMarketplace = 'JP'
export const DEFAULT_AMAZON_BASE_URL = AMAZON_MARKETPLACES[DEFAULT_AMAZON_MARKETPLACE].baseUrl
export const AMAZON_ASIN_LENGTH = 10

export const AMAZON_PATH = {
  COOKIE_PROBE: '/s?k=cat',
  ADDRESS_SELECTIONS:
    '/portal-migration/hz/glow/get-rendered-address-selections?deviceType=desktop&pageType=Search&storeContext=NoStoreName&actionSource=desktop-modal',
  ADDRESS_CHANGE: '/portal-migration/hz/glow/address-change?actionSource=glow',
  PRODUCT_DETAIL_PREFIX: '/dp/',
  PRODUCT_DETAIL_SUFFIX: '?psc=1',
} as const

export const AMAZON_RANKING_ENTRY_PATHS: Record<CrawlTaskType, string> = {
  best_sellers: '/ranking?type=top-sellers&ref_=nav_cs_bestsellers',
  new_releases: '/gp/new-releases/ref=zg_bs_tab_bsnr',
}

export const CRAWL_TASK_TYPE_NAMES: Record<CrawlTaskType, string> = {
  best_sellers: '销售排行榜采集',
  new_releases: '新品排行榜采集',
}

export const AMAZON_RISK_CONTROL_HTTP_STATUS = new Set([403, 429, 503])
export const AMAZON_RISK_CONTROL_HTML_MARKERS = [
  'api-services-support@amazon.com',
  'to discuss automated access to amazon data please contact',
  'ご迷惑をおかけしています',
  'enter the characters you see below',
  'type the characters you see in this image',
  '画像に表示されている文字を入力してください',
  'id="captchacharacters"',
] as const

export const AMAZON_FALLBACK_COOKIE_VALUE = {
  UBID: '355-5685452-2837352',
  SESSION_ID: '357-7564356-4927846',
} as const

export const SELLERSPRITE_VERSION = '5.0.3'
export const SELLERSPRITE_LANGUAGE = 'zh_CN'
export const SELLERSPRITE_EXTENSION_ID = 'ecanjpklimgeijdcdpdfoooofephbbln'
export const SELLERSPRITE_TKK = '500003.1364508470'
export const SELLERSPRITE_SOURCE = 'edge'
export const SELLERSPRITE_LOGIN_BASE_URL = 'https://www.sellersprite.com/v2/extension/signin'
export const SELLERSPRITE_EXTENSION_BASE_URL = 'https://e.sellersprite.com'
export const SELLERSPRITE_QUICK_VIEW_PATH_PREFIX = '/v2/extension/competitor-lookup/quick-view/'
export const SELLERSPRITE_RESPONSE_OK = 'OK'
export const SELLERSPRITE_RESPONSE_NEED_REAUTH = 'ERR_NEED_RE_AUTHORIZED'

export function resolveAmazonMarketplace(marketplace?: string): AmazonMarketplaceConfig {
  const code = (marketplace || DEFAULT_AMAZON_MARKETPLACE).toUpperCase()
  const base =
    code in AMAZON_MARKETPLACES
      ? AMAZON_MARKETPLACES[code as AmazonMarketplace]
      : AMAZON_MARKETPLACES[DEFAULT_AMAZON_MARKETPLACE]
  const overrideBase = process.env.SELLER_FLOW_AMAZON_BASE_URL?.trim()
  if (overrideBase) {
    const normalized = overrideBase.replace(/\/+$/, '')
    return {
      ...base,
      domain: new URL(normalized).host,
      baseUrl: normalized,
    }
  }
  return base
}

export function createAmazonRankingUrl(baseUrl: string, taskType: CrawlTaskType): string {
  return `${baseUrl}${AMAZON_RANKING_ENTRY_PATHS[taskType]}`
}

export function createAmazonProductDetailUrl(baseUrl: string, asin: string): string {
  return `${baseUrl}${AMAZON_PATH.PRODUCT_DETAIL_PREFIX}${asin}${AMAZON_PATH.PRODUCT_DETAIL_SUFFIX}`
}

const CURRENCY_MARKERS: Record<Currency, readonly string[]> = {
  JPY: ['￥', '¥', 'JPY'],
  USD: ['$', 'USD'],
  GBP: ['£', 'GBP'],
  EUR: ['€', 'EUR'],
}

export function parsePriceField(
  rawPrice: string,
  defaultCurrency: Currency = 'JPY',
): { currency: Currency; amount: number } {
  if (!rawPrice) return { currency: defaultCurrency, amount: 0 }
  let currency = defaultCurrency
  const upperPrice = rawPrice.toUpperCase()
  for (const [candidate, markers] of Object.entries(CURRENCY_MARKERS) as [
    Currency,
    readonly string[],
  ][]) {
    if (markers.some((m) => rawPrice.includes(m) || upperPrice.includes(m))) {
      currency = candidate
      break
    }
  }
  const numbersOnly = rawPrice.replace(/[^\d.]/g, '')
  const amount = parseFloat(numbersOnly) || 0
  return { currency, amount }
}

export function createAbortError(message = '运行已停止'): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

export function isAbortError(error: unknown): boolean {
  return error !== null && typeof error === 'object' && 'name' in error && error.name === 'AbortError'
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw createAbortError()
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal)
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(createAbortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function createCompactTimestamp(date = new Date()): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  return `${String(date.getFullYear()).slice(2)}-${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`
}
