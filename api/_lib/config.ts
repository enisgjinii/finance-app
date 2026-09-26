export type GatewayConfig = {
  appsScriptUrl: string;
  appsScriptToken: string;
  ownerEmail: string;
  googleClientId: string;
  sessionSecret: string;
  isProduction: boolean;
  /** Only ever true outside production AND with the explicit env flag. */
  allowDevBypass: boolean;
};

/** Auth requires all three; finance requires the two Apps Script values. */
export const authConfigured = (config: GatewayConfig): boolean =>
  Boolean(config.googleClientId && config.sessionSecret && config.ownerEmail);

export const financeConfigured = (config: GatewayConfig): boolean =>
  Boolean(config.appsScriptUrl && config.appsScriptToken);

export function loadConfig(env: Record<string, string | undefined> = process.env): GatewayConfig {
  const isProduction =
    (env.VERCEL_ENV && env.VERCEL_ENV !== 'development' ? true : false) || env.NODE_ENV === 'production';
  const config: GatewayConfig = {
    appsScriptUrl: (env.APPS_SCRIPT_URL ?? '').trim(),
    appsScriptToken: (env.APPS_SCRIPT_API_TOKEN ?? '').trim(),
    ownerEmail: (env.OWNER_EMAIL ?? '').trim().toLowerCase(),
    googleClientId: (env.GOOGLE_CLIENT_ID ?? '').trim(),
    sessionSecret: (env.SESSION_SECRET ?? '').trim(),
    isProduction,
    allowDevBypass: !isProduction && (env.GATEWAY_ALLOW_UNAUTHENTICATED_DEV ?? '').trim() === 'true',
  };
  return config;
}
