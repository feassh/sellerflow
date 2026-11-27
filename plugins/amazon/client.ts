import {
  AMAZON_FALLBACK_COOKIE_VALUE,
  AMAZON_PATH,
  AMAZON_RISK_CONTROL_HTML_MARKERS,
  AMAZON_RISK_CONTROL_HTTP_STATUS,
  getErrorMessage,
  isAbortError,
  resolveAmazonMarketplace,
  sleep,
  throwIfAborted,
  type AmazonMarketplace,
  type AmazonMarketplaceConfig,
} from './config'

const SOURCE_CSRF_TOKEN_RE = /&quot;anti-csrftoken-a2z&quot;:&quot;(.*?)&quot;/
const ADDRESS_SELECTION_CSRF_TOKEN_RE = /CSRF_TOKEN\s*:\s*"([^"]+)"/

const PLATFORMS = [
  { oscpu: 'Windows NT 10.0; Win64; x64', suffix: 'Safari/537.36' },
  { oscpu: 'Macintosh; Intel Mac OS X 10_15_7', suffix: 'Safari/537.36' },
  { oscpu: 'Macintosh; Intel Mac OS X 14_0', suffix: 'Safari/605.1.15' },
  { oscpu: 'X11; Linux x86_64', suffix: 'Safari/537.36' },
]

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

export function generateUserAgent(): string {
  const platform = PLATFORMS[randomInt(0, PLATFORMS.length - 1)]
  const major = randomInt(118, 132)
  const build = `${randomInt(1000, 6999)}.${randomInt(10, 299)}`
  return `Mozilla/5.0 (${platform.oscpu}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.${build} ${platform.suffix}`
}

export class AmazonRiskControlError extends Error {
  public constructor(message: string) {
    super(message)
    this.name = 'AmazonRiskControlError'
  }
}

export class HttpStatusError extends Error {
  public constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message)
    this.name = 'HttpStatusError'
  }
}

function parseSetCookieHeaders(headers: Headers): Map<string, string> {
  const cookies = new Map<string, string>()
  const raw = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
  for (const header of raw) {
    const [pair] = header.split(';')
    const sep = pair.indexOf('=')
    if (sep <= 0) continue
    cookies.set(pair.slice(0, sep).trim(), pair.slice(sep + 1).trim())
  }
  return cookies
}

function serializeCookies(cookies: ReadonlyMap<string, string>): string {
  return Array.from(cookies, ([k, v]) => `${k}=${v}`).join('; ')
}

function findCookieByPrefix(cookies: ReadonlyMap<string, string>, prefix: string): string {
  for (const [k, v] of cookies) {
    if (k.startsWith(prefix)) return v
  }
  return ''
}

function assertNoRiskControlHtml(html: string): void {
  const lower = html.toLowerCase()
  const matched = AMAZON_RISK_CONTROL_HTML_MARKERS.find((m) => lower.includes(m))
  if (matched) {
    throw new AmazonRiskControlError(`亚马逊返回风控验证页面，命中特征: ${matched}`)
  }
}

export class AmazonHttpClient {
  private userAgent = generateUserAgent()

  public constructor(
    private readonly minDelaySec = 1.5,
    private readonly maxDelaySec = 3.5,
  ) {}

  private async waitRequestDelay(signal?: AbortSignal): Promise<void> {
    const min = Math.max(0, Math.min(this.minDelaySec, this.maxDelaySec))
    const max = Math.max(min, this.maxDelaySec)
    const ms = Math.round((min + (max - min) * Math.random()) * 1000)
    if (ms > 0) await sleep(ms, signal)
  }

