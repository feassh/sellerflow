import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopAPI, RunEvent } from '../../packages/node-sdk'

const api: DesktopAPI = {
  restore: () => ipcRenderer.invoke('flow:restore'),
  remember: (flow) => ipcRenderer.invoke('flow:remember', flow),
  save: (flow) => ipcRenderer.invoke('flow:save', flow),
  open: () => ipcRenderer.invoke('flow:open'),
  run: (flow) => ipcRenderer.invoke('flow:run', flow),
  stop: () => ipcRenderer.invoke('flow:stop'),
  showOutputs: () => ipcRenderer.invoke('flow:outputs'),
  onEvent: (cb) => {
    const listener = (_: unknown, e: RunEvent) => cb(e)
    ipcRenderer.on('flow:event', listener)
    return () => {
      ipcRenderer.removeListener('flow:event', listener)
    }
  },
}
contextBridge.exposeInMainWorld('flowAPI', api)
