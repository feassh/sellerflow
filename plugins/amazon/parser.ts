import * as cheerio from 'cheerio'
import type { CheerioAPI } from 'cheerio'
import { AMAZON_ASIN_LENGTH, DEFAULT_AMAZON_BASE_URL, type AmazonMarketplace } from './config'

type ElementSelection = ReturnType<CheerioAPI>

export interface AmazonCategory {
  name: string
  href: string
}

export interface AmazonParsedProduct {
  rank: number | null
  asin: string
  title: string
  price: string
  image: string
  productUrl: string
}

export interface AmazonPagination {
  hasPagination: boolean
  currentPage: number | null
  hasNextPage: boolean
  nextPageUrl: string
}

const ASIN_RE = new RegExp(`^[A-Z0-9]{${AMAZON_ASIN_LENGTH}}$`)
const ASIN_FROM_URL_RE = new RegExp(
  `/(?:dp|gp/product)/([A-Z0-9]{${AMAZON_ASIN_LENGTH}})(?:[/?]|$)`,
)
const PRICE_RE = /(?:JP¥|US\$|£|€|￥|¥|\$)\s?[\d,]+(?:\.\d+)?/

export function cleanText(text: unknown = ''): string {
  return String(text).replace(/\s+/g, ' ').trim()
}

export function absolutizeAmazonUrl(url: string, baseUrl = DEFAULT_AMAZON_BASE_URL): string {
  if (!url) return ''
  try {
    return new URL(url, baseUrl).href
  } catch {
    return url
  }
}

export function getPageFromHref(href = '', baseUrl = DEFAULT_AMAZON_BASE_URL): number | null {
  try {
    const url = new URL(href, baseUrl)
    const page = url.searchParams.get('pg')
    return page ? Number(page) : null
  } catch {
    const match = href.match(/[?&]pg=(\d+)/)
    return match ? Number(match[1]) : null
  }
}

function pickBestImage($img: ElementSelection): string {
  const dynamicImage = $img.attr('data-a-dynamic-image')
  if (dynamicImage) {
    try {
      const imageMap = JSON.parse(dynamicImage.replace(/&quot;/g, '"')) as Record<
        string,
        [number, number]
      >
      const best = Object.entries(imageMap).sort(([, aSize], [, bSize]) => {
        const [aW = 0, aH = 0] = aSize || []
        const [bW = 0, bH = 0] = bSize || []
        return bW * bH - aW * aH
      })[0]
      if (best?.[0]) return best[0]
    } catch {
      // fall back to src
    }
  }
  return $img.attr('src') || ''
}

function findAsin($: CheerioAPI, $card: ElementSelection): string {
  const directAsin = cleanText($card.find('[data-asin]').first().attr('data-asin'))
  if (ASIN_RE.test(directAsin)) return directAsin
  const selfAsin = cleanText($card.attr('data-asin'))
  if (ASIN_RE.test(selfAsin)) return selfAsin

  const hrefs = $card
    .find('a[href*="/dp/"], a[href*="/gp/product/"]')
    .map((_, el) => $(el).attr('href') || '')
    .get()
  for (const href of hrefs) {
    const match = href.match(ASIN_FROM_URL_RE)
    if (match?.[1]) return match[1]
  }
  return ''
}

function findProductUrl($card: ElementSelection, asin: string, baseUrl: string): string {
  const href = $card
    .find(`a[href*="/dp/${asin}"], a[href*="/gp/product/${asin}"]`)
    .first()
    .attr('href')
  return absolutizeAmazonUrl(href || (asin ? `/dp/${asin}` : ''), baseUrl)
}

function findTitle($card: ElementSelection, $img: ElementSelection): string {
  const title = cleanText($card.find('a.a-link-normal.aok-block[role="link"]').first().text())
  return title || cleanText($img.attr('alt'))
}

function findPrice($: CheerioAPI, $card: ElementSelection): string {
  const candidates = $card
    .find('span[class*="p13n-sc-price"], .a-price .a-offscreen, span.a-color-price')
    .map((_, el) => cleanText($(el).text()))
    .get()
  for (const text of candidates) {
    const match = text.match(PRICE_RE)
    if (match) return match[0]
  }
  return ''
}

