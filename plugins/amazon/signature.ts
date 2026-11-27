import { SELLERSPRITE_TKK } from './config'

const UINT32_MASK = 0xffffffff
const SIGNED_INT_MASK = 0x7fffffff
const UNSIGNED_INT_OFFSET = 0x80000000
const SIGNATURE_MODULO = 1e6
const ACCUMULATOR_SALT = '+-a^+6'
const FINAL_SALT = '+-3^+b+-f'

function shiftAndMix(value: number, salt: string): number {
  let result = value
  for (let index = 0; index < salt.length - 2; index += 3) {
    const rawShift = salt.charAt(index + 2)
    const shift = rawShift >= 'a' ? rawShift.charCodeAt(0) - 87 : Number(rawShift)
    const shifted = salt.charAt(index + 1) === '+' ? result >>> shift : result << shift
    result = salt.charAt(index) === '+' ? (result + shifted) & UINT32_MASK : result ^ shifted
  }
  return result
}

function utf8Bytes(input: string): number[] {
  const bytes: number[] = []
  for (let index = 0; index < input.length; index++) {
    let codePoint = input.charCodeAt(index)
    if (codePoint < 128) {
      bytes.push(codePoint)
      continue
    }
    if (codePoint < 2048) {
      bytes.push((codePoint >> 6) | 192)
    } else {
      if (
        (codePoint & 64512) === 55296 &&
        index + 1 < input.length &&
        (input.charCodeAt(index + 1) & 64512) === 56320
      ) {
        codePoint = 65536 + ((codePoint & 1023) << 10) + (input.charCodeAt(++index) & 1023)
        bytes.push((codePoint >> 18) | 240)
        bytes.push(((codePoint >> 12) & 63) | 128)
      } else {
        bytes.push((codePoint >> 12) | 224)
      }
      bytes.push(((codePoint >> 6) & 63) | 128)
    }
    bytes.push((codePoint & 63) | 128)
  }
  return bytes
}

export function calculateSellerSpriteTk(stringToSign: string, tkk = SELLERSPRITE_TKK): string {
  const [seedText, xorText] = tkk.split('.')
  const seed = Number(seedText) || 0
  const xorValue = Number(xorText) || 0
  let accumulator = seed
  for (const byte of utf8Bytes(stringToSign)) {
    accumulator += byte
    accumulator = shiftAndMix(accumulator, ACCUMULATOR_SALT)
  }
  accumulator = shiftAndMix(accumulator, FINAL_SALT)
  accumulator ^= xorValue
  if (accumulator < 0) {
    accumulator = UNSIGNED_INT_OFFSET + (accumulator & SIGNED_INT_MASK)
  }
  const result = accumulator % SIGNATURE_MODULO
  return `${result}.${result ^ seed}`
}

export function calculateBusinessTk(
  urlPath: string,
  params: Record<string, string>,
): { stringToSign: string; tk: string } {
  let stringToSign = ''
  if (params.asins) stringToSign = decodeURIComponent(params.asins)
  else if (params.asin) stringToSign = params.asin
  else if (params.q) stringToSign = params.q
  else stringToSign = urlPath

  return {
    stringToSign,
    tk: calculateSellerSpriteTk(stringToSign),
  }
}
