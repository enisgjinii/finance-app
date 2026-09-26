# MCP server

A first-class [Model Context Protocol](https://modelcontextprotocol.io) server
so ChatGPT, Cursor, Claude Code, OpenCode and any other compatible client can
read and operate the finance system through tools.

## Architecture

```text
MCP client
  ├─ stdio            local: Cursor, Claude Code, OpenCode
  └─ Streamable HTTP  remote: ChatGPT, cloud hosts  →  POST /mcp
        │  Authorization: Bearer <token>
        ▼
apps/mcp-server
  • maps tool arguments onto the shared wire contracts
  • converts decimal amounts to integer cents ONCE, at the boundary
  • checks the client's scopes
  ▼
api/_lib/handler.ts            the SAME gateway the web app uses
        ▼
Code.gs / Lib.gs → Google Sheet
```

The MCP server contains **no finance logic and no second implementation**. Each
tool is a `handleGateway` request, exactly like a click in the web app.

> **Version note.** The brief asked for "the stable v2 SDK line / MCP
> 2026-07-28". The published SDK's latest line is **1.30.1** (verified against the
> npm registry), and that is what is pinned here. The protocol version
> negotiated at runtime is reported by the SDK itself; the server does not
> hardcode or fake one.

## Scopes

| Scope | Grants |
|---|---|
| `finance.read` | every read tool and every resource |
| `finance.write` | transaction, pending, debt, budget, car-goal and client mutations |
| `finance.invoices` | invoice create/update/pay/cancel/duplicate |
| `finance.admin` | settings update, workbook setup |

A client without a scope does not just fail on call — **the tool is absent from
`tools/list`**, so a model is never even offered an operation it cannot perform.

## Local (stdio)

```bash
npm install
export APPS_SCRIPT_URL='https://script.google.com/macros/s/DEPLOYMENT_ID/exec'
export APPS_SCRIPT_API_TOKEN='…'
export OWNER_EMAIL='you@gmail.com'
npm --workspace apps/mcp-server run start
```

Register it with a client:

```jsonc
// ~/.cursor/mcp.json, .claude/mcp.json, or opencode.json
{
  "mcpServers": {
    "finance": {
      "command": "node",
      "args": ["--experimental-strip-types", "/absolute/path/to/apps/mcp-server/src/stdio.ts"],
      "env": {
        "APPS_SCRIPT_URL": "https://script.google.com/macros/s/DEPLOYMENT_ID/exec",
        "APPS_SCRIPT_API_TOKEN": "…",
        "OWNER_EMAIL": "you@gmail.com"
      }
    }
  }
}
```

Local stdio is trusted by the local execution environment: the process already
holds the credentials in its own environment, so it is granted all scopes. It
grants nothing remotely.

## Remote (Streamable HTTP)

Deployed as the Vercel function `api/mcp/[...path].ts`, so the endpoint is
`POST|GET|DELETE https://<your-domain>/mcp`.

Generate a client token and its digest:

```bash
openssl rand -hex 32                      # the token you give the client
printf '%s' 'THE_TOKEN' | shasum -a 256    # the digest the gateway stores
```

Set in Vercel:

```ini
MCP_CLIENTS=chatgpt:<sha256hex>:finance.read,finance.write,finance.invoices
FINANCE_WRITES_ENABLED=true
```

Redeploy. The endpoint now requires `Authorization: Bearer <THE_TOKEN>` and
answers `401` with an RFC 6750 `WWW-Authenticate` challenge otherwise. No
session cookie is involved and no OAuth flow is needed for a single-owner
deployment; the bearer token *is* the authorization.

### Connect ChatGPT

1. Deploy the endpoint and confirm it is reachable.
2. In ChatGPT, add the MCP server with the URL `https://<your-domain>/mcp` and
   the bearer token.
3. Ask it something: *"What is my current balance and what is pending?"*

### Test with MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

Point it at `https://<your-domain>/mcp` with the bearer token, or run it against
the local stdio command. You should see 20+ tools and 6 resources.

## Read tools

