import { appendFileSync } from 'node:fs';

globalThis.fetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const authorization = new Headers(init?.headers).get('authorization') ?? '';
    appendFileSync(process.env.FETCH_LOG!, `${new URL(url).pathname} ${authorization}\n`);
    if (url.endsWith('/api/v1/engine/auth/agent-token')) {
      return Response.json({ access_token: process.env.STUB_TOKEN });
    }
    const status = Number(process.env.STUB_PAGES_STATUS);
    return Response.json(status === 200 ? { ok: true, slug: 'probe', url: 'https://pages.agentkit.sbs/probe' } : { error: 'refused' }, { status });
  },
  globalThis.fetch,
);
