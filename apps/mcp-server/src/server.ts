/**
 * Resources and the MCP server factory.
 *
 * Resources are the read-only mirror of the tools: `finance://summary`,
 * `finance://accounts`, `finance://pending`, `finance://budget`,
 * `finance://car-goal` and `finance://schema`. Every one is bounded — a
 * resource never returns an unbounded transaction history — and every one
 * goes through the same gateway, so resources cannot bypass authorization.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PROTOCOL_VERSION, type GatewayCall, type Principal } from './adapter.ts';
import { RESOURCES } from './resources.ts';
import { visibleTools, type ToolContext } from './tools.ts';

// Re-exported for consumers (and tests) that import the registry from here.
export { RESOURCES } from './resources.ts';
export { PROTOCOL_VERSION };

export const SERVER_INFO = { name: 'finance-tracker', version: '1.0.0' } as const;

export type ServerOptions = {
  call: GatewayCall;
  principal: Principal;
  /** Emit protocol logs to stderr instead of stdout (stdio transport). */
  debug?: boolean;
};

export function createFinanceMcpServer(options: ServerOptions): McpServer {
  const { call, principal } = options;
  const server = new McpServer(SERVER_INFO, {
    capabilities: { tools: {}, resources: {} },
    instructions:
      'Personal finance system backed by a Google Sheet. All money is in integer cents (1 EUR = 100) and EUR and USD are never converted. ' +
      'Start with finance_get_overview, then finance_get_analytics or finance_get_cashflow_forecast. ' +
      'For write tools always pass an idempotencyKey so a retry cannot duplicate a record, and pass expectedSyncVersion when you have read the record first.',
  });

  for (const tool of visibleTools(principal)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.schema,
        annotations: {
          readOnlyHint: tool.readOnly,
          destructiveHint: tool.destructive,
          // Every write accepts an idempotency key, so a retry is safe.
          idempotentHint: tool.readOnly || tool.name.includes('mark_paid') || tool.name.includes('cancel') || tool.name.includes('void') || tool.name.includes('record_partial') || tool.name === 'invoice_mark_paid',
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>) => {
        const ctx: ToolContext = { call, principal };
        try {
          return await tool.run(ctx, args ?? {});
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unexpected error.';
          const code = (error as { code?: string }).code ?? 'internal';
          // A tool error, not a protocol crash: the model must see the code.
          return {
            isError: true,
            content: [{ type: 'text' as const, text: `${code}: ${message}` }],
          } as unknown as { content: { type: 'text'; text: string }[] };
        }
      },
    );
  }

  for (const resource of RESOURCES) {
    server.registerResource(
      resource.name,
      resource.uri,
      { description: resource.description, mimeType: resource.mimeType },
      async (uri: URL) => ({
        contents: [{ uri: uri.href, mimeType: resource.mimeType, text: JSON.stringify(await resource.read(call, principal), null, 2) }],
      }),
    );
  }

  return server;
}
