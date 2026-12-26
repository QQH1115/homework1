import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ParcelStore } from './store.js';
import { ParcelAgent } from './agent.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const INDEX = path.join(ROOT, 'public', 'index.html');

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req, limit = 32768) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('请求内容太大'), { statusCode: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('请求不是合法 JSON'), { statusCode: 400 }); }
}

export function createHttpServer({ agent }) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, name: '小件 · 校园快递取件小助手', version: '1.0.0', mode: 'local-rule', tools: agent.tools.map((t) => t.name) });
      }
      if (req.method === 'GET' && url.pathname === '/api/parcels') {
        const status = ['pending', 'picked', 'all'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'all';
        const result = await agent.callTool('list_parcels', { status });
        if (!result.ok) return sendJson(res, 500, { error: result.error });
        const all = (await agent.callTool('list_parcels', { status: 'all' })).data?.parcels || [];
        return sendJson(res, 200, { ...result.data, stats: { total: all.length, pending: all.filter((p) => p.status === 'pending').length, picked: all.filter((p) => p.status === 'picked').length } });
      }
      if (req.method === 'POST' && url.pathname === '/api/chat') {
        const body = await readJson(req);
        const message = String(body.message ?? '').trim();
        if (!message || message.length > 500) return sendJson(res, 400, { error: message ? '消息不能超过 500 个字符' : '消息不能为空' });
        const sessionId = String(body.sessionId || 'default').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80) || 'default';
        const result = await agent.chat({ sessionId, message });
        return sendJson(res, 200, result);
      }
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(INDEX));
      }
      return sendJson(res, 404, { error: 'Not found' });
    } catch (error) {
      console.error('[小件] 请求出错：', error);
      return sendJson(res, error.statusCode || 500, { error: error.message || '服务器出错了' });
    }
  });
}

async function main() {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT) || 3000;
  const dbPath = process.env.PARCEL_DB || path.join(ROOT, 'data', 'parcels.db');
  const store = new ParcelStore(dbPath);
  const agent = await ParcelAgent.create(store);
  const server = createHttpServer({ agent });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  console.log(`小件已启动：http://${host}:${port}`);
  console.log(`MCP 工具 ${agent.tools.length} 个：${agent.tools.map((t) => t.name).join('、')}`);
  console.log(`数据库：${dbPath}`);
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await new Promise((resolve) => server.close(resolve));
    await agent.close();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => { console.error('启动失败：', error); process.exit(1); });
}
