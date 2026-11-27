import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron'
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { catalog } from '../../plugins/registry'
import { validateFlow } from '../../packages/workflow-core/graph'
import { readFlow, writeFlow } from './storage'

let win: BrowserWindow | null = null
let worker: Worker | undefined
let writing: Promise<void> = Promise.resolve()
const workspace = () => join(app.getPath('userData'), 'workspace.aflow')
const artifacts = () => join(app.getPath('userData'), 'outputs')
const filters = [{ name: 'Seller Flow 工作流', extensions: ['aflow', 'json'] }]

function registerIPC() {
  ipcMain.handle('flow:restore', async () => {
    try {
      return await readFlow(workspace())
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  })
  ipcMain.handle('flow:remember', (_, flow) => {
    const save = writing.then(() => writeFlow(workspace(), flow))
    writing = save.catch(() => {})
    return save
  })
  ipcMain.handle('flow:save', async (_, data) => {
    const flow = validateFlow(data, catalog)
    const selected = await dialog.showSaveDialog(win!, {
      filters,
      defaultPath: flow.name.replace(/[\\/:*?"<>|]/g, '_') + '.aflow',
    })
    if (selected.canceled || !selected.filePath) return false
    await writeFlow(selected.filePath, flow)
    return true
  })
  ipcMain.handle('flow:open', async () => {
    const selected = await dialog.showOpenDialog(win!, { filters, properties: ['openFile'] })
    return selected.canceled ? null : readFlow(selected.filePaths[0])
  })
  ipcMain.handle('flow:outputs', async () => {
    await mkdir(artifacts(), { recursive: true })
    const error = await shell.openPath(artifacts())
    if (error) throw new Error(error)
  })
  ipcMain.handle('flow:run', async (event, data) => {
    if (worker) throw new Error('已有工作流正在运行')
    const flow = validateFlow(data, catalog, true)
    const current = new Worker(join(__dirname, 'worker.js'), {
      workerData: { flow, root: artifacts(), id: randomUUID() },
    })
    worker = current
    try {
      return await new Promise((resolve, reject) => {
        current.on('message', (msg) => {
          if (msg.event && !event.sender.isDestroyed()) event.sender.send('flow:event', msg.event)
          else if (msg.result) resolve(msg.result)
          else if (msg.error) reject(new Error(msg.error))
        })
        current.once('error', reject)
        current.once('exit', (code) => reject(new Error('执行线程已退出（' + code + '）')))
      })
    } finally {
      worker = undefined
    }
  })
  ipcMain.handle('flow:stop', () => worker?.postMessage('stop'))
}
function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 940,
    minWidth: 960,
    minHeight: 640,
    autoHideMenuBar: true,
    title: 'Seller Flow',
    backgroundColor: '#0c0e12',
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  let closing = false
  win.on('close', (event) => {
    if (closing) return
    event.preventDefault()
    closing = true
    worker?.postMessage('stop')
    void writing.finally(() => win?.close())
  })
  win.on('closed', () => {
    win = null
  })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}
app.whenReady().then(() => {
  nativeTheme.themeSource = 'dark'
  registerIPC()
  createWindow()
  app.on('activate', () => {
    if (!win) createWindow()
  })
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
