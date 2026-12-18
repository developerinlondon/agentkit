import { appendFileSync } from 'node:fs';

const original = globalThis.fetch;
globalThis.fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    appendFileSync(process.env.FETCH_LOG!, `${url}\n`);
    return original(input, init);
  },
  original,
);
