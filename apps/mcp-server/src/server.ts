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
import { readOnly, unwrap, type GatewayCall, type Principal } from './adapter.ts';
import { TOOLS, visibleTools, type ToolContext } from './tools.ts';

export const PROTOCOL_VERSION = '2025-06-18';

export const SERVER_INFO = { name: 'finance-tracker', version: '1.0.0' } as const;

const cap = 25;

type ResourceDef = {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  read: (call: GatewayCall, principal: Principal) => Promise<unknown>;
};

export const RESOURCES: ResourceDef[] = [
  {
    uri: 'finance://summary',
    name: 'Finance summary',
    description: 'Balances, this month income/spending, receivables, debt and budget health. All money in integer cents.',
    mimeType: 'application/json',
    read: async (call, principal) => unwrap(await call(readOnly(principal, '/api/finance/overview'))),
  },
  {
    uri: 'finance://accounts',
    name: 'Accounts',
    description: 'Every account with its balance in integer cents. EUR and USD stay separate.',
    mimeType: 'application/json',
    read: async (call, principal) => unwrap(await call(readOnly(principal, '/api/finance/accounts'))),
  },
  {
    uri: 'finance://pending',
    name: 'Pending payments',
    description: `Open client receivables, capped at ${cap} rows, amounts in integer cents.`,
    mimeType: 'application/json',
    read: async (call, principal) => {
      const data = unwrap<{ items: Record<string, unknown>[] }>(await call(readOnly(principal, '/api/finance/pending')));
      return { items: data.items.filter((p) => p.status === 'open').slice(0, cap), capped: cap };
    },
  },
  {
    uri: 'finance://budget',
    name: 'Budget',
    description: 'Monthly category limits vs actual spend, plus the protected reserve, in integer cents.',
    mimeType: 'application/json',
    read: async (call, principal) => unwrap(await call(readOnly(principal, '/api/finance/budget'))),
  },
  {
    uri: 'finance://car-goal',
    name: 'Car goal',
    description: 'Car-fund target, current balance and minimum monthly contribution, in integer cents.',
    mimeType: 'application/json',
    read: async (call, principal) => unwrap(await call(readOnly(principal, '/api/finance/car-goal'))),
  },
  {
    uri: 'finance://schema',
    name: 'Finance schema',
    description: 'The tool surface, units and error codes. Read this before doing arithmetic with the amounts this server returns.',
    mimeType: 'application/json',
    read: async () => ({
      moneyUnit: 'integer cents',
      currencies: ['EUR', 'USD'],
      currencyRule: 'EUR and USD are never converted or merged. Every amount must be read together with its currency.',
      amountInputs: 'Write tools take positive decimal amounts plus an explicit currency; conversion to cents happens once at the boundary.',
      writeSafety: [
        'Repeating a write with the same idempotencyKey never creates a second record.',
        'Pass expectedSyncVersion to get a version_conflict error instead of overwriting a concurrent change.',
        'Transactions are voided, never deleted.',
      ],
      errorCodes: [
        'auth_required',
        'forbidden',
        'validation_failed',
        'not_found',
        'version_conflict',
        'duplicate_request',
        'sheet_mismatch',
        'sheet_unavailable',
        'config_missing',
        'upstream_timeout',
        'upload_too_large',
        'unsupported_file_type',
        'writes_disabled',
        'rate_limited',
        'internal',
      ],
      tools: TOOLS.map((tool) => ({
        name: tool.name,
        scope: tool.scope,
        readOnly: tool.readOnly,
        destructive: tool.destructive,
        description: tool.description,
        inputs: Object.keys(tool.schema),
      })),
    }),
  },
];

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
