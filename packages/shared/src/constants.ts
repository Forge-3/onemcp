/** Redis channels, streams and key prefixes shared by gateway and api. */
export const CHANNELS = {
  catalogChanged: 'omcp:catalog:changed',
  apiKeysChanged: 'omcp:apikeys:changed',
  policiesChanged: 'omcp:policies:changed',
  credentialsChanged: 'omcp:credentials:changed',
} as const;

export const STREAMS = {
  /** Billing outbox: captures written by gateway, posted to the ledger by the api worker. */
  billing: 'omcp:stream:billing',
  /** Usage events and audit events (async, durable). */
  events: 'omcp:stream:events',
} as const;

export const CONSUMER_GROUPS = {
  ledger: 'ledger-writer',
  events: 'events-writer',
} as const;

export const API_KEY_PREFIXES = ['omcp_live_', 'omcp_test_'] as const;

/**
 * Connector slugs owned by developers (OMCP-1201) must start with this prefix; platform connectors must
 * not. It keeps developers away from well-known names such as `coingecko` and makes the origin of a
 * capability id visible to agents.
 */
export const DEVELOPER_SLUG_PREFIX = 'x_';

export const CONNECTOR_VISIBILITIES = ['private', 'public'] as const;
export type ConnectorVisibility = (typeof CONNECTOR_VISIBILITIES)[number];

/** Global (non-org) ledger account types. */
export const GLOBAL_ACCOUNTS = [
  'stripe_clearing',
  'revenue_markup',
  'upstream_cost',
  /** Credits granted by an operator (pilot, goodwill, off-Stripe invoices), OMCP-1107. */
  'promo_credit',
] as const;
export const ORG_ACCOUNTS = ['wallet', 'reserve', 'receivable'] as const;
export type LedgerAccountType = (typeof GLOBAL_ACCOUNTS)[number] | (typeof ORG_ACCOUNTS)[number];

/** How long `SearchEvent` rows (scrubbed agent queries) are kept, OMCP-1302. */
export const SEARCH_RETENTION_DAYS = 90;
