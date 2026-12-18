import { expect, test } from 'bun:test';
import { orphanKeys } from '../../pages/worker/tools/orphans.ts';

test('only account-page content without a row is an orphan', () => {
  const keys = [
    'pages/kept/index.html',
    'pages/gone/index.html',
    'pages/skill-test/deck/index.html',
    'pages/skill-test/index.html',
    'pages/nested/gone/index.html',
    'pages/odd-file.txt',
  ];
  expect(orphanKeys(keys, new Set(['kept', 'skill-test', 'skill-test/deck'])))
    .toEqual(['pages/gone/index.html', 'pages/nested/gone/index.html']);
});
