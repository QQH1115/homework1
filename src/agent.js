import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createParcelMcpServer } from './mcp-server.js';

const COURIERS = ['顺丰', '中通', '圆通', '申通', '韵达', '极兔', '京东', '中国邮政', '邮政'];
const HELP = [
  '我是「小件」——只管校园快递的笨笨小助手。你可以这样说：',
  '· 记快递：中通，取件码 3-2-1104，东区菜鸟驿站，耳机',
  '· 查看我的快递',
  '· 把取件码 3-2-1104 标记为已取',
  '· 删除快递 #1',
  '· 查看已取快递 / 查看全部快递',
].join('\n');

function nowTime() {
  return new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

function oneLine(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function parcelLine(p) {
  return `#${p.id} ${p.courier} · 取件码 ${p.pickup_code} · ${p.station}${p.item ? ` · ${p.item}` : ''}`;
}

function extractId(text) {
  const match = /#\s*(\d+)|(?:快递|编号|第)\s*(?:编号\s*)?#?\s*(\d+)/u.exec(text);
  if (!match) return null;
  return Number(match[1] || match[2]);
}

function extractCode(text) {
  const match = /取件码\s*(?:是|为|[:：])?\s*([A-Za-z0-9]+(?:[-][A-Za-z0-9]+)*)/u.exec(text);
  return match ? match[1] : null;
}

function extractCourier(text) {
  return COURIERS.find((name) => text.includes(name)) || '快递';
}

function extractStation(text) {
  const byKeyword = /((?:东区|西区|南区|北区|东苑|西苑|南苑|北苑)?(?:菜鸟驿站|校园驿站|快递驿站|快递柜|丰巢|驿站))/u.exec(text);
  if (byKeyword) return byKeyword[1];
  const byPlace = /(?:在|放到|放在|位置\s*[:：]?)\s*([^，,。；;：:\s]{2,20})/u.exec(text);
  return byPlace ? byPlace[1] : '校内驿站';
}

function extractItem(text) {
  let rest = text.replace(/^.*?(?:记|添加|新增|录入|存)(?:一个|个|一条|下)?\s*(?:快递|包裹)?\s*[:：，,\s]*/u, '');
  rest = rest.replace(/取件码\s*(?:是|为|[:：])?\s*[A-Za-z0-9]+(?:[-][A-Za-z0-9]+)*/u, ' ');
  for (const name of COURIERS) rest = rest.replaceAll(name, ' ');
  rest = rest.replace(/((?:东区|西区|南区|北区|东苑|西苑|南苑|北苑)?(?:菜鸟驿站|校园驿站|快递驿站|快递柜|丰巢|驿站))/u, ' ');
  rest = rest.replace(/(?:我的|帮我|帮忙|请|麻烦|记住|放在|放到|在|位置|取件码|快递|包裹|一个|一件|是|的|和|以及|[，。,.；;：:\s])/gu, ' ');
  return oneLine(rest).slice(0, 60);
}

/** 仅用中文关键词 + 正则的轻量意图路由：无大模型、无 API Key。 */
function route(text) {
  const s = oneLine(text);
  if (!s) return { type: 'empty' };
  if (/^(你好|您好|嗨|hi|hello|在吗|早上好|下午好|晚上好)[!！。.\s]*$/iu.test(s) || /帮助|怎么用|能做什么|功能介绍/u.test(s)) return { type: 'help' };
  if (/^(?:删除|删掉|移除|不要了)|把.*(?:删除|删掉|移除)/u.test(s)) return { type: 'delete', id: extractId(s) };
  const listCue = /查看|看看|列出|显示|有哪些|有什么|多少|几个|全部|所有|列表|还剩|待取|未取/u.test(s);
  const barePastList = /^(?:已取|取过|已领).*(?:快递|包裹)|^我.*(?:已取|取过|已领).*(?:快递|记录)/u.test(s);
  const pickedCue = /已取|取走|取了|领了|拿走|取件完成|标记/u.test(s);
  const add = /(?:记|添加|新增|录入|存)[^。！？]{0,12}(?:快递|包裹|取件码|驿站|快递柜)/u.test(s)
    || (/取件码/u.test(s) && !/标记|已取|取了|取走|领了|拿走/u.test(s));
  if (add && !listCue) return { type: 'add' };
  if (listCue || barePastList) {
    const status = /已取|取过|已领/u.test(s) ? 'picked' : /全部|所有/u.test(s) ? 'all' : 'pending';
    return { type: 'list', status };
  }
  if (pickedCue) return { type: 'picked', id: extractId(s), code: extractCode(s) };
  if (/快递|包裹|取件/u.test(s)) return { type: 'list', status: 'pending' };
  return { type: 'unknown' };
}

const ACTION_NAMES = { add_parcel: '记快递', list_parcels: '查看快递', mark_picked: '标记已取', delete_parcel: '删除快递' };
function summaryOf(tool, args, result) {
  if (!result.ok) return result.error || '工具执行失败';
  const d = result.data || {};
  if (tool === 'add_parcel') return `已记下 #${d.parcel.id} ${d.parcel.courier} ${d.parcel.pickup_code}`;
  if (tool === 'list_parcels') return `共 ${d.count} 件`;
  if (tool === 'mark_picked') return `已标记 #${d.parcel.id} 为已取`;
  if (tool === 'delete_parcel') return `已删除 #${d.parcel.id}`;
  return '';
}

export class ParcelAgent {
  static async create(store) {
    const server = createParcelMcpServer({ store });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'xiaojian-web', version: '1.0.0' });
    await client.connect(clientSide);
    const listed = await client.listTools();
    return new ParcelAgent({ store, server, client, tools: listed.tools || [] });
  }

  constructor({ store, server, client, tools }) {
    this.store = store;
    this.server = server;
    this.client = client;
    this.tools = tools;
  }

  async callTool(name, args = {}, trace = null) {
    let raw;
    try {
      raw = await this.client.callTool({ name, arguments: args });
    } catch (error) {
      const result = { ok: false, data: null, error: error.message || String(error) };
      if (trace) trace.push({ tool: name, label: ACTION_NAMES[name] || name, ok: false, summary: result.error, args });
      return result;
    }
    const text = (raw.content || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n');
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
    const result = raw.isError
      ? { ok: false, data: null, error: data.error || text || '工具执行失败' }
      : { ok: true, data, error: null };
    if (trace) trace.push({ tool: name, label: ACTION_NAMES[name] || name, ok: result.ok, summary: summaryOf(name, args, result), args });
    return result;
  }

  async snapshot() {
    const result = await this.callTool('list_parcels', { status: 'all' });
    const parcels = result.ok ? result.data.parcels : [];
    return {
      parcels,
      stats: {
        total: parcels.length,
        pending: parcels.filter((p) => p.status === 'pending').length,
        picked: parcels.filter((p) => p.status === 'picked').length,
      },
    };
  }

  async chat({ sessionId = 'default', message = '' } = {}) {
    const sid = String(sessionId || 'default').slice(0, 80);
    const text = oneLine(message).slice(0, 500);
    const traced = [];
    const finish = async (reply) => ({ sessionId: sid, reply, actions: traced, ...(await this.snapshot()) });
    const intent = route(text);
    if (intent.type === 'empty') return finish('想记快递、查快递，还是把快递标记为已取？可以直接说：记快递：中通，取件码 3-2-1104，东区菜鸟驿站，耳机。');
    if (intent.type === 'help') return finish(HELP);
    if (intent.type === 'unknown') return finish('我只懂校园快递这一件小事。试试“记快递：中通，取件码 3-2-1104，东区菜鸟驿站，耳机”或“查看我的快递”。');

    if (intent.type === 'add') {
      if (!/取件码/u.test(text)) return finish('请把取件码也告诉我。例如：记快递：中通，取件码 3-2-1104，东区菜鸟驿站，耳机。');
      const code = extractCode(text);
      if (!code) return finish('取件码看起来不完整，可以再说一次吗？例如：取件码 3-2-1104。');
      const parcel = {
        courier: extractCourier(text),
        pickup_code: code,
        station: extractStation(text),
        item: extractItem(text),
      };
      const result = await this.callTool('add_parcel', parcel, traced);
      if (!result.ok) return finish(`没有记下来：${result.error}`);
      this.store.setLastParcel(sid, result.data.parcel.id);
      return finish(`已记下 #${result.data.parcel.id}：${parcel.courier}，取件码 ${parcel.pickup_code}，${parcel.station}${parcel.item ? `，${parcel.item}` : ''}。记得早点去取。`);
    }

    if (intent.type === 'list') {
      const result = await this.callTool('list_parcels', { status: intent.status }, traced);
      if (!result.ok) return finish(`查找快递时出错了：${result.error}`);
      const { parcels, count } = result.data;
      if (!parcels.length) {
        const empty = intent.status === 'picked' ? '还没有已取记录。' : intent.status === 'all' ? '快递清单还是空的。' : '目前没有待取快递，真省心。';
        return finish(`${empty}\n记一件快递可以说：记快递：中通，取件码 3-2-1104，东区菜鸟驿站，耳机。`);
      }
      const heading = intent.status === 'picked' ? `已取快递 ${count} 件：` : intent.status === 'all' ? `全部快递 ${count} 件：` : `还有 ${count} 件快递没取：`;
      return finish(`${heading}\n${parcels.map((p) => `${p.status === 'picked' ? '✓' : '●'} ${parcelLine(p)}`).join('\n')}`);
    }

    if (intent.type === 'picked') {
      let id = intent.id;
      if (!id && intent.code) {
        const listed = await this.callTool('list_parcels', { status: 'pending' });
        const matches = listed.ok ? listed.data.parcels.filter((p) => p.pickup_code.toLowerCase() === intent.code.toLowerCase()) : [];
        if (!matches.length) return finish(`没有找到待取的取件码 ${intent.code}。可以查看“全部快递”确认一下。`);
        id = matches[0].id;
      }
      if (!id) id = this.store.getLastParcelId(sid);
      if (!id) return finish('要标记哪一件？请告诉我取件码或快递编号，例如“把取件码 3-2-1104 标记为已取”或“把快递 #1 标记为已取”。');
      const result = await this.callTool('mark_picked', { id }, traced);
      if (!result.ok) return finish(`没标记成功：${result.error}`);
      this.store.setLastParcel(sid, result.data.parcel.id);
      return finish(`已把 #${result.data.parcel.id} 标记为已取：${parcelLine(result.data.parcel)}。`);
    }

    if (intent.type === 'delete') {
      if (!intent.id) return finish('要删除哪一件？请用编号告诉我，例如“删除快递 #2”。');
      const result = await this.callTool('delete_parcel', { id: intent.id }, traced);
      if (!result.ok) return finish(`没删除成功：${result.error}`);
      return finish(`已删除快递 #${result.data.parcel.id}：${parcelLine(result.data.parcel)}。`);
    }
    return finish('这句我还没学会，试试点下面的示例。');
  }

  async close() {
    try { await this.client.close(); } catch { /* ignore */ }
    try { await this.server.close(); } catch { /* ignore */ }
  }
}
