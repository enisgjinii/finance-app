/**
 * Gateway configuration. All values are SERVER-ONLY: nothing here is ever
 * prefixed with VITE_ or serialized into a browser bundle.
 */
export type GatewayConfig = {
  appsScriptUrl: string;
  appsScriptToken: string;
  /** Primary persistence backend. Apps Script remains available for migration and Drive metadata. */
  dataBackend: 'apps-script' | 'supabase';
  /** Server-only Supabase project URL and service-role key. */
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  ownerEmail: string;
  googleClientId: string;
  sessionSecret: string;
  isProduction: boolean;
  /** Only ever true outside production AND with the explicit env flag. */
  allowDevBypass: boolean;
  /**
   * Financial emergency kill-switch. When false, reads keep working and every
   * mutation returns a controlled `writes_disabled`. Defaults to FALSE so an
   * unset variable can never accidentally enable production writes.
   */
  writesEnabled: boolean;
  /** Requests per window, per identity, for the whole gateway. */
  rateLimitMax: number;
  rateLimitWindowMs: number;
  /** Hard cap on a JSON request body. */
  maxBodyBytes: number;
  /** Registered remote MCP clients: clientId -> { secretSha256, scopes }. */
  mcpClients: Record<string, { secretSha256: string; scopes: string[] }>;
  /** When set, the gateway also accepts a bearer token issued by the MCP server. */
  mcpSharedSecret: string;
};

/** Auth requires all three; finance accepts either configured storage backend. */
export const authConfigured = (config: GatewayConfig): boolean =>
  Boolean(config.googleClientId && config.sessionSecret && config.ownerEmail);

export const financeConfigured = (config: GatewayConfig): boolean =>
  config.dataBackend === 'supabase'
    ? Boolean(config.supabaseUrl && config.supabaseServiceRoleKey)
    : Boolean(config.appsScriptUrl && config.appsScriptToken);

export const writeBlockReason = (config: GatewayConfig): string | undefined => {
  if (config.writesEnabled) return undefined;
  if (config.isProduction) {
    return 'FINANCE_WRITES_ENABLED is false on this deployment. Set it to true in Vercel to re-enable writes.';
  }
  return 'Writes are disabled. Set FINANCE_WRITES_ENABLED=true to enable them.';
};

export const num = (value: string | undefined, fallback: number): number => {
  const parsed = Number(String(value ?? '').trim());
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
};

/** Parse the MCP client registry: `clientId:sha256hex:scope,scope;…` */
export function parseMcpClients(raw: string | undefined): GatewayConfig['mcpClients'] {
  const out: GatewayConfig['mcpClients'] = {};
  for (const entry of String(raw ?? '').split(';')) {
    const line = entry.trim();
    if (!line) continue;
    const [id, secret, scopes] = line.split(':');
    if (!id || !secret || !/^[a-f0-9]{64}$/i.test(secret)) continue;
    out[id.trim()] = {
      secretSha256: secret.trim().toLowerCase(),
      scopes: String(scopes ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    };
  }
  return out;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): GatewayConfig {
  const isProduction =
    (env.VERCEL_ENV && env.VERCEL_ENV !== 'development' ? true : false) || env.NODE_ENV === 'production';
  // Fail-safe: writes stay OFF unless the variable is explicitly "true".
  const writesFlag = (env.FINANCE_WRITES_ENABLED ?? '').trim().toLowerCase();
  const backend = (env.FINANCE_DATA_BACKEND ?? 'apps-script').trim().toLowerCase() === 'supabase' ? 'supabase' : 'apps-script';
  return {
    appsScriptUrl: (env.APPS_SCRIPT_URL ?? '').trim(),
    appsScriptToken: (env.APPS_SCRIPT_API_TOKEN ?? '').trim(),
    dataBackend: backend,
    supabaseUrl: (env.SUPABASE_URL ?? '').trim().replace(/\/$/, ''),
    supabaseServiceRoleKey: (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim(),
    ownerEmail: (env.OWNER_EMAIL ?? '').trim().toLowerCase(),
    googleClientId: (env.GOOGLE_CLIENT_ID ?? '').trim(),
    sessionSecret: (env.SESSION_SECRET ?? '').trim(),
    isProduction,
    allowDevBypass: !isProduction && (env.GATEWAY_ALLOW_UNAUTHENTICATED_DEV ?? '').trim() === 'true',
    writesEnabled: writesFlag === 'true',
    rateLimitMax: num(env.RATE_LIMIT_MAX, 120),
    rateLimitWindowMs: num(env.RATE_LIMIT_WINDOW_MS, 60_000),
    maxBodyBytes: num(env.MAX_REQUEST_BODY_BYTES, 256 * 1024),
    mcpClients: parseMcpClients(env.MCP_CLIENTS),
    mcpSharedSecret: (env.MCP_SHARED_SECRET ?? '').trim(),
  };
}

/** Startup validation surfaced by the health endpoint and the CLI script. */
export type ConfigProblem = { code: string; message: string };

export function validateProductionConfig(config: GatewayConfig): ConfigProblem[] {
  if (!config.isProduction) return [];
  const problems: ConfigProblem[] = [];
  if (!authConfigured(config)) {
    problems.push({ code: 'auth_not_configured', message: 'OWNER_EMAIL, GOOGLE_CLIENT_ID and SESSION_SECRET are all required in production.' });
  }
  if (!financeConfigured(config)) {
    problems.push({
      code: 'config_missing',
      message:
        config.dataBackend === 'supabase'
          ? 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required when FINANCE_DATA_BACKEND=supabase.'
          : 'APPS_SCRIPT_URL and APPS_SCRIPT_API_TOKEN are required when FINANCE_DATA_BACKEND=apps-script.',
    });
  }
  if (config.sessionSecret && config.sessionSecret.length < 32) {
    problems.push({ code: 'config_missing', message: 'SESSION_SECRET must be at least 32 characters. Generate one with `openssl rand -hex 32`.' });
  }
  if (config.allowDevBypass) {
    problems.push({ code: 'config_missing', message: 'GATEWAY_ALLOW_UNAUTHENTICATED_DEV must not be set in production.' });
  }
  return problems;
}
