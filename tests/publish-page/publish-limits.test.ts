import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const publishScript = join(import.meta.dir, "../..", "skills/publish-page/publish.ts");

function world() {
  const root = mkdtempSync(join(tmpdir(), "pages-limits-"));
  const home = join(root, "home");
  const repo = join(root, "repo");
  mkdirSync(join(home, ".config/agentkit"), { recursive: true });
  writeFileSync(join(home, ".config/agentkit/pages-token"), "test-token\n");
  writeFileSync(join(home, ".config/agentkit/pages-slug-key"), "00".repeat(32));
  writeFileSync(join(home, ".gitconfig"), "[user]\n\temail = t@t\n\tname = t\n");
  writeFileSync(join(root, "page.md"), "# A page\n");
  spawnSync("git", ["init", "-q", "-b", "main", repo], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  return { root, home, repo };
}

async function publish(at: ReturnType<typeof world>, endpoint: string) {
  const proc = Bun.spawn(
    ["bun", publishScript, "--name", "limits", "--file", join(at.root, "page.md"), "--git"],
    {
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        HOME: at.home,
        GIT_CONFIG_GLOBAL: join(at.home, ".gitconfig"),
        GIT_CONFIG_SYSTEM: "/dev/null",
        XDG_CONFIG_HOME: join(at.home, ".config"),
        AGENTKIT_PAGES_REPO: at.repo,
        AGENTKIT_PAGES_ENDPOINT: endpoint,
        AGENTKIT_PAGES_STEP_TIMEOUT_MS: "1500",
      },
    },
  );
  const [stderr, status] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  return { status, stderr };
}

describe("a publish never waits for ever", () => {
  test("a server that does not answer ends the publish", async () => {
    const at = world();
    const server = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
    try {
      const result = await publish(at, `http://127.0.0.1:${server.port}`);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/timed out/i);
    } finally {
      server.stop(true);
      rmSync(at.root, { recursive: true, force: true });
    }
  }, 30_000);

  test("a git that does not end is named", async () => {
    const at = world();
    const server = Bun.serve({ port: 0, fetch: () => Response.json({ url: "http://127.0.0.1/x" }) });
    const hook = join(at.repo, ".git/hooks/pre-commit");
    writeFileSync(hook, "#!/bin/sh\nexec sleep 20\n");
    chmodSync(hook, 0o755);
    try {
      const result = await publish(at, `http://127.0.0.1:${server.port}`);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("git commit");
      expect(result.stderr).toContain("did not end within 1500 ms");
    } finally {
      server.stop(true);
      rmSync(at.root, { recursive: true, force: true });
    }
  }, 30_000);
});
