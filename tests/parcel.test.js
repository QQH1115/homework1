import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ParcelStore } from '../src/store.js';
import { ParcelAgent } from '../src/agent.js';
import { createHttpServer } from '../src/server.js';

async function fresh() {
  const store = new ParcelStore(':memory:');
  const agent = await ParcelAgent.create(store);
  return { store, agent };
}

test('MCP tools/list 返回 4 个工具：记、查、已取、删除', async () => {
  const { store, agent } = await fresh();
  try {
    const names = agent.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['add_parcel', 'delete_parcel', 'list_parcels', 'mark_picked']);
    assert.ok(agent.tools.every((t) => t.description && t.inputSchema?.type === 'object'));
  } finally { await agent.close(); store.close(); }
});

test('一句话记快递：解析公司、取件码、地点和物品并写入 SQLite', async () => {
  const { store, agent } = await fresh();
  try {
    const res = await agent.chat({ sessionId: 's1', message: '记快递：中通，取件码 3-2-1104，东区菜鸟驿站，耳机' });
    assert.match(res.reply, /已记下 #1：中通/);
    assert.equal(res.actions[0].tool, 'add_parcel');
    assert.equal(res.actions[0].ok, true);
    assert.equal(res.parcels.length, 1);
    assert.deepEqual(
      { courier: res.parcels[0].courier, pickup_code: res.parcels[0].pickup_code, station: res.parcels[0].station, item: res.parcels[0].item, status: res.parcels[0].status },
      { courier: '中通', pickup_code: '3-2-1104', station: '东区菜鸟驿站', item: '耳机', status: 'pending' },
    );
    assert.equal(res.stats.pending, 1);
  } finally { await agent.close(); store.close(); }
});

test('查看待取 / 已取 / 全部快递', async () => {
  const { store, agent } = await fresh();
  try {
    await agent.chat({ sessionId: 's1', message: '记快递：中通，取件码 3-2-1104，东区菜鸟驿站，耳机' });
    await agent.chat({ sessionId: 's1', message: '记快递：顺丰，取件码 A-102，北区快递柜，证件照' });
    let res = await agent.chat({ sessionId: 's1', message: '查看我的快递' });
    assert.match(res.reply, /还有 2 件快递没取/);
    assert.equal(res.actions[0].args.status, 'pending');
    res = await agent.chat({ sessionId: 's1', message: '查看已取快递' });
    assert.match(res.reply, /还没有已取记录/);
    await agent.chat({ sessionId: 's1', message: '把取件码 3-2-1104 标记为已取' });
    res = await agent.chat({ sessionId: 's1', message: '查看已取快递' });
    assert.match(res.reply, /已取快递 1 件/);
    assert.match(res.reply, /3-2-1104/);
    res = await agent.chat({ sessionId: 's1', message: '查看全部快递' });
    assert.match(res.reply, /全部快递 2 件/);
    assert.equal(res.actions[0].args.status, 'all');
  } finally { await agent.close(); store.close(); }
});

test('按取件码标记已取，重复标记保持幂等', async () => {
  const { store, agent } = await fresh();
  try {
    await agent.chat({ sessionId: 's1', message: '记快递：中通，取件码 3-2-1104，东区菜鸟驿站，耳机' });
    const marked = await agent.chat({ sessionId: 's1', message: '把取件码 3-2-1104 标记为已取' });
    assert.equal(marked.actions[0].tool, 'mark_picked');
    assert.equal(marked.parcels[0].status, 'picked');
    assert.ok(marked.parcels[0].picked_at);
    const firstPickedAt = marked.parcels[0].picked_at;
    const again = await agent.callTool('mark_picked', { id: 1 });
    assert.equal(again.ok, true);
    assert.equal(again.data.parcel.picked_at, firstPickedAt);
  } finally { await agent.close(); store.close(); }
});

test('多轮上下文：“已经取了”指代上一件快递', async () => {
  const { store, agent } = await fresh();
  try {
    await agent.chat({ sessionId: 'ctx', message: '记快递：顺丰，取件码 A-102，北区快递柜，证件照' });
    const res = await agent.chat({ sessionId: 'ctx', message: '已经取了' });
    assert.equal(res.actions[0].tool, 'mark_picked');
    assert.equal(res.actions[0].args.id, 1);
    assert.equal(res.parcels[0].status, 'picked');
    assert.equal(res.stats.pending, 0);
  } finally { await agent.close(); store.close(); }
});

test('删除快递与错误分支：不存在编号返回可读错误', async () => {
  const { store, agent } = await fresh();
  try {
    await agent.chat({ sessionId: 's1', message: '记快递：中通，取件码 3-2-1104，东区菜鸟驿站，耳机' });
    const removed = await agent.chat({ sessionId: 's1', message: '删除快递 #1' });
    assert.match(removed.reply, /已删除快递 #1/);
    assert.equal(removed.parcels.length, 0);
    const again = await agent.chat({ sessionId: 's1', message: '删除快递 #1' });
    assert.match(again.reply, /没删除成功/);
    assert.equal(again.actions[0].ok, false);
    assert.equal(again.parcels.length, 0);
  } finally { await agent.close(); store.close(); }
});

test('问候、帮助和无关问题不会调用工具', async () => {
  const { store, agent } = await fresh();
  try {
    for (const text of ['你好', '帮我分析一下黑洞', '   ']) {
      const res = await agent.chat({ sessionId: 's1', message: text });
      assert.equal(res.actions.length, 0);
      assert.ok(res.reply.length > 0);
    }
    const help = await agent.chat({ sessionId: 's1', message: '怎么用' });
    assert.match(help.reply, /记快递：中通/);
  } finally { await agent.close(); store.close(); }
});

test('参数校验：缺取件码时只追问、不写入；工具拒绝空取件码', async () => {
  const { store, agent } = await fresh();
  try {
    const res = await agent.chat({ sessionId: 's1', message: '帮我记快递：中通，东区菜鸟驿站，耳机' });
    assert.match(res.reply, /请把取件码也告诉我/);
    assert.equal(res.actions.length, 0);
    assert.equal(res.parcels.length, 0);
    const bad = await agent.callTool('add_parcel', { courier: '中通', pickup_code: '', station: '东区菜鸟驿站' });
    assert.equal(bad.ok, false);
    assert.equal(store.listParcels({ status: 'all' }).length, 0);
  } finally { await agent.close(); store.close(); }
});

test('真实 HTTP：health 返回 4 工具，POST /api/chat 能写入并回传清单', async () => {
  const { store, agent } = await fresh();
  const server = createHttpServer({ agent });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.tools.length, 4);
    const res = await (await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'http1', message: '记快递：中通，取件码 3-2-1104，东区菜鸟驿站，耳机' }) })).json();
    assert.match(res.reply, /已记下 #1/);
    assert.equal(res.parcels.length, 1);
    const list = await (await fetch(`${base}/api/parcels?status=all`)).json();
    assert.equal(list.parcels.length, 1);
    assert.equal(list.stats.pending, 1);
    const empty = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'http1', message: '   ' }) });
    assert.equal(empty.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await agent.close(); store.close();
  }
});

test('数据落盘：关闭数据库后重新打开，快递还在', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xiaojian-test-'));
  const file = path.join(dir, 'test.db');
  try {
    let store = new ParcelStore(file);
    store.addParcel({ courier: '中通', pickup_code: '3-2-1104', station: '东区菜鸟驿站', item: '耳机' });
    store.close();
    store = new ParcelStore(file);
    assert.equal(store.listParcels({ status: 'pending' }).length, 1);
    assert.equal(store.listParcels({ status: 'pending' })[0].pickup_code, '3-2-1104');
    store.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