export function parseAmazonRankingHtml(
  html: string,
  baseUrl = DEFAULT_AMAZON_BASE_URL,
): AmazonParsedProduct[] {
  const $ = cheerio.load(html)
  let cards = $('div[id^="p13n-asin-index-"].p13n-grid-content').toArray()
  if (!cards.length) {
    cards = $('[data-asin]')
      .filter((_, el) => ASIN_RE.test(cleanText($(el).attr('data-asin'))))
      .toArray()
  }

  const results: AmazonParsedProduct[] = []
  const seen = new Set<string>()
  for (const cardEl of cards) {
    const $card = $(cardEl)
    const asin = findAsin($, $card)
    if (!asin || seen.has(asin)) continue

    const $img = $card
      .find('img.p13n-product-image, img.p13n-sc-dynamic-image, img[data-a-dynamic-image]')
      .first()

    results.push({
      rank: Number(cleanText($card.find('.zg-bdg-text').first().text()).replace('#', '')) || null,
      asin,
      title: findTitle($card, $img),
      price: findPrice($, $card),
      image: pickBestImage($img),
      productUrl: findProductUrl($card, asin, baseUrl),
    })
    seen.add(asin)
  }
  return results
}

export function parseAmazonRankingCategories(
  html: string,
  baseUrl = DEFAULT_AMAZON_BASE_URL,
): AmazonCategory[] {
  const $ = cheerio.load(html)
  const categories: AmazonCategory[] = []
  const seen = new Set<string>()

  const selectors = [
    'ul.a-unordered-list.a-nostyle.a-vertical._p13n-zg-nav-tree-all_style_zg-browse-group__88fbz li a',
    '[class*="zg-browse-group"] li a',
  ]

  for (const selector of selectors) {
    $(selector).each((_, anchor) => {
      const $anchor = $(anchor)
      const href = $anchor.attr('href') || ''
      const name = cleanText($anchor.text())
      if (!name || !href) return
      const absHref = absolutizeAmazonUrl(href, baseUrl)
      if (seen.has(absHref)) return
      seen.add(absHref)
      categories.push({ name, href: absHref })
    })
    if (categories.length > 0) break
  }

  return categories
}

export function parseAmazonRankingChildCategories(
  html: string,
  currentUrl = DEFAULT_AMAZON_BASE_URL,
): AmazonCategory[] {
  const $ = cheerio.load(html)
  const categories: AmazonCategory[] = []
  const seen = new Set<string>()
  const $root = $('#zg-left-col').length ? $('#zg-left-col') : $('body')
  const $current = $root.find('[aria-current="page"], .zg-selected, [class*="zg-selected"]').first()
  if (!$current.length) return []

  const $currentLi = $current.closest('li')
  if (!$currentLi.length) return []

  let $childUl = $currentLi.children('ul').first()
  if (!$childUl.length) $childUl = $currentLi.children('.a-list-item').children('ul').first()
  if (!$childUl.length) {
    const $nextLi = $currentLi.next('li')
    $childUl = $nextLi.children('.a-list-item').children('ul').first()
  }
  if (!$childUl.length) return []

  $childUl.children('li').each((_, li) => {
    const $li = $(li)
    const $anchor = $li.children('.a-list-item').find('a[href]').first()
    const href = ($anchor.attr('href') || $li.find('a[href]').first().attr('href')) || ''
    const name = cleanText($anchor.text() || $li.find('a[href]').first().text())
    if (!name || !href) return
    const absHref = absolutizeAmazonUrl(href, currentUrl)
    if (seen.has(absHref)) return
    seen.add(absHref)
    categories.push({ name, href: absHref })
  })

  return categories
}

export function parseAmazonPagination(
  html: string,
  currentUrl = DEFAULT_AMAZON_BASE_URL,
): AmazonPagination {
  const $ = cheerio.load(html)
  const $pagination = $('nav[aria-label="pagination"] ul.a-pagination, ul.a-pagination').first()
  if (!$pagination.length) {
    return { hasPagination: false, currentPage: null, hasNextPage: false, nextPageUrl: '' }
  }

  let currentPage: number | null = null
  $pagination.find('li').each((_, li) => {
    const $li = $(li)
    const $a = $li.find('a[href]').first()
    const isCurrent = $li.hasClass('a-selected') || $a.attr('aria-current') === 'page'
    if (!isCurrent) return
    const text = cleanText($li.text())
    if (/^\d+$/.test(text)) currentPage = Number(text)
    else {
      const aria = ($li.attr('aria-label') || '').match(/Page\s+(\d+)/i)
      if (aria) currentPage = Number(aria[1])
      else if ($a.attr('href')) currentPage = getPageFromHref($a.attr('href')!, currentUrl)
    }
  })

  const $nextLi = $pagination.find('li.a-last').first()
  const nextHref = $nextLi.find('a[href]').first().attr('href') || ''
  const hasNextPage =
    Boolean($nextLi.length) && !$nextLi.hasClass('a-disabled') && Boolean(nextHref)

  return {
    hasPagination: true,
    currentPage: currentPage || getPageFromHref(currentUrl) || 1,
    hasNextPage,
    nextPageUrl: hasNextPage ? absolutizeAmazonUrl(nextHref, currentUrl) : '',
  }
}

