import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { test, type TestContext } from "node:test";
import type { Enqueued } from "../src/server/audit-queue.ts";
import type { Accepted } from "../src/server/webhook-queue.ts";
import type { LogLevel } from "../src/logging.ts";
import { createWebhookServer, type WebhookServerOptions } from "../src/server/serve.ts";
import { deliver, pullUrl as url, reviewRequested, sign, webhookSecret as secret } from "./webhook-fixtures.ts";

async function start(t: TestContext, overrides: Partial<WebhookServerOptions> = {}, outcome: Accepted = "queued") {
  const logs: { level: LogLevel; scope: string; message: string; detail?: string }[] = [];
  const enqueued: string[] = [];
  const admissions: unknown[] = [];
  const server = createWebhookServer({
    secret, login: "me", log: (level, scope, message, detail) => logs.push({ level, scope, message, detail }), ...overrides,
    enqueue: overrides.enqueue ?? (async (target, _id, admission) => { enqueued.push(target); admissions.push(admission); return outcome; }),
  });
  const { port } = await server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  return { logs, enqueued, admissions, base: `http://127.0.0.1:${port}`, server };
}

test("reports health", async (t) => {
  const { base } = await start(t);
  const response = await fetch(`${base}/healthz`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("readiness gates all application routes but not liveness, including an admission already in flight", async (t) => {
  let ready = false;
  const admitted = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<Accepted>();
  const { base, enqueued } = await start(t, { ready: () => ready, enqueue: async () => { admitted.resolve(); return finish.promise; } });
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/readyz`)).status, 503);
  assert.equal((await deliver(base, reviewRequested())).status, 503);
  assert.equal((await fetch(`${base}/elsewhere`)).status, 503);
  assert.deepEqual(enqueued, []);
  ready = true;
  assert.equal((await fetch(`${base}/readyz`)).status, 200);
  const pending = deliver(base, reviewRequested());
  await admitted.promise;
  ready = false;
  finish.resolve("duplicate");
  assert.equal((await pending).status, 503, "losing readiness before sending a duplicate must not return 202");
});

test("rejects unknown paths and methods", async (t) => {
  const { base, enqueued } = await start(t);
  assert.equal((await fetch(`${base}/elsewhere`)).status, 404);
  assert.equal((await deliver(base, reviewRequested(), { path: "/elsewhere" })).status, 404);
  const get = await fetch(`${base}/webhook`);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
  assert.equal((await fetch(`${base}/healthz`, { method: "POST" })).status, 404);
  assert.deepEqual(enqueued, []);
});

test("serves the webhook at a configured path", async (t) => {
  const { base, enqueued } = await start(t, { path: "/hooks/github" });
  assert.equal((await deliver(base, reviewRequested())).status, 404);
  assert.equal((await deliver(base, reviewRequested(), { path: "/hooks/github?source=github" })).status, 202);
  assert.deepEqual(enqueued, [url]);
});

test("rejects a missing or wrong signature before reading the payload", async (t) => {
  const { base, enqueued, logs } = await start(t);
  const body = reviewRequested();
  for (const signature of [null, "", sign(body, "another secret"), sign(`${body} `), "sha256=abc"]) {
    const response = await deliver(base, body, { signature });
    assert.equal(response.status, 401, String(signature));
  }
  assert.deepEqual(enqueued, []);
  assert.equal(logs.length, 5);
  assert.match(logs[0]!.message, /Rejected: missing or invalid signature/);
});

test("answers a ping and ignores events that do not ask for an audit", async (t) => {
  const { base, enqueued, logs } = await start(t);
  const ping = JSON.stringify({ zen: "Keep it logically awesome.", hook_id: 1 });
  const pong = await deliver(base, ping, { event: "ping" });
  assert.equal(pong.status, 200);
  assert.deepEqual(await pong.json(), { status: "pong" });
  const other = await deliver(base, reviewRequested("someone-else"));
  assert.equal(other.status, 204);
  assert.equal(await other.text(), "");
  assert.equal((await deliver(base, reviewRequested(), { event: "push" })).status, 204);
  assert.deepEqual(enqueued, []);
  assert.match(logs.map((entry) => entry.message).join("\n"), /Ignored: review not requested from this user/);
  assert.match(logs.map((entry) => entry.message).join("\n"), /Ignored: not a supported event/);
});

test("omits event and action from ignored-delivery context", async (t) => {
  const { base, enqueued, logs } = await start(t);
  const pull_request = { html_url: url };
  const sender = { login: "alice" };
  const cases = [
    {
      event: "pull_request", payload: { action: "synchronize", pull_request, sender },
      reason: "pull request action does not request a review",
      context: `pr=${url} sender=alice`,
    },
    {
      event: "pull_request", payload: { action: "review_requested", pull_request, sender, requested_reviewer: { login: "someone-else" } },
      reason: "review not requested from this user",
      context: `pr=${url} sender=alice requested_reviewer=someone-else`,
    },
    {
      event: "pull_request", payload: { action: "review_requested", pull_request, sender, requested_team: { slug: "core" } },
      reason: "review not requested from this user",
      context: `pr=${url} sender=alice requested_team=core`,
    },
    {
      event: "issue_comment", payload: { action: "created", issue: { pull_request }, sender: { login: "helper[bot]" }, comment: { body: "Private discussion without a mention." } },
      reason: "comment does not mention this user",
      context: `pr=${url} sender=helper[bot]`,
    },
  ];
  for (const { event, payload, reason, context } of cases) {
    const id = randomUUID();
    assert.equal((await deliver(base, JSON.stringify(payload), { event, id })).status, 204);
    assert.deepEqual(logs.at(-1), { level: "debug", scope: "webhook", message: `Ignored: ${reason} (${context})`, detail: `delivery=${id}` });
  }
  assert.deepEqual(enqueued, []);
});

test("logs reviewer lifecycle webhook metadata at debug without logging review text", async (t) => {
  const { base, logs, enqueued } = await start(t);
  const sha = "a".repeat(40);
  const events: { event: string; payload: object }[] = [
    { event: "pull_request", payload: { action: "review_requested", sender: { login: "maintainer" },
      requested_reviewer: { login: "copilot-pull-request-reviewer" }, pull_request: { html_url: url, head: { sha } } } },
    { event: "pull_request", payload: { action: "review_request_removed", sender: { login: "maintainer" },
      requested_reviewer: { login: "copilot-pull-request-reviewer" }, pull_request: { html_url: url, head: { sha } } } },
    { event: "pull_request", payload: { action: "synchronize", sender: { login: "author" },
      pull_request: { html_url: url, head: { sha } } } },
    { event: "pull_request", payload: { action: "closed", sender: { login: "author" },
      pull_request: { html_url: url, head: { sha }, merged: true } } },
    { event: "pull_request_review", payload: { action: "submitted", sender: { login: "copilot-pull-request-reviewer" },
      pull_request: { html_url: url, head: { sha } }, review: { id: 123, user: { login: "copilot-pull-request-reviewer" },
        state: "commented", commit_id: sha, body: "private review body" } } },
    { event: "pull_request_review_comment", payload: { action: "created", sender: { login: "copilot-pull-request-reviewer" },
      pull_request: { html_url: url }, comment: { id: 456, user: { login: "copilot-pull-request-reviewer" },
        pull_request_review_id: 123, in_reply_to_id: 321, body: "private inline comment" } } },
    { event: "pull_request_review_thread", payload: { action: "resolved", sender: { login: "maintainer" },
      pull_request: { html_url: url }, thread: { id: 789, is_resolved: true } } },
  ];

  for (const [index, item] of events.entries()) {
    assert.equal((await deliver(base, JSON.stringify(item.payload), { event: item.event, id: `observe-${index}` })).status, 204);
  }

  const observed = logs.filter(({ message }) => message.startsWith("Observed GitHub event · "));
  assert.equal(observed.length, events.length);
  assert.ok(observed.every(({ level, scope }) => level === "debug" && scope === "webhook"));
  assert.match(observed[0]!.message, /event=pull_request action=review_requested .*requested_reviewer=copilot-pull-request-reviewer/);
  assert.match(observed[1]!.message, /action=review_request_removed/);
  assert.match(observed[2]!.message, /action=synchronize .*head_sha=a{40}/);
  assert.match(observed[3]!.message, /action=closed .*merged=true/);
  assert.match(observed[4]!.message, /event=pull_request_review action=submitted .*reviewer=copilot-pull-request-reviewer .*review_state=commented .*review_commit=a{40}/);
  assert.match(observed[5]!.message, /event=pull_request_review_comment action=created .*comment_id=456 .*review_id=123 .*in_reply_to=321/);
  assert.match(observed[6]!.message, /event=pull_request_review_thread action=resolved .*thread_id=789 .*resolved=true/);
  assert.doesNotMatch(JSON.stringify(observed), /private review body|private inline comment/);
  assert.deepEqual(enqueued, []);
});

test("keeps ignored-delivery metadata bounded and safe, even for malformed payloads", async (t) => {
  const { base, logs, enqueued } = await start(t);
  const injected = "synchronize\n[webhook forged] injected=true\u001b[2J\u202e";
  const oversized = "x".repeat(10_000);
  for (const value of [injected, oversized]) {
    const payload = {
      action: value, sender: { login: value }, requested_reviewer: { login: value }, requested_team: { slug: value },
      pull_request: { html_url: value === oversized ? `https://github.com/owner/${oversized}/pull/42` : `${url}?secret=private` },
      comment: { body: "Private discussion." },
    };
    const id = randomUUID();
    assert.equal((await deliver(base, JSON.stringify(payload), { event: "untrusted event=value", id })).status, 204);
    assert.equal(logs.at(-1)!.message, "Ignored: not a supported event (pr=- sender=- requested_reviewer=- requested_team=-)");
  }
  for (const payload of [null, [], { action: 42, pull_request: "malformed", sender: { login: {} } }]) {
    const id = randomUUID();
    assert.equal((await deliver(base, JSON.stringify(payload), { id })).status, 204);
    assert.equal(logs.at(-1)!.message, "Ignored: malformed pull_request payload (pr=- sender=-)");
  }
  assert.deepEqual(enqueued, []);
});

test("accepts a review request for the reviewer and hands the PR to the queue", async (t) => {
  const { base, enqueued, logs } = await start(t);
  const id = randomUUID();
  const response = await deliver(base, reviewRequested("me", url, "Alice"), { id });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { status: "queued" });
  assert.deepEqual(enqueued, [url]);
  assert.equal(logs.length, 2);
  assert.deepEqual(logs[0], { level: "debug", scope: "webhook",
    message: "Observed GitHub event · event=pull_request action=review_requested pr=https://github.com/owner/repo/pull/42 sender=Alice requested_reviewer=me",
    detail: `delivery=${id}` });
  assert.deepEqual(logs[1], { level: "info", scope: "owner/repo#42", message: "Queued · review requested · requester=Alice", detail: `delivery=${id}` });
});

