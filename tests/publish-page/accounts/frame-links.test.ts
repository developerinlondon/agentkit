import { describe, expect, test } from 'bun:test';
import { framedPage, routeLinks } from '../../../pages/worker/src/frame-links.js';

const script = (html: string) => html.indexOf('<script>');
const without = (html: string) => html.replace(/<script>\(function\(\)\{\nfunction route[\s\S]*?<\/script>/, '');

describe('the link script a framed page is served with', () => {
  for (const [name, html, preamble] of [
    ['behind the doctype', '<!DOCTYPE html><title>t</title>', '<!DOCTYPE html>'],
    ['behind a comment and doctype', '\n<!-- a <b> -->\n<!doctype html><p>', '\n<!-- a <b> -->\n<!doctype html>'],
    ['first without a doctype', '<h1>x</h1>', ''],
    ['behind an XML declaration and doctype', '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html><p>', '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>'],
    ['behind a byte order mark', '\uFEFF<h1>x</h1>', '\uFEFF'],
    ['ahead of an unclosed comment', '<p><!-- never closed', ''],
  ] as const) {
    test(`goes ${name}, and leaves the page as written`, () => {
      const routed = routeLinks(html);
      expect(script(routed)).toBe(preamble.length);
      expect(without(routed)).toBe(html);
    });
  }

  test('a long run of comments is handled at once', () => {
    const html = '<!-- x -->'.repeat(20_000) + '<!-- open';
    const started = performance.now();
    routeLinks(html);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('a page stored as UTF-16', () => {
  const text = '<!doctype html><p>caf\u00E9 \u754C \u{1F600}</p>';
  const utf16 = (bigEndian: boolean) => {
    const bytes = new Uint8Array(2 + text.length * 2);
    const view = new DataView(bytes.buffer);
    view.setUint16(0, 0xfeff, !bigEndian);
    for (let index = 0; index < text.length; index += 1) view.setUint16(2 + index * 2, text.charCodeAt(index), !bigEndian);
    return bytes;
  };

  for (const bigEndian of [false, true]) {
    test(`${bigEndian ? 'big' : 'little'} endian is framed with its text intact`, async () => {
      expect(await framedPage(utf16(bigEndian))).toBe(routeLinks(text));
    });
  }
});
