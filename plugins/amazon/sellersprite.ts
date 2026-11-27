import { createHash } from 'node:crypto'
import {
  SELLERSPRITE_EXTENSION_BASE_URL,
  SELLERSPRITE_EXTENSION_ID,
  SELLERSPRITE_LANGUAGE,
  SELLERSPRITE_LOGIN_BASE_URL,
  SELLERSPRITE_QUICK_VIEW_PATH_PREFIX,
  SELLERSPRITE_RESPONSE_NEED_REAUTH,
  SELLERSPRITE_RESPONSE_OK,
  SELLERSPRITE_SOURCE,
  SELLERSPRITE_VERSION,
  getErrorMessage,
  isAbortError,
  sleep,
  type AmazonMarketplace,
} from './config'
import { calculateBusinessTk, calculateSellerSpriteTk } from './signature'

export interface SellerSpriteAccountCredential {
  username: string
  password: string
}

export interface ProductBsrRankInput {
  rank: number
  main: boolean
  id: string
  label: string
  text: string
  href: string
}

export interface ProductSellerSpriteData {
  sellerType?: string
  units?: number
  available?: number
  bsrList: ProductBsrRankInput[]
}

interface QuickViewItem {
  asin?: string
  seller_type?: string
  units?: number | string
  available?: number | string
  bsrList?: Array<{
    rank?: number | string
    main?: boolean
    id?: string
    label?: string
    text?: string
    href?: string
  }>
}

export interface QuickViewResponse {
  code?: string
  message?: string
  error?: string
  data?: {
    token?: string
    total?: number
    items?: QuickViewItem[]
  }
}

export class SellerSpriteAuthenticationError extends Error {
  public constructor(message: string) {
    super(message)
    this.name = 'SellerSpriteAuthenticationError'
  }
}

const MD5_HEX_RE = /^[a-f0-9]{32}$/i

function toMd5Password(password: string): string {
  return MD5_HEX_RE.test(password) ? password : createHash('md5').update(password).digest('hex')
}

export function parseSellerSpriteAccounts(raw: string): SellerSpriteAccountCredential[] {
  const accounts: SellerSpriteAccountCredential[] = []
  const seen = new Set<string>()
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = line.match(/^([^,:\t\s]+)\s*[,:\t]\s*(.+)$/)
    if (!match) {
      throw new Error(`卖家精灵账号格式不正确：「${line}」，请使用 邮箱,密码 或 邮箱:密码`)
    }
    const username = match[1].trim()
    const password = match[2].trim()
    if (!username || !password) continue
    if (seen.has(username)) continue
    seen.add(username)
    accounts.push({ username, password })
  }
  return accounts
}

function getLoginBaseUrl(): string {
  return process.env.SELLER_FLOW_SELLERSPRITE_LOGIN_URL?.trim() || SELLERSPRITE_LOGIN_BASE_URL
}

function getExtensionBaseUrl(): string {
  return (
    process.env.SELLER_FLOW_SELLERSPRITE_EXT_URL?.trim()?.replace(/\/+$/, '') ||
    SELLERSPRITE_EXTENSION_BASE_URL
  )
}

export class SellerSpriteSession {
  private authToken = ''
  private activeUsername = ''
  private readonly invalidAccounts = new Set<string>()

  public constructor(private readonly accounts: SellerSpriteAccountCredential[]) {}

  public getAccountCount(): number {
    return this.accounts.length
  }

  public getActiveUsername(): string {
    return this.activeUsername
  }

  public getAuthToken(): string {
    return this.authToken
  }

  public async ensureSession(
    onLog: (msg: string) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    return this.authToken || (await this.rotateLogin(onLog, signal))
  }

  public async rotateLogin(onLog: (msg: string) => void, signal?: AbortSignal): Promise<string> {
    const available = this.accounts.filter((a) => !this.invalidAccounts.has(a.username))
    if (available.length === 0) {
      throw new SellerSpriteAuthenticationError('没有可用的卖家精灵账号，请检查账号密码配置')
    }

    const maxAttempts = 3
    for (const account of available) {
      onLog(`[卖家精灵] 尝试使用账号 [${account.username}] 登录授权...`)
      let attempt = 1
      while (attempt <= maxAttempts) {
        const res = await this.loginOnce(account.username, account.password, signal)
        if (res.status === 'success') {
          this.authToken = res.token
          this.activeUsername = account.username
          onLog(`[卖家精灵] 账号 [${account.username}] 登录成功，已获取会话 Token`)
          return res.token
        }
        if (res.status === 'network-error') {
          onLog(
            `[卖家精灵] 账号 [${account.username}] 登录网络异常 (${attempt}/${maxAttempts}): ${res.message}`,
          )
          attempt++
          if (attempt <= maxAttempts) await sleep(2000, signal)
          continue
        }
        this.invalidAccounts.add(account.username)
        onLog(`[卖家精灵] 账号 [${account.username}] 凭证失效，已标记跳过：${res.message}`)
        break
      }
    }

    throw new SellerSpriteAuthenticationError('所有配置的卖家精灵账号均登录失败，任务已中止')
  }

