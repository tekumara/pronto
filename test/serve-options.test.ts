import assert from "node:assert/strict";
import { test } from "node:test";
import { parseServeOptions } from "../src/cli/serve-options.ts";

test("serve defaults to a local server that only previews", () => {
  assert.deepEqual(parseServeOptions([]), {
    selectors: [], requested: undefined, skipLabels: [], skipDrafts: true, skipApproved: true, reportSkips: false, exclude: [], force: false,
    approve: false, allowUncertain: false, approveMigrations: false, apply: false,
    port: 8080, host: "127.0.0.1", concurrency: 4, path: "/webhook", verbose: false, replicatedState: false, mcp: undefined,
    auditOnReady: false, auditOnReadyExcludeRepos: [], requiredReviewers: [],
  });
});

test("serve takes its own flags as separate or joined values", () => {
  for (const args of [
    ["--port", "9000", "--host", "0.0.0.0", "--concurrency", "2", "--webhook-path", "/hooks/github",
      "--mcp", "--mcp-public-url", "https://audits.example.test/rpc", "--mcp-allow-origin", "https://first.example.test", "--mcp-allow-origin", "https://second.example.test"],
    ["--port=9000", "--host=0.0.0.0", "--concurrency=2", "--webhook-path=/hooks/github",
      "--mcp", "--mcp-public-url=https://audits.example.test/rpc", "--mcp-allow-origin=https://first.example.test", "--mcp-allow-origin=https://second.example.test"],
  ]) {
    assert.deepEqual(
      (({ port, host, concurrency, path, mcp }) => ({ port, host, concurrency, path, mcp }))(parseServeOptions(args)),
      { port: 9000, host: "0.0.0.0", concurrency: 2, path: "/hooks/github",
        mcp: { publicUrl: "https://audits.example.test/rpc", allowedOrigins: ["https://first.example.test", "https://second.example.test"] } },
    );
  }
  assert.equal(parseServeOptions(["--port", "0"]).port, 0, "0 picks a free port");
});

test("serve can trigger on first ready, exclude repositories, and require submitted reviews", () => {
  const options = parseServeOptions(["--audit-on-ready", "--audit-on-ready-exclude", "Acme/demo", "--audit-on-ready-exclude=other/repo",
    "--audit-on-ready-exclude=ACME/DEMO", "--require-review-from", "Copilot-Pull-Request-Reviewer[bot]",
    "--require-review-from=alice", "--require-review-from=ALICE"]);
  assert.equal(options.auditOnReady, true);
  assert.deepEqual(options.auditOnReadyExcludeRepos, ["Acme/demo", "other/repo"], "duplicate repository names are de-duplicated case-insensitively");
  assert.deepEqual(options.requiredReviewers, ["Copilot-Pull-Request-Reviewer[bot]", "alice"], "duplicate logins are de-duplicated case-insensitively");
});

test("serve passes the audit flags and model through for every audit", () => {
  const options = parseServeOptions(["--port", "9000", "--skip", "wip", "--skip=do not review", "--skip-drafts=false", "--skip-approved", "false",
    "--report-skips", "--exclude", "dist/**", "--approve", "--allow-uncertain", "--approve-migrations", "--apply", "provider/model-id", "--concurrency", "3"]);
  assert.deepEqual(options.skipLabels, ["wip", "do not review"]);
  assert.equal(options.skipDrafts, false);
  assert.equal(options.skipApproved, false);
  assert.equal(options.reportSkips, true);
  assert.deepEqual(options.exclude, ["dist/**"]);
  assert.deepEqual([options.approve, options.allowUncertain, options.approveMigrations, options.apply], [true, true, true, true]);
  assert.equal(options.requested, "provider/model-id");
  assert.equal(options.concurrency, 3);
  assert.deepEqual(options.selectors, []);
});

for (const [args, message] of [
  [["--force"], /--force is not supported by pronto serve.*cache/],
  [["--pr", "42"], /--pr is not supported by pronto serve/],
  [["--pr=42"], /--pr is not supported by pronto serve/],
  [["https://github.com/owner/repo/pull/42"], /takes no PR targets/],
  [["42"], /takes no PR targets/],
  [["provider/model", "extra"], /^Error: Usage: pronto serve/],
  [["--unknown"], /Unknown audit option: --unknown/],
  [["--apply", "--apply"], /--apply can be supplied only once/],
  [["--report-skips", "--report-skips"], /--report-skips can be supplied only once/],
  [["--verbose", "--verbose"], /--verbose can be supplied only once/],
  [["--audit-on-ready", "--audit-on-ready"], /--audit-on-ready can be supplied only once/],
  [["--require-review-from"], /--require-review-from requires a value/],
  [["--audit-on-ready-exclude"], /--audit-on-ready-exclude requires a value/],
  [["--audit-on-ready-exclude", "owner/repo"], /--audit-on-ready-exclude requires --audit-on-ready/],
  [["--audit-on-ready-exclude", "owner"], /--audit-on-ready-exclude must be an owner\/repo name/],
  [["--audit-on-ready-exclude", "owner/.."], /--audit-on-ready-exclude must be an owner\/repo name/],
  [["--require-review-from", "@copilot"], /--require-review-from must be a GitHub login/],
  [["--replicated-state", "--replicated-state"], /--replicated-state can be supplied only once/],
  [["--replicated-state=maybe"], /--replicated-state must be true or false/],
  [["--webhook-path", "/readyz"], /\/readyz is also reserved/],
  [["--port"], /--port requires a value/],
  [["--port", "--apply"], /--port requires a value/],
  [["--port="], /--port requires a value/],
  [["--port", "80", "--port", "81"], /--port can be supplied only once/],
  [["--port", "65536"], /--port must be an integer from 0 to 65535/],
  [["--port", "-1"], /--port requires a value/],
  [["--port", "80.5"], /--port must be an integer/],
  [["--port", "http"], /--port must be an integer/],
  [["--concurrency", "0"], /--concurrency must be a positive integer/],
  [["--concurrency", "two"], /--concurrency must be a positive integer/],
  [["--host"], /--host requires a value/],
  [["--webhook-path", "webhook"], /--webhook-path must start with \//],
  [["--webhook-path", "/a b"], /--webhook-path must start with \//],
  [["--webhook-path", "/hook?x=1"], /--webhook-path must start with \//],
  [["--webhook-path", "/healthz"], /\/healthz is reserved/],
  [["--skip"], /--skip requires a non-empty label/],
] as [string[], RegExp][]) {
  test(`serve rejects ${args.join(" ")}`, () => {
    assert.throws(() => parseServeOptions(args), message);
  });
}

test("serve errors show the serve usage", () => {
  try { parseServeOptions(["--port", "x"]); assert.fail("expected an error"); } catch (error) {
    assert.match((error as Error).message, /\nUsage: pronto serve \[--port <n>\]/);
    assert.doesNotMatch((error as Error).message, /--force|--pr /);
  }
});
