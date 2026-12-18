// Run after every deploy: the public examples must be readable anonymously and
// a slug nobody published must not be, or the run fails. This proves they load,
// not who owns them; ownership holds because rowless content cannot be claimed.
export const EXAMPLES = ['skill-test', 'skill-test/deck', 'design/agentkit-pages'];

export async function liveProblems(base: string, fetcher: typeof fetch = fetch): Promise<string[]> {
  const unknown = `deploy-check-${crypto.randomUUID().slice(0, 8)}`;
  const expected: [string, number][] = [...EXAMPLES.map((slug): [string, number] => [slug, 200]), [unknown, 404]];
  const problems: string[] = [];
  for (const [slug, status] of expected) {
    let response: Response;
    try {
      response = await fetcher(`${base}/${slug}`, { redirect: 'manual' });
    } catch (error) {
      problems.push(`${slug}: network error (${error instanceof Error ? error.message : String(error)}), expected ${status}`);
      continue;
    }
    if (response.status !== status) problems.push(`${slug}: wrong status HTTP ${response.status}, expected ${status}`);
  }
  return problems;
}

if (import.meta.main) {
  const base = process.argv[2] ?? 'https://pages.agentkit.sbs';
  let problems: string[] = [];
  for (let attempt = 1; attempt <= 6; attempt++) {
    problems = await liveProblems(base);
    if (problems.length === 0) break;
    await Bun.sleep(10_000);
  }
  for (const problem of problems) console.error(`pages live check: ${problem}`);
  if (problems.length) process.exit(1);
  console.log(`pages live check: ${EXAMPLES.length} examples public, unknown slug 404`);
}