  public async fetchQuickViewWithRetry(
    asins: string[],
    marketplace: AmazonMarketplace,
    onLog: (msg: string) => void,
    signal?: AbortSignal,
  ): Promise<QuickViewResponse> {
    let token = await this.ensureSession(onLog, signal)
    const maxAttempts = 2
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const result = await this.requestQuickView(asins, marketplace, token, signal)
      if (result.status === 'network-error') {
        onLog(`[卖家精灵] 竞品接口网络异常 (${attempt}/${maxAttempts}): ${result.error}`)
        if (attempt < maxAttempts) {
          await sleep(2000, signal)
          continue
        }
        throw new Error(result.error)
      }

      const code = result.data.code
      if (code === SELLERSPRITE_RESPONSE_OK) {
        return result.data
      }

      if (code === SELLERSPRITE_RESPONSE_NEED_REAUTH) {
        onLog('[卖家精灵] 会话 Token 已失效，正在触发自动重新登录轮换...')
        this.authToken = ''
        token = await this.rotateLogin(onLog, signal)
        continue
      }

      throw new Error(`卖家精灵接口异常 [${code ?? 'UNKNOWN'}]: ${result.data.message || '未知错误'}`)
    }

    throw new Error('卖家精灵竞品接口在重新授权后仍调用失败')
  }

  private async loginOnce(
    email: string,
    password: string,
    signal?: AbortSignal,
  ): Promise<
    | { status: 'success'; token: string }
    | { status: 'credential-error'; message: string }
    | { status: 'network-error'; message: string }
  > {
    try {
      const passwordMd5 = toMd5Password(password)
      const tk = calculateSellerSpriteTk(email + passwordMd5)
      const loginUrl = new URL(getLoginBaseUrl())
      for (const [k, v] of Object.entries({
        email,
        password: passwordMd5,
        tk,
        version: SELLERSPRITE_VERSION,
        language: SELLERSPRITE_LANGUAGE,
        extension: SELLERSPRITE_EXTENSION_ID,
        source: SELLERSPRITE_SOURCE,
      })) {
        loginUrl.searchParams.set(k, v)
      }

      const response = await fetch(loginUrl, {
        method: 'GET',
        signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
      })
      if (!response.ok) {
        return { status: 'network-error', message: `HTTP ${response.status}` }
      }
      const resData = (await response.json()) as QuickViewResponse
      if (resData?.code === SELLERSPRITE_RESPONSE_OK) {
        const token = typeof resData.data?.token === 'string' ? resData.data.token : ''
        if (!token) return { status: 'credential-error', message: '登录响应缺少 token' }
        return { status: 'success', token }
      }
      return {
        status: 'credential-error',
        message: resData?.message || resData?.error || '用户名或密码错误',
      }
    } catch (error) {
      if (isAbortError(error)) throw error
      return { status: 'network-error', message: getErrorMessage(error) }
    }
  }

  private async requestQuickView(
    asins: string[],
    marketplace: AmazonMarketplace,
    token: string,
    signal?: AbortSignal,
  ): Promise<
    | { status: 'response'; data: QuickViewResponse }
    | { status: 'network-error'; error: string }
  > {
    try {
      const asinsStr = asins.join(',')
      const urlPath = `${SELLERSPRITE_QUICK_VIEW_PATH_PREFIX}${marketplace}`
      const { tk } = calculateBusinessTk(urlPath, { asins: asinsStr })
      const apiUrl = new URL(`${getExtensionBaseUrl()}${urlPath}`)
      for (const [k, v] of Object.entries({
        asins: asinsStr,
        source: SELLERSPRITE_SOURCE,
        miniMode: 'false',
        withRelation: 'true',
        withSaleTrend: 'false',
        tk,
        version: SELLERSPRITE_VERSION,
        language: SELLERSPRITE_LANGUAGE,
        extension: SELLERSPRITE_EXTENSION_ID,
      })) {
        apiUrl.searchParams.set(k, v)
      }

      const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6',
      }
      if (token) headers['auth-token'] = token

      const response = await fetch(apiUrl, { method: 'GET', signal, headers })
      if (!response.ok) {
        return { status: 'network-error', error: `HTTP ${response.status}` }
      }
      const data = (await response.json()) as QuickViewResponse
      return { status: 'response', data }
    } catch (error) {
      if (isAbortError(error)) throw error
      return { status: 'network-error', error: getErrorMessage(error) }
    }
  }
}

function toOptionalString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function toOptionalNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

export function buildSellerSpriteDetailsByAsin(
  response?: QuickViewResponse | null,
): Map<string, ProductSellerSpriteData> {
  const map = new Map<string, ProductSellerSpriteData>()
  const items = response?.data?.items
  if (!Array.isArray(items)) return map

  for (const item of items) {
    const asin = toOptionalString(item.asin)
    if (!asin) continue
    const bsrList: ProductBsrRankInput[] = Array.isArray(item.bsrList)
      ? item.bsrList
          .map((b) => {
            const rank = toOptionalNumber(b.rank)
            const id = toOptionalString(b.id)
            if (rank === undefined || !id) return null
            return {
              rank,
              main: b.main === true,
              id,
              label: toOptionalString(b.label) || '',
              text: toOptionalString(b.text) || '',
              href: toOptionalString(b.href) || '',
            }
          })
          .filter((x): x is ProductBsrRankInput => x !== null)
      : []

    const details: ProductSellerSpriteData = {
      sellerType: toOptionalString(item.seller_type),
      units: toOptionalNumber(item.units),
      available: toOptionalNumber(item.available),
      bsrList,
    }
    if (
      details.sellerType ||
      details.units !== undefined ||
      details.available !== undefined ||
      details.bsrList.length > 0
    ) {
      map.set(asin, details)
    }
  }
  return map
}
