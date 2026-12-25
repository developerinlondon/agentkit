const SLUG_PROPERTY = { type: "string", description: "Page slug, as returned by publish_page." };

export const TOOLS = [
  {
    name: "publish_page",
    description: "Publish a full self-contained HTML page and get its URL. The page cannot load external scripts, styles, fonts or images or make network calls: inline everything, images as data: URIs. A new page is private unless share is true. On an update, share false turns the link off first and leave share out to keep the current setting. Hand out share_url when there is one, not url.",
    inputSchema: {
      type: "object",
      properties: {
        html: { type: "string", description: "Complete HTML document, up to 1 MB." },
        title: { type: "string", description: "Up to 200 characters." },
        slug: { type: "string", description: "Omit for a new page with a random address. Give your own page's slug to update it in place." },
        share: { type: "boolean", description: "true: anyone with share_url can view. false: the link is off. Omitted: unchanged." },
      },
      required: ["html"],
      additionalProperties: false,
    },
  },
  {
    name: "list_pages",
    description: "List your organisation's agent-published pages, newest first. mine marks the ones you can change. To give someone a page, use its share_url.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0, description: "Pages to skip: pass next_offset from the last reply." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "read_page",
    description: "Read the HTML of one of your organisation's pages. A long page comes in chunks: call again with offset = next_offset until it is null, then concatenate. offset and total count Unicode characters. A changed version means the page changed: start again.",
    inputSchema: {
      type: "object",
      properties: {
        slug: SLUG_PROPERTY,
        offset: { type: "integer", minimum: 0, description: "Characters to skip; default 0." },
      },
      required: ["slug"],
      additionalProperties: false,
    },
  },
  {
    name: "share_page",
    description: "Turn the share link of a page you published on or off. Hand out the share_url it returns.",
    inputSchema: {
      type: "object",
      properties: { slug: SLUG_PROPERTY, enabled: { type: "boolean" } },
      required: ["slug", "enabled"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_page",
    description: "Delete a page you published.",
    inputSchema: {
      type: "object",
      properties: { slug: SLUG_PROPERTY },
      required: ["slug"],
      additionalProperties: false,
    },
  },
];
