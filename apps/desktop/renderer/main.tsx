import React from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './studio.css'
import { Studio } from './Studio'
import type { DesktopAPI } from '../../../packages/node-sdk'

declare global {
  interface Window {
    flowAPI: DesktopAPI
  }
}
createRoot(document.getElementById('root')!).render(
  <ReactFlowProvider>
    <Studio />
  </ReactFlowProvider>,
)
