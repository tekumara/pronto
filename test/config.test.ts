import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseAuditOptions } from "../src/cli/audit-options.ts";
import { configPath, loadProntoConfig } from "../src/cli/config.ts";
import { parseServeOptions } from "../src/cli/serve-options.ts";

async function temporary(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "pronto-config-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("config path follows absolute XDG_CONFIG_HOME and otherwise falls back to HOME", () => {
  assert.equal(configPath({ XDG_CONFIG_HOME: "/xdg", HOME: "/home/alice" }), "/xdg/pronto/config.toml");
  assert.equal(configPath({ XDG_CONFIG_HOME: "relative", HOME: "/home/alice" }), "/home/alice/.config/pronto/config.toml");
  assert.equal(configPath({ XDG_CONFIG_HOME: "", HOME: "/home/alice" }), "/home/alice/.config/pronto/config.toml");
});

test("missing user config leaves the current defaults in place", async (t) => {
  const directory = await temporary(t);
  assert.deepEqual(await loadProntoConfig({ XDG_CONFIG_HOME: directory }), {});
});

test("loads the documented TOML tables and typed values", async (t) => {
  const directory = await temporary(t);
  const configDir = join(directory, "pronto");
  await mkdir(configDir);
  await writeFile(join(configDir, "config.toml"), `[audit]
model = "local/test"
skip_labels = ["wip", "do not review"]
skip_drafts = false
skip_approved = true
report_skips = true
exclude = ["dist/**"]
approve = false
allow_uncertain = true
approve_migrations = false
apply = false

[serve]
port = 9000
host = "0.0.0.0"
concurrency = 2
webhook_path = "/hooks/github"
verbose = true
replicated_state = false
mcp = true
mcp_public_url = "https://audits.example.test/mcp"
mcp_allow_origins = ["https://client.example.test"]
audit_on_ready = true
audit_on_ready_exclude = ["acme/demo"]
require_review_from = ["alice"]
`);
  assert.deepEqual(await loadProntoConfig({ XDG_CONFIG_HOME: directory }), {
    audit: {
      model: "local/test", skip_labels: ["wip", "do not review"], skip_drafts: false, skip_approved: true,
      report_skips: true, exclude: ["dist/**"], approve: false, allow_uncertain: true,
      approve_migrations: false, apply: false,
    },
    serve: {
      port: 9000, host: "0.0.0.0", concurrency: 2, webhook_path: "/hooks/github", verbose: true,
      replicated_state: false, mcp: true, mcp_public_url: "https://audits.example.test/mcp",
      mcp_allow_origins: ["https://client.example.test"], audit_on_ready: true,
      audit_on_ready_exclude: ["acme/demo"], require_review_from: ["alice"],
    },
  });
});

for (const [name, contents, expectedError] of [
  ["malformed TOML", "[audit\nskip_drafts = true", /Invalid Pronto config.*config.toml/],
  ["unknown section", "[other]\nvalue = true", /config\.other is not a supported Pronto config key/],
  ["unknown setting", "[audit]\nunknown = true", /audit\.unknown is not a supported Pronto config key/],
  ["wrong type", "[audit]\nskip_drafts = \"true\"", /audit\.skip_drafts must be a boolean/],
  ["wrong array item type", "[serve]\nrequire_review_from = [1]", /serve\.require_review_from must be an array of strings/],
] as const) {
  test(`rejects ${name} with the config path`, async (t) => {
    const directory = await temporary(t);
    const configDir = join(directory, "pronto");
    await mkdir(configDir);
    await writeFile(join(configDir, "config.toml"), contents);
    await assert.rejects(loadProntoConfig({ XDG_CONFIG_HOME: directory }), (error: Error) => {
      assert.match(error.message, expectedError);
      assert.ok(error.message.includes(join(configDir, "config.toml")));
      return true;
    });
  });
}

test("CLI audit values override config, including false and repeatable lists", () => {
  const config = {
    model: "local/configured", skip_labels: ["configured"], skip_drafts: true, skip_approved: true,
    report_skips: true, exclude: ["dist/**"], approve: false, allow_uncertain: true, approve_migrations: true, apply: false,
  };
  const configured = parseAuditOptions(["https://github.com/acme/demo/pull/42"], "cli", config);
  assert.equal(configured.requested, "local/configured");
  assert.deepEqual(configured.skipLabels, ["configured"]);
  assert.deepEqual(configured.exclude, ["dist/**"]);
  assert.deepEqual([configured.skipDrafts, configured.skipApproved, configured.reportSkips, configured.approve,
    configured.allowUncertain, configured.approveMigrations, configured.apply], [true, true, true, false, true, true, false]);

  const overridden = parseAuditOptions([
    "--skip", "cli-only", "--exclude", "out/**", "--skip-drafts=false", "--skip-approved=false",
    "--report-skips=false", "--approve=true", "--allow-uncertain=false", "--approve-migrations=false", "--apply=true",
    "https://github.com/acme/demo/pull/42", "local/cli",
  ], "cli", config);
  assert.equal(overridden.requested, "local/cli");
  assert.deepEqual(overridden.skipLabels, ["cli-only"]);
  assert.deepEqual(overridden.exclude, ["out/**"]);
  assert.deepEqual([overridden.skipDrafts, overridden.skipApproved, overridden.reportSkips, overridden.approve,
    overridden.allowUncertain, overridden.approveMigrations, overridden.apply], [false, false, false, true, false, false, true]);
});

test("serve merges shared audit and server config, with CLI overrides including disabling opt-ins", () => {
  const config = {
    audit: { skip_labels: ["configured"], apply: true, approve: true },
    serve: {
      port: 9000, host: "0.0.0.0", concurrency: 2, webhook_path: "/hooks/github", verbose: true,
      replicated_state: false, mcp: true, mcp_public_url: "https://audits.example.test/mcp",
      mcp_allow_origins: ["https://first.example.test"], audit_on_ready: true,
      audit_on_ready_exclude: ["acme/demo"], require_review_from: ["alice"],
    },
  };
  const configured = parseServeOptions([], config);
  assert.deepEqual([configured.port, configured.host, configured.concurrency, configured.path, configured.verbose],
    [9000, "0.0.0.0", 2, "/hooks/github", true]);
  assert.deepEqual(configured.mcp, { publicUrl: "https://audits.example.test/mcp", allowedOrigins: ["https://first.example.test"] });
  assert.deepEqual(configured.auditOnReadyExcludeRepos, ["acme/demo"]);
  assert.deepEqual(configured.requiredReviewers, ["alice"]);
  assert.deepEqual(configured.skipLabels, ["configured"]);
  assert.deepEqual([configured.apply, configured.approve], [true, true]);

  const overridden = parseServeOptions([
    "--port=9001", "--verbose=false", "--mcp=false", "--audit-on-ready=false", "--skip", "cli-only", "--apply=false",
  ], config);
  assert.deepEqual([overridden.port, overridden.verbose, overridden.mcp, overridden.auditOnReady], [9001, false, undefined, false]);
  assert.deepEqual(overridden.skipLabels, ["cli-only"]);
  assert.equal(overridden.apply, false);
  assert.deepEqual(overridden.auditOnReadyExcludeRepos, [], "CLI opt-out ignores dependent configured exclusions");
});
