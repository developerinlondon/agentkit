import { describe, expect, test } from 'bun:test';
import { routeLinks } from '../../../pages/worker/src/frame-links.js';

const script = (html: string) => html.indexOf('<script>');
const without = (html: string) => html.replace(/<script>\(function\(\)\{\naddEventListener[\s\S]*?<\/script>/, '');

describe('the link script a framed page is served with', () => {
  for (const [name, html, preamble] of [
    ['behind the doctype', '<!DOCTYPE html><title>t</title>', '<!DOCTYPE html>'],
    ['behind a comment and doctype', '\n<!-- a <b> -->\n<!doctype html><p>', '\n<!-- a <b> -->\n<!doctype html>'],
    ['first without a doctype', '<h1>x</h1>', ''],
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
