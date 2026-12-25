import { SLUG_RE } from "./slug.js";

/** @typedef {import("./env").Row} Row */

export const MAX_HTML_BYTES = 1024 * 1024;
const MAX_TITLE_LENGTH = 200;

/** @type {Record<string, (value: unknown) => string | null>} */
const CHECKS = {
  html: (value) => typeof value === "string" && value !== "" ? null : "html must be a non-empty string",
  title: (value) =>
    typeof value === "string" && value.length <= MAX_TITLE_LENGTH
      ? null
      : `title must be a string of at most ${MAX_TITLE_LENGTH} characters`,
  slug: (value) =>
    typeof value === "string" && SLUG_RE.test(value)
      ? null
      : "slug must be lowercase letters, digits and hyphens, up to four /-separated parts",
  share: (value) => typeof value === "boolean" ? null : "share must be true or false",
  enabled: (value) => typeof value === "boolean" ? null : "enabled must be true or false",
  limit: (value) =>
    Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 100
      ? null
      : "limit must be a whole number from 1 to 100",
  offset: (value) =>
    Number.isSafeInteger(value) && Number(value) >= 0 ? null : "offset must be a whole number, 0 or more",
};

/**
 * The first thing wrong with the arguments, judged against the tool's own schema.
 * @param {{ properties: object, required?: string[] }} schema @param {unknown} args
 */
export function argumentProblem(schema, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "arguments must be an object";
  const given = /** @type {Row} */ (args);
  for (const name of schema.required ?? []) {
    if (!Object.hasOwn(given, name)) return `${name} is required`;
  }
  for (const [name, value] of Object.entries(given)) {
    if (!Object.hasOwn(schema.properties, name)) return `unknown argument: ${name}`;
    const problem = CHECKS[name](value);
    if (problem) return problem;
  }
  return null;
}