/* ==========================================================================
   Delivery Days Detail Parser (zero-dependency multi-locale date parser)
   ========================================================================== */

const DELIVERY_TEXT_SELECTORS = [
  '#mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE_LARGE',
  '#mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE',
  '#deliveryBlockMessage',
  '#ddmDeliveryMessage',
  '#delivery-message',
  '[data-csa-c-content-id*="DELIVERY"]',
] as const

const STATION_TIMEZONE_OFFSETS: Record<string, number> = {
  JP: 9,
  US: -3,
  UK: 4,
  DE: 3,
}

const MONTH_NAME_MAP: Record<string, number> = {
  // English
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
  sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
  // German
  januar: 0, februar: 1, märz: 2, maerz: 2, mai: 4, juni: 5, juli: 6, okt: 9, oktober: 9, dez: 11, dezember: 11,
  // French
  janvier: 0, février: 1, fevrier: 1, mars: 2, avril: 3, juin: 5, juillet: 6, août: 7, aout: 7, septembre: 8, octobre: 9, novembre: 10, décembre: 11, decembre: 11,
  // Spanish / Italian / Portuguese
  enero: 0, febrero: 1, marzo: 2, abril: 3, mayo: 4, junio: 5, julio: 6, agosto: 7, septiembre: 8, octubre: 9, noviembre: 10, diciembre: 11,
  gennaio: 0, febbraio: 1, aprile: 3, maggio: 4, giugno: 5, luglio: 6, settembre: 8, ottobre: 9, dicembre: 11,
}

function normalizeDeliveryText(text: string): string {
  return text
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, ' ')
    .trim()
}

function getMarketplaceToday(marketplace: string, now = new Date()): Date {
  const offsetHours = STATION_TIMEZONE_OFFSETS[marketplace.toUpperCase()] ?? 1
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000
  const local = new Date(utcMs + offsetHours * 3_600_000)
  return new Date(Date.UTC(local.getFullYear(), local.getMonth(), local.getDate()))
}

function resolveYearForMonthDay(month: number, day: number, today: Date): Date {
  const year = today.getUTCFullYear()
  const candidate = new Date(Date.UTC(year, month, day))
  // If more than 60 days in the past, assume next year (e.g. Dec -> Jan)
  const diffDays = Math.round((candidate.getTime() - today.getTime()) / 86_400_000)
  if (diffDays < -60) return new Date(Date.UTC(year + 1, month, day))
  return candidate
}

function parseSingleDeliveryDate(rawText: string, today: Date): Date | null {
  let text = rawText.trim()
  if (text.indexOf(',') > 0 && !/^[A-Za-z]+\s+\d+,\s*\d{4}/.test(text)) {
    text = text.substring(text.indexOf(',') + 1).trim()
  }
  text = text.replace(/^(entre el|el|entre|am|le|il)\s+/i, '').trim()

  // Japanese: YYYY年M月D日 or M月D日
  const jpFull = text.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/)
  if (jpFull) {
    return new Date(Date.UTC(Number(jpFull[1]), Number(jpFull[2]) - 1, Number(jpFull[3])))
  }
  const jpShort = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/)
  if (jpShort) {
    return resolveYearForMonthDay(Number(jpShort[1]) - 1, Number(jpShort[2]), today)
  }

  // ISO / slash YYYY/MM/DD
  const ymd = text.match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/)
  if (ymd) {
    return new Date(Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])))
  }

  // Month D[, YYYY] e.g. "Nov 28" / "November 28, 2026"
  const mdy = text.match(/([A-Za-zÀ-ÿ]+)\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?/i)
  if (mdy) {
    const month = MONTH_NAME_MAP[mdy[1].toLowerCase()]
    if (month !== undefined) {
      const day = Number(mdy[2])
      return mdy[3]
        ? new Date(Date.UTC(Number(mdy[3]), month, day))
        : resolveYearForMonthDay(month, day, today)
    }
  }

  // D Month [YYYY] e.g. "28 Nov" / "28. November 2026"
  const dmy = text.match(/(\d{1,2})\.?\s+(?:de\s+)?([A-Za-zÀ-ÿ]+)\.?(?:\s+(\d{4}))?/i)
  if (dmy) {
    const month = MONTH_NAME_MAP[dmy[2].toLowerCase()]
    if (month !== undefined) {
      const day = Number(dmy[1])
      return dmy[3]
        ? new Date(Date.UTC(Number(dmy[3]), month, day))
        : resolveYearForMonthDay(month, day, today)
    }
  }

  return null
}

