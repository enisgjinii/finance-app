/**
 * The one finance client instance.
 *
 * It lives in its own module so screens can derive their read-model types from
 * `typeof finance` without importing the offline helpers, and so exactly one
 * transport is ever constructed per process.
 */
import { createFinanceApi, createGatewayTransport } from '@finance/sheets-client';
import { createMobileTransport } from './client.ts';

export const finance = createFinanceApi(createGatewayTransport(createMobileTransport()));
