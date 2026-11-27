import type { Implementation } from '../packages/node-sdk'
import { builtins } from './builtin'
import { amazonNodes } from './amazon'

export const allNodes = new Map<string, Implementation>([
  ...builtins,
  ...amazonNodes,
])