export function getAmazonDeliveryInfo(
  marketplaceCode: string,
  deliveryText: string,
  now = new Date(),
): { text: string; start: number; end: number } | null {
  if (!deliveryText) return null
  const text = normalizeDeliveryText(deliveryText)
  const today = getMarketplaceToday(marketplaceCode, now)

  if (/^\d+\s*(mins?|minutes?|m)$/i.test(text)) {
    return { text: '1', start: 0, end: 0 }
  }

  const lower = text.toLowerCase()
  const isToday = ['today', 'heute', "aujourd'hui", 'oggi', 'hoy', 'hoje', '今日', 'overnight'].some(
    (kw) => lower.includes(kw),
  )
  const isTomorrow = ['tomorrow', 'morgen', 'demain', 'domani', 'mañana', 'amanhã', '明日'].some(
    (kw) => lower.includes(kw),
  )
  if ((isToday || isTomorrow) && !text.includes(',')) {
    const offset = isTomorrow ? 1 : 0
    return { text: offset === 0 ? '1' : String(offset), start: offset, end: offset }
  }

  const segments = text.includes(' - ')
    ? text.split(' - ')
    : text.includes(' – ')
      ? text.split(' – ')
      : text.includes('-')
        ? text.split('-')
        : [text]

  let startDate = parseSingleDeliveryDate(segments[0], today)
  let endDate: Date | null = null

  if (!startDate && segments.length > 1) {
    const parsedEnd = parseSingleDeliveryDate(segments[1], today)
    if (parsedEnd) {
      endDate = parsedEnd
      const rawStart = segments[0].trim().replace(/^(entre el|el|entre)\s+/i, '').trim()
      const onlyDay = rawStart.match(/^(\d{1,2})$/)
      if (onlyDay) {
        const startDay = Number(onlyDay[1])
        startDate = new Date(
          Date.UTC(
            parsedEnd.getUTCFullYear(),
            startDay > parsedEnd.getUTCDate()
              ? parsedEnd.getUTCMonth() - 1
              : parsedEnd.getUTCMonth(),
            startDay,
          ),
        )
      }
    }
  }

  if (!startDate) return null

  if (!endDate) {
    if (segments.length > 1) {
      endDate = parseSingleDeliveryDate(segments[1], today)
      if (!endDate) {
        const onlyDay = segments[1].trim().match(/^(\d{1,2})/)
        if (onlyDay) {
          const endDay = Number(onlyDay[1])
          endDate = new Date(
            Date.UTC(
              startDate.getUTCFullYear(),
              endDay < startDate.getUTCDate()
                ? startDate.getUTCMonth() + 1
                : startDate.getUTCMonth(),
              endDay,
            ),
          )
        }
      }
    }
    if (!endDate) endDate = startDate
  }

  const start = Math.round((startDate.getTime() - today.getTime()) / 86_400_000)
  const end = Math.round((endDate.getTime() - today.getTime()) / 86_400_000)
  if (start < 0) return null

  return {
    text: start === end ? (start === 0 ? '1' : String(start)) : `${start}-${end}`,
    start,
    end,
  }
}

export function parseAmazonDeliveryDetailHtml(
  html: string,
  marketplace: AmazonMarketplace,
  now = new Date(),
): { deliveryDays: string | null; sourceText: string | null } {
  const $ = cheerio.load(html)
  const candidates = new Set<string>()
  const add = (val?: string | null) => {
    const t = val ? normalizeDeliveryText(val) : ''
    if (t) candidates.add(t)
  }

  for (const selector of DELIVERY_TEXT_SELECTORS) {
    $(selector).each((_, el) => add($(el).text()))
  }
  $('[data-csa-c-delivery-time]').each((_, el) => add($(el).attr('data-csa-c-delivery-time')))

  for (const sourceText of candidates) {
    const info = getAmazonDeliveryInfo(marketplace, sourceText, now)
    if (info) return { deliveryDays: info.text, sourceText }
  }
  return {
    deliveryDays: null,
    sourceText: candidates.values().next().value || null,
  }
}
