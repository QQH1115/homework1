import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

function ok(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

function fail(error) {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: error.message || String(error) }) }] };
}

/** 注册 4 个快递工具。所有工具都只操作本地 SQLite，不访问网络或文件系统。 */
export function createParcelMcpServer({ store }) {
  const server = new McpServer({ name: 'xiaojian-parcel-mcp', version: '1.0.0' });

  server.registerTool('add_parcel', {
    title: '记一件快递',
    description: '把一件快递记入待取清单：快递公司、取件码、取件地点、物品备注（可选）。',
    inputSchema: z.object({
      courier: z.string().min(1).max(20).describe('快递公司，例如中通'),
      pickup_code: z.string().min(1).max(30).describe('取件码，例如 3-2-1104'),
      station: z.string().min(1).max(40).describe('驿站或快递柜，例如东区菜鸟驿站'),
      item: z.string().max(60).optional().describe('是什么东西，例如耳机'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (args) => {
    try { return ok({ parcel: store.addParcel(args) }); } catch (error) { return fail(error); }
  });

  server.registerTool('list_parcels', {
    title: '查看快递',
    description: '按状态查看快递：pending=待取，picked=已取，all=全部。',
    inputSchema: z.object({
      status: z.enum(['pending', 'picked', 'all']).optional().describe('默认 pending'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (args) => {
    try {
      const parcels = store.listParcels({ status: args.status ?? 'pending' });
      return ok({ parcels, count: parcels.length });
    } catch (error) { return fail(error); }
  });

  server.registerTool('mark_picked', {
    title: '标记已取',
    description: '把某一件快递标记为已取走。',
    inputSchema: z.object({ id: z.number().int().positive().describe('快递编号') }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (args) => {
    try { return ok({ parcel: store.markPicked(args.id) }); } catch (error) { return fail(error); }
  });

  server.registerTool('delete_parcel', {
    title: '删除快递',
    description: '删除一条记录错误的快递；只在用户明确要求时调用。',
    inputSchema: z.object({ id: z.number().int().positive().describe('快递编号') }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async (args) => {
    try { return ok({ deleted: true, parcel: store.deleteParcel(args.id) }); } catch (error) { return fail(error); }
  });

  return server;
}
