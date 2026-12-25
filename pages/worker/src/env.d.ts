// The slice of the Workers runtime this worker touches. Typed by hand rather
// than with @cloudflare/workers-types, whose globals clash with the DOM lib.

export type Row = Record<string, any>;

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first(): Promise<Row | null>;
  all(): Promise<{ results: Row[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}

interface D1Database {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<{ meta: { changes: number } }[]>;
}

interface R2Bucket {
  get(key: string): Promise<{ body: BodyInit } | null>;
  head(key: string): Promise<object | null>;
  put(key: string, body: BodyInit, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  delete(key: string): Promise<void>;
  list(options: { prefix: string; cursor?: string }): Promise<{
    objects: { key: string }[];
    truncated: boolean;
    cursor?: string;
  }>;
}

export interface Env {
  DB: D1Database;
  PAGES: R2Bucket;
  ACCOUNT_MODE?: string;
  ACCOUNT_URL?: string;
  PAGES_URL?: string;
  PUBLISH_TOKEN?: string;
  SITE_TOKEN?: string;
  SHARE_LINK_KEY?: string;
  ACCOUNT_OIDC_ISSUER?: string;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_FETCH?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  PAGES_SERVICE_DID?: string;
  CORE_SERVICE_DID?: string;
  JWKS_FETCH?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  ACCOUNT_AGENT_WRITE_LIMIT_PER_MINUTE?: string;
  WRITE_RATE_LIMIT_PER_MINUTE?: string;
  MAX_PAGES_PER_USER?: string;
  DEVICE_TOKEN_TTL_SECONDS?: string;
}

export interface AgentPrincipal {
  did: string;
  user: Row;
}

export interface AuditRow {
  did: string;
  action: string;
  slug?: string | null;
  accountId?: string | null;
  outcome?: string;
  reason?: string;
  via?: string;
}

// What the runtime hands the fetch entry: the site and docs hosts run without D1,
// and account code is reached only behind the router's and handlers' `env.DB` checks.
export type WorkerEnv = Omit<Env, "DB"> & { DB?: D1Database };
