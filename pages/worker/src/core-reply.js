/** @typedef {import("./env").Row} Row */

// Core reads at most 64 KiB of a reply and fails the call beyond that; this
// leaves room for the envelope and the fields beside the large one.
export const MAX_PAYLOAD_BYTES = 56 * 1024;

const encoder = new TextEncoder();

/** @param {unknown} value */
export function jsonBytes(value) {
  return encoder.encode(JSON.stringify(value)).byteLength;
}

/**
 * The longest prefix whose JSON encoding fits, never splitting a surrogate pair.
 * @param {string} text @param {number} maxBytes
 */
export function fitText(text, maxBytes) {
  let low = 0;
  let high = Math.min(text.length, maxBytes);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (jsonBytes(text.slice(0, middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  const last = text.charCodeAt(low - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff && low < text.length ? low - 1 : low);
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
