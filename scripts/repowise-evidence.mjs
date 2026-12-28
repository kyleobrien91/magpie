#!/usr/bin/env node
/**
 * Collect runtime evidence for Repowise and ingest it.
 *
 * Runs the unit test suite with Node's JUnit reporter (per-test
 * timings), then hands the report to `repowise evidence add` so the
 * dashboard/MCP health views carry real runtime data instead of
 * "Evidence: None found".
 *
 * Usage:
 *   node scripts/repowise-evidence.mjs [--skip-ingest]
 *
 * --skip-ingest only writes the JUnit report (useful in CI, where
 * Repowise is not installed; ingest the artifact locally afterwards).
 */
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, ".repowise-evidence");
const junitPath = join(outDir, "junit.xml");
const skipIngest = process.argv.includes("--skip-ingest");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
    ...options,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

// Build first, mirroring `npm test`'s pretest step.
if (run("npx", ["tsc", "-b"]) !== 0) {
  console.error("evidence: build failed, not collecting timings");
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const testStatus = run(process.execPath, [
  "--test",
  "--test-reporter=junit",
  `--test-reporter-destination=${junitPath}`,
  "tests/*.test.mjs",
  "tests/**/*.test.mjs",
]);
console.log(`evidence: junit report written to ${junitPath}`);

if (skipIngest) process.exit(testStatus);

const head = spawnSync("git", ["rev-parse", "HEAD"], {
  cwd: root,
  encoding: "utf8",
}).stdout.trim();

const ingestStatus = run("repowise", [
  "evidence",
  "add",
  junitPath,
  "--workload",
  "magpie unit tests",
  "--class",
  "unit_test",
  "--command",
  "npm run evidence",
  "--commit",
  head,
  "--checkout-root",
  root,
  "--measured-at",
  "now",
]);
if (ingestStatus !== 0) {
  console.error(
    "evidence: repowise ingest failed (is repowise on PATH?). " +
      "The JUnit report is kept for manual ingest.",
  );
  process.exit(ingestStatus);
}

// A failing suite still produces valid evidence, but the script's
// exit code must reflect the test result for CI use.
process.exit(testStatus);
