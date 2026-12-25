/** @typedef {import("./env").Row} Row */

// Core reads at most 64 KiB of a reply and fails the call beyond that.
const MAX_REPLY_BYTES = 60 * 1024;
// The JSON-RPC wrapper around a result, with the longest id a token may carry.
const ENVELOPE_BYTES = 256;

const encoder = new TextEncoder();

/** @param {unknown} value */
export function jsonBytes(value) {
  return encoder.encode(JSON.stringify(value)).byteLength;
}

// The longest prefix whose JSON encoding fits. A lone surrogate is escaped to
// more bytes than its pair takes, so the search never ends inside one.
/** @param {string} text @param {number} maxBytes */
export function fitText(text, maxBytes) {
  let low = 0;
  let high = Math.min(text.length, maxBytes);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (jsonBytes(text.slice(0, middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, low);
}

/**
 * What is left for one large value once the rest of its reply is serialised.
 * @param {ReturnType<typeof done>} frame the reply with that value left empty
 */
export function roomIn(frame) {
  return MAX_REPLY_BYTES - ENVELOPE_BYTES - jsonBytes(frame);
}

/** @param {Row} content @param {string} [text] */
export function done(content, text = "ok") {
  return { content: [{ type: "text", text }], structuredContent: { ok: true, ...content } };
}

// An ordinary result, never isError: Core discards the text of an error result,
// and the agent needs to read what to do next.
/** @param {string} error @param {string} message */
export function refusal(error, message) {
  return {
    content: [{ type: "text", text: `${error}: ${message}` }],
    structuredContent: { ok: false, error, message },
  };
}