test("keeps missing or unsafe requesters out of queued logs without rejecting the audit", async (t) => {
  const { base, enqueued, logs } = await start(t);
  for (const sender of [undefined, null, "alice", {}, { login: 42 }, { login: "" },
    { login: "alice\nforged=true\u001b[2J\u202e" }, { login: "x".repeat(10_000) }]) {
    const payload = { ...JSON.parse(reviewRequested()), sender };
    assert.equal((await deliver(base, JSON.stringify(payload))).status, 202);
    assert.equal(logs.at(-1)!.message, "Queued · review requested · requester=-");
  }
  assert.equal(enqueued.length, 8);
});

test("reports how the queue handled the request", async (t) => {
  for (const outcome of ["rerun", "coalesced", "duplicate"] as const) {
    const { base } = await start(t, {}, outcome);
    assert.deepEqual(await (await deliver(base, reviewRequested())).json(), { status: outcome });
  }
});

test("hands over a draft that became ready while the reviewer was requested", async (t) => {
  const { base, enqueued } = await start(t);
  const ready = JSON.stringify({ action: "ready_for_review", pull_request: { html_url: url, requested_reviewers: [{ login: "me" }] } });
  assert.equal((await deliver(base, ready)).status, 202);
  assert.deepEqual(enqueued, [url]);
});

