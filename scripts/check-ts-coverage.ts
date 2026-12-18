import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

const ROOTS = ["pages", "scripts", "tests/publish-page"];
const CI = ".github/workflows/ci.yml";

export function ciProjects(workflow: string): string[] {
  return [...workflow.matchAll(/typescript\/bin\/tsc -p (\S+)/g)].map((match) => match[1]);
}

export function uncovered(tracked: string[], covered: Set<string>): string[] {
  return tracked.filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts") && !covered.has(file));
}

function coveredFiles(root: string, projects: string[]): Set<string> {
  const covered = new Set<string>();
  for (const project of projects) {
    const listed = execFileSync("node", ["node_modules/typescript/bin/tsc", "-p", project, "--listFilesOnly"], {
      cwd: root,
      encoding: "utf8",
    });
    for (const line of listed.split("\n")) {
      if (line && !line.includes("/node_modules/")) covered.add(relative(root, resolve(root, line)));
    }
  }
  return covered;
}

if (import.meta.main) {
  const root = process.cwd();
  const projects = ciProjects(readFileSync(CI, "utf8"));
  if (projects.length === 0) throw new Error(`no tsc projects found in ${CI}`);
  const tracked = execFileSync("git", ["ls-files", "--", ...ROOTS], { cwd: root, encoding: "utf8" }).split("\n");
  const missing = uncovered(tracked, coveredFiles(root, projects));
  if (missing.length > 0) {
    console.error(`TypeScript files no CI tsc project checks (add them to a tsconfig in ${CI}):`);
    for (const file of missing) console.error(`  ${file}`);
    process.exit(1);
  }
  console.log(`Every .ts file under ${ROOTS.join(" and ")} is in one of ${projects.length} CI tsc projects.`);
}