  public async getCookies(
    marketplace: AmazonMarketplace,
    zipOverride: string,
    onLog: (msg: string) => void,
    signal?: AbortSignal,
  ): Promise<{
    success: boolean
    cookies: string
    address: string
    marketplaceConfig: AmazonMarketplaceConfig
  }> {
    const config = resolveAmazonMarketplace(marketplace)
    const zipCode = zipOverride.trim() || config.zipCode
    const probeUrl = `${config.baseUrl}${AMAZON_PATH.COOKIE_PROBE}`

    onLog(`[会话] 正在进行 ${config.code} 站点配送地址 Cookie 握手（邮编: ${zipCode}）...`)
    try {
      await this.waitRequestDelay(signal)
      const sessionRes = await fetch(probeUrl, {
        signal,
        headers: {
          'User-Agent': this.userAgent,
          'Content-Type': 'text/html;charset=UTF-8',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
      })
      if (!sessionRes.ok) throw new HttpStatusError(`首页访问失败: HTTP ${sessionRes.status}`, sessionRes.status)
      const cookieMap = parseSetCookieHeaders(sessionRes.headers)
      const sessionId = cookieMap.get('session-id') || ''
      const cookieHeader = serializeCookies(cookieMap)
      const probeHtml = await sessionRes.text()
      const sourceCsrf = probeHtml.match(SOURCE_CSRF_TOKEN_RE)?.[1] || ''

      let csrfToken = ''
      try {
        await this.waitRequestDelay(signal)
        const selRes = await fetch(`${config.baseUrl}${AMAZON_PATH.ADDRESS_SELECTIONS}`, {
          signal,
          headers: {
            'User-Agent': this.userAgent,
            'Content-Type': 'text/html;charset=UTF-8',
            Referer: probeUrl,
            Cookie: cookieHeader,
            'anti-csrftoken-a2z': sourceCsrf,
          },
        })
        if (selRes.ok) {
          const selHtml = await selRes.text()
          csrfToken = selHtml.match(ADDRESS_SELECTION_CSRF_TOKEN_RE)?.[1] || ''
        }
      } catch (e) {
        if (isAbortError(e)) throw e
      }

      await this.waitRequestDelay(signal)
      const addrRes = await fetch(`${config.baseUrl}${AMAZON_PATH.ADDRESS_CHANGE}`, {
        method: 'POST',
        signal,
        headers: {
          'User-Agent': this.userAgent,
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'anti-csrftoken-a2z': csrfToken,
        },
        body: JSON.stringify({
          locationType: 'LOCATION_INPUT',
          zipCode,
          deviceType: 'web',
          storeContext: 'hpc',
          pageType: 'Detail',
          actionSource: 'glow',
        }),
      })
      if (!addrRes.ok) throw new HttpStatusError(`地址修改失败: HTTP ${addrRes.status}`, addrRes.status)

      const ubid = findCookieByPrefix(parseSetCookieHeaders(addrRes.headers), 'ubid-')
      if (!sessionId || !ubid) throw new Error('必要 Cookie 信息为空')

      let address = `${config.fallbackCountry} (${zipCode})`
      try {
        const body = (await addrRes.json()) as {
          address?: { countryCode?: string; state?: string; city?: string; district?: string }
        }
        if (body?.address) {
          const desc = [
            body.address.countryCode || config.code,
            body.address.state || '',
            body.address.city || '',
            body.address.district || '',
          ]
            .filter(Boolean)
            .join(' ')
            .trim()
          if (desc) address = desc
        }
      } catch {
        // use fallback address description
      }

      return {
        success: true,
        cookies: serializeCookies(
          new Map([
            [config.ubidCookieName, ubid],
            ['session-id', sessionId],
          ]),
        ),
        address,
        marketplaceConfig: config,
      }
    } catch (error) {
      if (isAbortError(error)) throw error
      onLog(`[警告] 动态地址 Cookie 握手失败（${getErrorMessage(error)}），启用默认备用 Cookie`)
      return {
        success: false,
        cookies: serializeCookies(
          new Map([
            [config.ubidCookieName, AMAZON_FALLBACK_COOKIE_VALUE.UBID],
            ['session-id', AMAZON_FALLBACK_COOKIE_VALUE.SESSION_ID],
          ]),
        ),
        address: `${config.fallbackCountry} (默认备用地址)`,
        marketplaceConfig: config,
      }
    }
  }

  public async fetchHtml(url: string, cookies: string, signal?: AbortSignal): Promise<string> {
    let lastError: unknown
    const maxAttempts = 3
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.waitRequestDelay(signal)
        const response = await fetch(url, {
          signal,
          headers: {
            'User-Agent': this.userAgent,
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            ...(cookies ? { Cookie: cookies } : {}),
          },
        })
        if (!response.ok) {
          if (AMAZON_RISK_CONTROL_HTTP_STATUS.has(response.status)) {
            throw new AmazonRiskControlError(`HTTP ${response.status} 风控限制`)
          }
          throw new HttpStatusError(`页面抓取异常: HTTP ${response.status}`, response.status)
        }
        const html = await response.text()
        assertNoRiskControlHtml(html)
        return html
      } catch (error) {
        if (isAbortError(error)) throw error
        lastError = error
        if (attempt < maxAttempts) {
          this.userAgent = generateUserAgent()
          const delayMs = Math.min(3000 * 2 ** (attempt - 1), 15_000)
          await sleep(delayMs, signal)
        }
      }
    }
    if (lastError instanceof AmazonRiskControlError) throw lastError
    throw new Error(`亚马逊页面请求异常: ${getErrorMessage(lastError)}`)
  }
}

export async function retryWithRecovery<T>(
  action: () => Promise<T>,
  options: {
    scope: string
    cooldownMs: number
    onLog: (msg: string) => void
    signal?: AbortSignal
  },
): Promise<T> {
  while (true) {
    throwIfAborted(options.signal)
    try {
      return await action()
    } catch (error) {
      if (isAbortError(error)) throw error
      if (options.cooldownMs <= 0) throw error
      const minutes = Math.max(1, Math.round(options.cooldownMs / 60_000))
      const kind = error instanceof AmazonRiskControlError ? '亚马逊风控' : '网络或请求异常'
      options.onLog(
        `[恢复] ${options.scope} 遇到${kind}（${getErrorMessage(error)}），将在 ${minutes} 分钟后从断点继续重试`,
      )
      await sleep(options.cooldownMs, options.signal)
      throwIfAborted(options.signal)
      options.onLog(`[恢复] ${options.scope} 冷却结束，正在重试...`)
    }
  }
}