test("excludes configured repositories only from first-ready audits", async (t) => {
  const excludedUrl = "https://github.com/owner/repo/pull/42";
  const otherUrl = "https://github.com/elsewhere/project/pull/7";
  const { base, enqueued, admissions, logs } = await start(t, { auditOnReady: true, auditOnReadyExcludeRepos: ["OWNER/REPO"] });
  const opened = (target: string) => JSON.stringify({ action: "opened", sender: { login: "author" }, pull_request: { html_url: target, draft: false } });
  assert.equal((await deliver(base, opened(excludedUrl))).status, 204);
  assert.deepEqual(enqueued, []);
  assert.match(logs.at(-1)!.message, /Ignored: repository excluded from audit-on-ready/);

  assert.equal((await deliver(base, opened(otherUrl))).status, 202);
  assert.deepEqual(enqueued, [otherUrl]);
  assert.deepEqual(admissions, [{ firstReady: true, reason: "first ready for review" }]);

  assert.equal((await deliver(base, reviewRequested("me", excludedUrl))).status, 202, "an excluded repository can still trigger through a review request");
  assert.deepEqual(enqueued, [otherUrl, excludedUrl]);
});

test("passes first-ready audit intent to the durable queue", async (t) => {
  const { base, enqueued, admissions } = await start(t, { auditOnReady: true });
  const opened = JSON.stringify({ action: "opened", sender: { login: "author" }, pull_request: { html_url: url, draft: false } });
  assert.equal((await deliver(base, opened)).status, 202);
  assert.deepEqual(enqueued, [url]);
  assert.deepEqual(admissions, [{ firstReady: true, reason: "first ready for review" }]);
});

