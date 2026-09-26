import handler from '../../apps/mcp-server/src/http.ts';

/**
 * POST/GET/DELETE /mcp — remote Streamable HTTP MCP endpoint.
 * Deployed by Vercel as a serverless function; the handler is the same code the
 * local `npm --workspace apps/mcp-server run http` process uses.
 */
export default handler;