| Tool | What it returns |
|---|---|
| `finance_get_overview` | balances, available money, month income/spending, receivables, debt, car goal, budget health, write capability |
| `finance_list_transactions` | filtered, paginated, deterministic; month/date range/account/category/type/scope/search |
| `finance_get_transaction` | one transaction with version, status and receipt metadata |
| `finance_get_accounts` | every account, EUR and USD kept separate |
| `finance_get_pending_payments` | receivables with due dates |
| `finance_get_debts` | outstanding debts with payment history |
| `finance_get_budget` | limits vs actual spend |
| `finance_get_car_goal` | car-fund progress |
| `finance_get_analytics` | YTD, savings rate, rolling 30/90/180, receivables aging, runway, projected end-of-month, breakdowns |
| `finance_get_cashflow_forecast` | 7/30/90-day projection, every line `known` or `estimated`, with confidence |
| `finance_search` | bounded, grouped search across six entity kinds |
| `finance_list_clients` / `finance_get_client` | clients with billed/paid/outstanding |
| `invoice_list` / `invoice_get` | invoices with line items and totals |
| `finance_get_audit_log` | recent write operations |
| `finance_get_settings` | business identity and invoice numbering (never secrets) |
| `finance_get_service_health` | whether writes are enabled, and why not |

## Write tools

| Tool | Scope | Notes |
|---|---|---|
| `finance_add_transaction` | `finance.write` | income/expense/transfer/refund/currencyExchange. The exchange rate is always user-supplied — never fetched. |
| `finance_update_transaction` | `finance.write` | takes `expectedSyncVersion` |
| `finance_void_transaction` | `finance.write` | **destructive**; the row is retained, never deleted |
| `finance_create_pending_payment` | `finance.write` | |
| `finance_update_pending_payment` | `finance.write` | |
| `finance_mark_pending_paid` | `finance.write` | creates exactly one linked income transaction; a repeat is a no-op |
| `finance_create_debt` | `finance.write` | |
| `finance_record_debt_payment` | `finance.write` | reduces the balance, appends to the history |
| `finance_update_budget` | `finance.write` | existing category names only |
| `finance_update_car_goal` | `finance.write` | |
| `finance_create_client` | `finance.write` | |
| `invoice_create` | `finance.invoices` | integer-cent totals |
| `invoice_update` | `finance.invoices` | draft/sent only |
| `invoice_mark_paid` | `finance.invoices` | one linked income transaction on settlement |
| `invoice_record_partial_payment` | `finance.invoices` | no income transaction until settled |
| `invoice_cancel` | `finance.invoices` | **destructive**; refused if payments exist |
| `invoice_duplicate` | `finance.invoices` | |

There is deliberately **no delete tool**. Corrections use void/cancel, which
preserve history and stay auditable.

## Resources

| URI | Contents |
|---|---|
| `finance://summary` | balances, month flow, receivables, debt, budget health |
| `finance://accounts` | every account balance |
| `finance://pending` | open receivables, capped at 25 rows |
| `finance://budget` | limits vs spend |
| `finance://car-goal` | car-fund progress |
| `finance://schema` | money unit, currency rule, write-safety rules, error codes, tool index |

Resources are bounded — a resource never returns an unbounded transaction
history — and every one goes through the same gateway call as the tools, so a
resource cannot bypass authorization.

## Tool design

Descriptions are written for a model, not only for a human. Every money-taking
schema states the unit and the currency:

- `amount: number` → *"Monetary amount as a positive decimal, in the stated
  currency"*
- `currency: EUR | USD`
- EUR-only tools (debts, budget, car goal) say `EUR` in the description rather
  than offering a currency choice the system cannot honour.

Every write accepts an `idempotencyKey`. Tools that include one in their
generated key are annotated `idempotentHint: true`; reads are annotated
`readOnlyHint: true`; void/cancel are annotated `destructiveHint: true`.

Results return **both** structured JSON and a one-line summary, e.g.
`Recorded €35.00 expense for Dinner from Cash (id tx_…).`

## Errors

A tool error is returned as an MCP error result carrying the stable code —
never a stack trace, never an upstream message:

```
validation_failed: A transfer needs a destination account.
version_conflict: This record has changed since it was loaded.
writes_disabled: FINANCE_WRITES_ENABLED is false on this deployment.
```

A schema violation is caught by the protocol layer before the gateway is even
reached, and names the offending field.

## Never exposed

The MCP surface cannot return the Apps Script URL, `APPS_SCRIPT_API_TOKEN`,
`SESSION_SECRET`, Google OAuth secrets, Drive credentials, IBAN/SWIFT, or the
bearer token itself. A test asserts that no tool description leaks a credential
and that an `initialize` response echoes neither the bearer token nor the Apps
Script token.

## Tests

```bash
npm run test:mcp
```

47 tests drive the **official SDK client** over an in-memory transport:
initialization, `tools/list`, resource listing and reads, every read tool, write
tools, idempotent replay, scope filtering, a scope-less client, nonexistent
entities, error serialization, oversized bodies, and secret non-leakage.
