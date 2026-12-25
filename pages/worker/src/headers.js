export const BASE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
};
// Private and legacy page responses both stay out of crawler indexes. Access
// control happens before this response is built, not through an unguessable URL.
// no-store matters now that share URLs are stable: a cached copy in any
// URL-keyed intermediary would outlive "turn share link off".
export const PAGE_HEADERS = {
  ...BASE_HEADERS,
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "private, no-store",
};
// Every page shares one origin, so published HTML runs in an opaque one of its
// own: without this, one page's script reads any other page its viewer can open.
// Never add allow-same-origin. Popups escape so that outside links open as usual.
const SANDBOX =
  "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";
export const PUBLISHED_HEADERS = {
  ...PAGE_HEADERS,
  "content-security-policy": `${BASE_HEADERS["content-security-policy"]}; ${SANDBOX}`,
};

// Pagefind fetches index shards, spawns a worker and compiles WebAssembly from
// bytes, so search cannot run under the marketing pages' `default-src 'none'`.
// Every relaxation is `'self'`, and this policy reaches `/docs/*` only.
export const DOCS_HEADERS = {
  ...BASE_HEADERS,
  "content-security-policy":
    "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
};

// The shell is worker-authored, so it alone may fetch same-origin and frame
// the content. The content keeps the sealed page policy plus permission to be
// framed by this origin; it still cannot fetch, submit, or read the shell.
export const SHELL_HEADERS = {
  ...PAGE_HEADERS,
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
};
export const EMBED_HEADERS = {
  ...PAGE_HEADERS,
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'self'; form-action 'none'; base-uri 'none'; "
      + SANDBOX,
};
