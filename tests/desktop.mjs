import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { _electron as electron, expect } from '@playwright/test'
import electronPath from 'electron'

const profile = await mkdtemp(join(tmpdir(), 'seller-flow-desktop-'))
const snapshot = join(profile, 'roundtrip.aflow')
let app
async function launch() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({
    executablePath: electronPath,
    args: ['--user-data-dir=' + profile, resolve('.')],
    env,
  })
  const page = await app.firstWindow()
  page.on('pageerror', (err) => console.error(err))
  return page
}
try {
  let page = await launch()
  await expect(page.locator('.node-card')).toHaveCount(6)
  await page.getByRole('button', { name: '运行工作流' }).click()
  await expect(page.locator('footer')).toContainText('运行成功', { timeout: 20000 })
  await expect(page.locator('.log-row b.success')).toHaveCount(6)
  await page.getByTestId('node-core.filter').click()
  await page.getByRole('button', { name: '数据预览' }).click()
  await expect(page.locator('.preview pre')).toContainText('SF-103')
  await page.getByLabel('比较值', { exact: true }).fill('200')
  await page.getByRole('button', { name: '运行工作流' }).click()
  await expect(page.locator('footer')).toContainText('运行成功')
  await page.getByRole('button', { name: '数据预览' }).click()
  await expect(page.locator('.preview strong')).toContainText('1 条记录')

  const card = page.getByTestId('node-core.string')
  const old = await card.boundingBox()
  await page.mouse.move(old.x + 40, old.y + 15)
  await page.mouse.down()
  await page.mouse.move(old.x + 62, old.y + 44, { steps: 8 })
  await page.mouse.up()
  const moved = await card.boundingBox()
  assert.ok(Math.abs(moved.x - old.x) > 12)

  // Substitute only the native path picker. Serialization and file IO use the production IPC handlers.
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
  }, snapshot)
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('工作流文件已保存')
  const saved = JSON.parse(await readFile(snapshot, 'utf8'))
  assert.equal(saved.nodes[3].config.value, '200')
  assert.notEqual(saved.nodes[0].position.x, 0)

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '新建工作流' }).click()
  await expect(page.locator('.node-card')).toHaveCount(0)
  for (const [name, x, y] of [
    ['字符串输入', 100, 100],
    ['JSON 解析', 400, 100],
  ]) {
    await page
      .locator('.lib-node')
      .filter({ hasText: name })
      .dragTo(page.locator('.graph'), { targetPosition: { x, y } })
  }
  await expect(page.locator('.node-card')).toHaveCount(2)
  const output = page.getByTestId('node-core.string').locator('.react-flow__handle-right')
  const input = page.getByTestId('node-core.json').locator('.react-flow__handle-left')
  await output.dragTo(input)
  await expect(page.locator('.react-flow__edge')).toHaveCount(1)
  await page.getByTestId('node-core.json').click()
  await page.getByRole('button', { name: '删除节点' }).click()
  await expect(page.locator('.react-flow__edge')).toHaveCount(0)

  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, snapshot)
  await page.getByRole('button', { name: '打开', exact: true }).click()
  await expect(page.locator('.node-card')).toHaveCount(6)
  await expect(page.locator('footer')).toContainText('已自动保存')
  await app.close()
  app = undefined
  page = await launch()
  await expect(page.locator('.react-flow__edge')).toHaveCount(5)
  await page.getByTestId('node-core.filter').click()
  await expect(page.getByLabel('比较值', { exact: true })).toHaveValue('200')
  const restored = await page.evaluate(() => window.flowAPI.restore())
  assert.deepEqual(restored.nodes, saved.nodes)
  assert.deepEqual(restored.edges, saved.edges)
  console.log('Electron passed: six nodes, preview, editing, drag/drop, wiring, save/open, restart recovery.')
} finally {
  if (app) await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
}
