/**
 * MCP resource registry.
 *
 * Kept in its own module, free of the `@modelcontextprotocol/sdk`, so the
 * gateway's owner-safe diagnostics route can enumerate the resources (count and
 * metadata) without initializing the MCP SDK on a normal `/api/finance` request.
 * `server.ts` registers these onto the live MCP server.
 *
 * Resources are the read-only mirror of the tools. Every one is bounded, and
 * every one goes through the gateway, so resources cannot bypass authorization.
 */
import { readOnly, unwrap, type GatewayCall, type Principal } from './adapter.ts';
import { TOOLS } from './tools.ts';

const cap = 25;

export type ResourceDef = {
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
