import { useState } from 'react';
import { Bot, Check, Copy, KeyRound, Link2, Server, ShieldCheck, Wrench } from 'lucide-react';
import type { McpStatusWire } from '@finance/validation';
import type { MessageKey } from '../i18n/en';
import { useMcpStatus } from '../hooks/queries';
import { useI18n } from '../i18n';
import { QueryError } from '../components/common/QueryState';

/**
 * Owner-facing "AI & MCP" dashboard.
 *
 * Read-only by design: it surfaces the MCP server status, the tool/resource
 * registry (derived from the real server, never a hand-copied list), the scope
 * model and connection instructions. It never receives a bearer token, a secret
 * hash or the raw `MCP_CLIENTS` string, and it cannot execute finance tools —
 * scope configuration stays server-side, so the browser cannot self-escalate.
 */

const SCOPE_LABEL: Record<string, MessageKey> = {
  'finance.read': 'mcp.scopeLabel.read',
  'finance.write': 'mcp.scopeLabel.write',
  'finance.invoices': 'mcp.scopeLabel.invoices',
  'finance.admin': 'mcp.scopeLabel.admin',
};

const SCOPE_DESC: Record<string, MessageKey> = {
  'finance.read': 'mcp.scopeDesc.read',
  'finance.write': 'mcp.scopeDesc.write',
  'finance.invoices': 'mcp.scopeDesc.invoices',
  'finance.admin': 'mcp.scopeDesc.admin',
};

const ENV_LABEL: Record<McpStatusWire['environment'], MessageKey> = {
  production: 'mcp.environment.production',
  development: 'mcp.environment.development',
};

const scopeLabel = (scope: string): MessageKey | undefined => SCOPE_LABEL[scope];

export function IntegrationsPage({ notify }: { notify: (message: string) => void }) {
  const { t } = useI18n();
  const status = useMcpStatus();
  const [copied, setCopied] = useState<string | null>(null);

  const copy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      notify(t('mcp.copied'));
      window.setTimeout(() => setCopied((current) => (current === label ? null : current)), 1600);
    } catch {
      notify(t('mcp.copyFailed'));
    }
  };

  const header = (
    <div className="page-title">
      <div>
        <span className="label">{t('mcp.eyebrow')}</span>
        <h2>{t('mcp.title')}</h2>
        {!status.isPending && !status.isError && <p className="muted">{t('mcp.subtitle')}</p>}
      </div>
    </div>
  );

  if (status.isPending) {
    return (
      <section className="page">
        {header}
        <p className="muted">{t('common.loading')}</p>
      </section>
    );
  }

  if (status.isError || !status.data) {
    return (
      <section className="page">
        {header}
        <QueryError error={status.error ?? new Error(t('mcp.unavailable'))} />
      </section>
    );
  }

  const data = status.data;
  return (
    <section className="page">
      {header}
      <StatusCards data={data} />
      <SetupSection data={data} copied={copied} onCopy={copy} />
      <ClientsSection data={data} />
      <ScopesSection data={data} />
      <ToolsSection data={data} />
      <ResourcesSection data={data} />
    </section>
  );
}

function StatusCards({ data }: { data: McpStatusWire }) {
  const { t } = useI18n();
  return (
    <div className="metric-grid" style={{ marginBottom: 16 }}>
      <div className="metric">
        <span className="label">{t('mcp.serverStatus')}</span>
        <strong style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 18 }}>
          <Server size={18} />
          {data.configured ? t('mcp.online') : t('mcp.notConfigured')}
        </strong>
        <small>{data.configured ? t('mcp.transportStreamable') : t('mcp.notConfiguredHint')}</small>
      </div>
      <div className="metric">
        <span className="label">{t('mcp.endpointCard')}</span>
        <strong style={{ fontSize: 18 }}>{data.endpoint}</strong>
        <small>{t('mcp.endpointHint')}</small>
      </div>
      <div className="metric">
        <span className="label">{t('mcp.toolsCard')}</span>
        <strong>{data.toolCount}</strong>
        <small>{t('mcp.toolsAvailable')}</small>
      </div>
      <div className="metric">
        <span className="label">{t('mcp.resourcesCard')}</span>
        <strong>{data.resourceCount}</strong>
        <small>{t('mcp.resourcesAvailable')}</small>
      </div>
      <div className="metric">
        <span className="label">{t('mcp.clientsCard')}</span>
        <strong>{data.registeredClientCount}</strong>
        <small>{t('mcp.clientsRegistered')}</small>
      </div>
      <div className="metric">
        <span className="label">{t('mcp.diagnostics')}</span>
        <strong style={{ fontSize: 15 }}>{t(ENV_LABEL[data.environment])}</strong>
        <small>
          {t('mcp.protocol')}: {data.protocolVersion}
        </small>
        <small>
          {t('mcp.transports')}: {data.transports.join(', ')}
        </small>
      </div>
    </div>
  );
}

