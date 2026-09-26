import { createVercelGatewayHandler } from '../_lib/vercel-adapter.ts';

/** Catch-all for /api/auth/* (session get / login verify / logout). */
export default createVercelGatewayHandler();
