# Seller Flow

基于 Electron、React、TypeScript 和 React Flow 的本地节点编辑器。首次启动会打开一条已连好的六节点示例，使用随应用提供的四条商品记录。

## 启动

使用 Node.js 24.22.1 和 pnpm 11.25.0，在项目根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm exec install-electron
pnpm dev
```

已安装依赖和 Electron 运行时后，日常开发只需执行 `pnpm dev`。生产构建使用 `pnpm build`，随后用 `pnpm start` 打开构建结果。

## 运行示例

点击「运行工作流」。字符串输入提供 `sample://catalog`，HTTP 节点会在本机临时启动只监听回环地址的示例服务，发起真实请求，并在请求结束后关闭服务。替换字符串为自己的 HTTP(S) 地址即可切换数据源。

| 节点 | 示例行为 |
| --- | --- |
| 字符串输入 | 输出可编辑的文本或地址 |
| HTTP 请求 | GET 或无请求体的 POST，支持配置超时，响应上限 10 MB |
| JSON 解析 | 解析响应，可用点号路径提取对象字段或数组元素 |
| 数据过滤 | 按 `price ≥ 100` 从四条商品记录中保留三条 |
| SQLite 写入 | 以事务追加三行到 `catalog.sqlite` 的 `products` 表，`data` 列保存 JSON，原记录继续传向下游 |
| CSV 导出 | 按全部记录的字段并集生成带 UTF-8 BOM 的 `catalog.csv` |

选中节点后切换到底部「数据预览」可查看本次输出。将价格阈值改成 200，再次运行，预期保留一条记录。点击「输出目录」可查看实际文件。SQLite 每次运行追加记录，CSV 每次运行写入独立目录。

## 编辑与恢复

- 从节点库拖入画布，或单击添加。拖动节点可调整位置。从输出圆点拖到输入圆点可连线，编辑器校验端口类型、重复输入与环路。
- 单击节点，在右侧修改名称和参数。选中节点或连线后按 Delete 删除。滚轮缩放，拖动画布空白处平移。
- 使用 Ctrl+Enter 运行，工具栏可停止执行。失败节点的下游会跳过，独立分支继续运行。
- 工作区自动保存在 Electron 用户数据目录的 `workspace.aflow`，重新启动后恢复节点、连线、参数及视口。「保存」或 Ctrl+S 可另存工作流文件，「打开」可载入文件。
- 「新建工作流」打开空白画布，空白画布上的「载入六节点示例」可重新载入示例。运行日志和预览对应当前会话的最近一次执行。

## 架构与验证

- `apps/desktop` 管理窗口、工作流文件和窄接口 IPC。React 渲染进程开启上下文隔离与沙箱，通过 preload 调用执行能力。
- `packages/node-sdk` 定义配置字段、具名端口、执行上下文与版本化工作流协议。节点类型及版本、配置、位置和端口连线使用 JSON 序列化，扩展名为 `.aflow`。
- `packages/workflow-core` 负责图校验、环检测、按依赖调度、并发控制与运行事件。一个输入端口最多接收一条连线，一个输出可以分发给多个下游。
- `plugins/builtin` 注册节点定义及执行函数，属性面板根据字段定义生成表单。
- `apps/workflow-worker` 在独立 Worker Thread 中运行引擎，为节点提供 HTTP、Drizzle ORM / SQLite 和 CSV 文件能力。

```sh
pnpm test
pnpm build
pnpm test:desktop
```

集成测试读取实际 SQLite 和 CSV 产物。桌面测试使用临时用户目录启动 Electron，覆盖拖放、连线、编辑、执行、保存、加载和关闭重开。系统文件选择框在测试中返回临时文件路径。

