import { createVercelGatewayHandler } from '../_lib/vercel-adapter.ts';

/** Catch-all for /api/finance/* — all routing/allowlisting happens in _lib/handler. */
export default createVercelGatewayHandler();
