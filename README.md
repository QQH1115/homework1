# 小件 · 校园快递取件小助手

> 一句话：把“取件码 + 驿站 + 是什么东西”说给我，小件帮你记住，取完帮你划掉。

这是「构建一个能说会做的智能体」（作业 16760）的独立小项目：**4 个 MCP 工具、2 张 SQLite 表、1 个单页界面、10 项测试**。不用 API Key，不用框架，只用 Node.js 基础能力和官方 MCP SDK。

## 为什么做这个

大学生的快递取件信息散落在短信、聊天记录和截图里：取件码、驿站位置、是哪件东西，到了驿站才发现记不清。通用聊天机器人可以提醒你，但不会真的帮你记录、查询、勾掉。

小件只做**一件事**：用一句自然语言管理校园快递的取件清单。

## 功能与示例

| 说法 | 小件做什么 |
|---|---|
| `记快递：中通，取件码 3-2-1104，东区菜鸟驿站，耳机` | 解析并存入 SQLite，右侧清单出现待取快递 |
| `查看我的快递` | 列出所有待取快递 |
| `查看已取快递` | 列出已经取走的快递 |
| `查看全部快递` | 列出全部记录 |
| `把取件码 3-2-1104 标记为已取` | 按取件码找到快递并标记已取 |
| `把快递 #1 标记为已取` | 按编号标记已取 |
| `已经取了` | 多轮上下文：指代上一轮或本次会话中最后一件快递 |
| `删除快递 #1` | 删除记录错误的快递 |

所有操作都经过 MCP 工具；右侧界面有“已经取了”“删除记录”按钮，背后也是发送对应的自然语言指令。

## 快速开始

环境要求：**Node.js ≥ 22.13**（内置 `node:sqlite`）。

```bash
npm install
npm start
```

打开 <http://127.0.0.1:3000>。首次启动会自动创建 `data/parcels.db`。不需要配置任何 API Key。

测试：

```bash
npm test
# tests 10 / pass 10 / fail 0
```

可用环境变量：`PORT`（默认 3000）、`HOST`（默认 127.0.0.1）、`PARCEL_DB`（SQLite 文件路径，默认 `data/parcels.db`）。

## 四个 MCP 工具

| 工具 | 输入 | 作用 |
|---|---|---|
| `add_parcel` | `courier`、`pickup_code`、`station`、`item?` | 记一件快递 |
| `list_parcels` | `status?: pending / picked / all` | 查看快递 |
| `mark_picked` | `id` | 标记已取 |
| `delete_parcel` | `id` | 删除记录 |

工具由 `@modelcontextprotocol/sdk` 的 `McpServer.registerTool` 注册，参数用 `zod` 校验；对外提供真实 `tools/list` 与 `tools/call`。

## 它是怎么工作的

```text
浏览器（public/index.html）
        │  POST /api/chat  { sessionId, message }
        ▼
src/server.js   Node 内置 HTTP 服务
        ▼
src/agent.js    ParcelAgent：中文规则意图识别 + 参数提取 + 调用工具
        ▼  MCP Client（官方 SDK，InMemoryTransport）
src/mcp-server.js  4 个工具 + zod 校验
        ▼
src/store.js   SQLite（Node 内置 node:sqlite）
```

- **不做大模型**：用容易看懂的中文关键词 + 正则理解“记快递 / 查看 / 已取 / 删除”等固定意图。这样没有 API Key、没有网络也能稳定运行。
- **MCP 是真的**：Agent 不是直接调用 Store，而是通过官方 MCP Client 发 `tools/list` / `tools/call`。为让代码更短，客户端和服务端用官方 SDK 的 `InMemoryTransport` 在同一进程连接，仍然是完整协议。
- **两张表**：`parcels`（id、快递公司、取件码、驿站、物品、状态、创建/取件时间）；`sessions`（保存每个会话最后操作的快递 id，用于“已经取了”的指代）。
- **没有的外部依赖**：不需要数据库服务、不访问外网、不需要 `DEEPSEEK_API_KEY`，也没有构建步骤。

## 目录结构

```text
homework1-parcel-assistant/
├─ public/index.html      单页界面（内联 CSS/JS，无外部 CDN）
├─ src/store.js           SQLite 存储
├─ src/mcp-server.js      4 个 MCP 工具
├─ src/agent.js           中文意图识别 + MCP 调用
├─ src/server.js          HTTP 服务 + REST API
├─ tests/parcel.test.js   10 项 node:test 测试
├─ docs/                  博客稿、构建与提交说明
└─ package.json
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 返回 `4` 个工具名称 |
| GET | `/api/parcels?status=all` | 读取清单与统计 |
| POST | `/api/chat` | `{ sessionId, message }` → 回复、工具轨迹、最新快递清单 |

## 验证

- `npm test`：**10 / 10 通过**（工具清单、自然语言记快递、三种查看、按取件码标记、上下文“已经取了”、删除及错误、帮助/兜底、参数校验、HTTP 接口、数据库重开后仍在）。
- 无头 Edge 实测：记快递 → 查看 → 点击“已经取了” → 切到“已取”标签；控制台 0 错误，390px 无横向溢出。

## 已知边界（简单项目的取舍）

- 只用关键词/正则，不会开放式聊天，也不会理解特别口语化的长句；按表格里的说法最稳。
- 数据存在本机 SQLite，单用户；没有登录、没有云同步。
- 不读取短信，不自动识别快递公司短信；取件码仍需用户说一句。
- 没有图片、语音、LLM Function Calling、多用户等“大”功能。这份作业的目标是**先做一个小而完整、自己能讲明白的能说会做助手**。
