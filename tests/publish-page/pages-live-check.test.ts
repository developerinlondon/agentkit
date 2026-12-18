import { expect, test } from 'bun:test';
import { EXAMPLES, liveProblems } from '../../pages/worker/tools/check-live.ts';

function site(statusFor: (slug: string) => number): typeof fetch {
  return (async (input: string | URL | Request) => {
    const slug = new URL(String(input)).pathname.slice(1);
    return new Response('', { status: statusFor(slug) });
  }) as typeof fetch;
}

test('a healthy deploy has no problems', async () => {
  expect(await liveProblems('https://pages.test', site((slug) => (EXAMPLES.includes(slug) ? 200 : 404)))).toEqual([]);
});

test('an example that is not public fails the check', async () => {
  const problems = await liveProblems('https://pages.test', site((slug) => (slug === 'skill-test/deck' ? 302 : EXAMPLES.includes(slug) ? 200 : 404)));
  expect(problems).toEqual(['skill-test/deck: wrong status HTTP 302, expected 200']);
});

test('a slug nobody published being served fails the check', async () => {
  const problems = await liveProblems('https://pages.test', site(() => 200));
  expect(problems).toHaveLength(1);
  expect(problems[0]).toMatch(/^deploy-check-[0-9a-f]{8}: wrong status HTTP 200, expected 404$/);
});

test('a network failure is reported as one, not as a status', async () => {
  const down = (async () => {
    throw new TypeError('fetch failed');
  }) as unknown as typeof fetch;
  const problems = await liveProblems('https://pages.test', down);
  expect(problems).toHaveLength(4);
  expect(problems[0]).toBe('skill-test: network error (fetch failed), expected 200');
});
