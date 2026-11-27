import { parentPort, workerData } from 'node:worker_threads'
import { runWorkflow } from '../../packages/workflow-core/engine'
import { allNodes } from '../../plugins/all'
import { createServices } from './services'

const port = parentPort!
const abort = new AbortController()
port.on('message', (message) => {
  if (message === 'stop') abort.abort(new Error('运行已停止'))
})
runWorkflow(
  workerData.flow,
  allNodes,
  createServices(workerData.root, workerData.id),
  abort.signal,
  (event) => port.postMessage({ event }),
)
  .then(
    (result) => port.postMessage({ result }),
    (error) => port.postMessage({ error: String(error.message ?? error) }),
  )
  .finally(() => port.close())