test("waits for admission and passes the delivery ID to its durable owner", async (t) => {
  const admitted = Promise.withResolvers<Enqueued>();
  const received = Promise.withResolvers<string | undefined>();
  const { base } = await start(t, { enqueue: async (_url, id) => {
    received.resolve(id);
    return admitted.promise;
  } });
  const id = randomUUID();
  let answered = false;
  const response = deliver(base, reviewRequested(), { id }).then((response) => { answered = true; return response; });
  assert.equal(await received.promise, id);
  assert.equal(answered, false, "a pending admission is not a 202 acceptance");
  admitted.resolve("queued");
  assert.equal((await response).status, 202);
});

test("does not answer 202 when shutdown begins during admission", async (t) => {
  const admitted = Promise.withResolvers<Accepted>();
  const received = Promise.withResolvers<void>();
  const { base, server } = await start(t, { enqueue: async () => {
    received.resolve();
    return admitted.promise;
  } });
  const response = deliver(base, reviewRequested());
  await received.promise;
  const closing = server.close();
  admitted.resolve("queued");
  assert.equal((await response).status, 503);
  await closing;
});

test("allows a delivery refused by admission to be retried", async (t) => {
  let closed = true;
  const enqueued: string[] = [];
  const { base } = await start(t, { enqueue: async (target) => { enqueued.push(target); return closed ? "closed" : "queued"; } });
  const id = randomUUID();
  const refused = await deliver(base, reviewRequested(), { id });
  assert.equal(refused.status, 503, "GitHub must see a failure so the delivery can be redelivered");
  closed = false;
  assert.equal((await deliver(base, reviewRequested(), { id })).status, 202);
  assert.equal(enqueued.length, 2);
});

test("does not deduplicate or log delivery IDs that are not plain tokens", async (t) => {
  const { base, enqueued, logs } = await start(t);
  for (const id of ["not valid!", "x".repeat(65), null]) {
    assert.equal((await deliver(base, reviewRequested(), { id })).status, 202);
    assert.equal((await deliver(base, reviewRequested(), { id })).status, 202);
  }
  assert.equal(enqueued.length, 6, "unusable IDs are never deduplicated");
  assert.doesNotMatch(JSON.stringify(logs), /not valid|xxxx/, "unsigned header text must not reach the log");
  assert.equal(logs[0]!.detail, "delivery=-");
});

test("rejects a signed payload that is not JSON", async (t) => {
  const { base, enqueued } = await start(t);
  const form = `payload=${encodeURIComponent(reviewRequested())}`;
  const response = await deliver(base, form);
  assert.equal(response.status, 400);
  assert.match(((await response.json()) as { error: string }).error, /application\/json/);
  assert.deepEqual(enqueued, []);
});

test("rejects a payload over the size limit, declared or streamed", async (t) => {
  const { base, enqueued } = await start(t, { maxBodyBytes: 1000 });
  const body = JSON.stringify({ padding: "a".repeat(2000) });
  assert.equal((await deliver(base, body)).status, 413);
  const streamed = await new Promise<number>((resolve, reject) => {
    const req = request(`${base}/webhook`, { method: "POST", headers: { "Transfer-Encoding": "chunked", "X-Hub-Signature-256": sign(body) } },
      (res) => { res.resume(); resolve(res.statusCode!); });
    req.on("error", reject);
    req.write(body.slice(0, 1200));
    req.write(body.slice(1200));
    req.end();
  });
  assert.equal(streamed, 413);
  assert.deepEqual(enqueued, []);
  assert.equal((await deliver(base, reviewRequested())).status, 202, "the server keeps serving afterwards");
});

test("answers 503 and keeps serving when durable admission fails", async (t) => {
  let fail = true;
  const { base, logs } = await start(t, { enqueue: async () => { if (fail) throw new Error("queue exploded"); return "queued"; } });
  assert.equal((await deliver(base, reviewRequested())).status, 503);
  assert.match(logs.at(-1)!.message, /Admission failed: queue exploded/);
  fail = false;
  assert.equal((await deliver(base, reviewRequested())).status, 202);
});

test("stops listening on close", async (t) => {
  const { base, server } = await start(t);
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  await server.close();
  await assert.rejects(fetch(`${base}/healthz`));
  await server.close();
});

test("requires a secret and a reviewer login", () => {
  assert.throws(() => createWebhookServer({ secret: "", login: "me", enqueue: async () => "queued" }), /secret is required/);
  assert.throws(() => createWebhookServer({ secret, login: "", enqueue: async () => "queued" }), /login is required/);
});