function SetupSection({
  data,
  copied,
  onCopy,
}: {
  data: McpStatusWire;
  copied: string | null;
  onCopy: (label: string, text: string) => void;
}) {
  const { t } = useI18n();
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const url = `${origin}${data.endpoint}`;
  const tokenPlaceholder = 'Bearer <YOUR_MCP_TOKEN>';

  const serverJson = (extra: Record<string, unknown>) =>
    JSON.stringify({ mcpServers: { 'finance-tracker': { url, headers: { Authorization: tokenPlaceholder }, ...extra } } }, null, 2);

  const snippets: { id: string; label: string; body: string }[] = [
    {
      id: 'chatgpt',
      label: t('mcp.clientChatGPT'),
      body: [`ChatGPT › Settings › Connectors › Add`, `URL: ${url}`, 'Authentication: Bearer token', 'Paste your MCP bearer token (configured server-side, never shown here).'].join('\n'),
    },
    { id: 'cursor', label: t('mcp.clientCursor'), body: serverJson({}) },
    { id: 'claude', label: t('mcp.clientClaude'), body: serverJson({}) },
    {
      id: 'opencode',
      label: t('mcp.clientOpenCode'),
      body: JSON.stringify({ $schema: 'https://opencode.ai/config.json', mcp: { 'finance-tracker': { type: 'remote', url, headers: { Authorization: tokenPlaceholder } } } }, null, 2),
    },
    { id: 'inspector', label: t('mcp.clientInspector'), body: `npx @modelcontextprotocol/inspector --transport http --url ${url}` },
  ];

  return (
    <div className="panel setting" style={{ marginBottom: 16, gridColumn: '1 / -1' }}>
      <span className="label">
        <Link2 size={15} /> {t('mcp.setupSection')}
      </span>
      <p className="muted">{t('mcp.setupIntro')}</p>
      <p className="notice" style={{ margin: '10px 0' }}>
        <KeyRound size={13} /> {t('mcp.tokenNotice')}
      </p>
      <div className="mcp-snippets">
        {snippets.map((snippet) => (
          <div className="mcp-snippet" key={snippet.id}>
            <div className="mcp-snippet-head">
              <span className="muted">
                <Bot size={13} /> {snippet.label}
              </span>
              <button type="button" className="outline" onClick={() => onCopy(snippet.id, snippet.body)}>
                {copied === snippet.id ? <Check size={13} /> : <Copy size={13} />}
                {copied === snippet.id ? t('mcp.copied') : t('mcp.copy')}
              </button>
            </div>
            <pre className="code-block">{snippet.body}</pre>
          </div>
        ))}
      </div>
    </div>
  );
}

function ClientsSection({ data }: { data: McpStatusWire }) {
  const { t } = useI18n();
  return (
    <div className="panel setting" style={{ marginBottom: 16, gridColumn: '1 / -1' }}>
      <span className="label">{t('mcp.clientsSection')}</span>
      {data.clients.length === 0 ? (
        <p className="muted">{t('mcp.noClients')}</p>
      ) : (
        <ul className="sheet-list">
          {data.clients.map((client) => (
            <li key={client.id}>
              <strong>{client.id}</strong>{' '}
              <span className="muted">{client.scopes.map((scope) => (scopeLabel(scope) ? t(scopeLabel(scope)!) : scope)).join(' · ')}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="muted">{t('mcp.clientsHint')}</p>
    </div>
  );
}

function ScopesSection({ data }: { data: McpStatusWire }) {
  const { t } = useI18n();
  return (
    <div className="panel setting" style={{ marginBottom: 16, gridColumn: '1 / -1' }}>
      <span className="label">
        <ShieldCheck size={15} /> {t('mcp.scopesSection')}
      </span>
      <div className="metric-grid">
        {data.scopes.map((scope) => (
          <div className="metric" key={scope.id}>
            <strong style={{ fontSize: 15 }}>{scopeLabel(scope.id) ? t(scopeLabel(scope.id)!) : scope.id}</strong>
            <small>{SCOPE_DESC[scope.id] ? t(SCOPE_DESC[scope.id]) : ''}</small>
            <small>{t('mcp.scopeSummary', { read: scope.readOnlyTools, write: scope.writeTools, destructive: scope.destructiveTools })}</small>
          </div>
        ))}
      </div>
      <p className="muted">{t('mcp.scopesHint')}</p>
    </div>
  );
}

function ToolsSection({ data }: { data: McpStatusWire }) {
  const { t } = useI18n();
  const readOnlyTools = data.tools.filter((tool) => tool.readOnly);
  const writeTools = data.tools.filter((tool) => !tool.readOnly);
  return (
    <div className="panel setting" style={{ marginBottom: 16, gridColumn: '1 / -1' }}>
      <span className="label">
        <Wrench size={15} /> {t('mcp.toolsSection')}
      </span>
      <p className="muted">{t('mcp.toolsHint')}</p>
      <ToolGroup title={t('mcp.readTools')} tools={readOnlyTools} />
      <ToolGroup title={t('mcp.writeTools')} tools={writeTools} />
    </div>
  );
}

function ToolGroup({ title, tools }: { title: string; tools: McpStatusWire['tools'] }) {
  const { t } = useI18n();
  if (tools.length === 0) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <span className="label">{title}</span>
      <ul className="mcp-tools">
        {tools.map((tool) => {
          const label = scopeLabel(tool.scope);
          return (
            <li key={tool.name}>
              <div className="mcp-tool-head">
                <code>{tool.name}</code>
                <span className="status">{tool.readOnly ? t('mcp.readBadge') : t('mcp.writeBadge')}</span>
                {tool.destructive && <span className="status live">{t('mcp.destructiveBadge')}</span>}
              </div>
              <p className="muted">{tool.description}</p>
              <small>{label ? t(label) : tool.scope}</small>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ResourcesSection({ data }: { data: McpStatusWire }) {
  const { t } = useI18n();
  return (
    <div className="panel setting" style={{ marginBottom: 16, gridColumn: '1 / -1' }}>
      <span className="label">{t('mcp.resourcesSection')}</span>
      <ul className="sheet-list">
        {data.resources.map((resource) => (
          <li key={resource.uri}>
            <code>{resource.uri}</code> — <span className="muted">{resource.description}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
