# Pronto

A durable PR review auditor built on Pi Durable.

Check whether human and bot review findings on a GitHub pull request have been addressed by code changes or supported explanations. The auditor compares review discussions with code at pinned commits and reports which findings are addressed, outstanding, uncertain or not actionable.

One-shot CLI and MCP audits post a verdict review by default. When approval is eligible, the review is an approval; otherwise it is a comment. Pass `--apply=false` to preview without publishing, or `--approve=false` to publish a comment instead of an approval. Webhook audits started by `pronto serve` remain preview-only unless `--apply` is set at startup. When you provide a PR URL, you do not need a local checkout. Pi Durable saves the evidence and assessment in SQLite, resumes interrupted audits and reuses assessments when the evidence is unchanged.

Use the [optional audit discussion chat](#optional-audit-discussion-chat) to ask about existing findings, author replies and evidence. To discuss them from another agent, expose the same tools and skill through [the authenticated MCP endpoint](MCP.md).

## User configuration

Pronto optionally reads `config.toml` from `$XDG_CONFIG_HOME/pronto/config.toml`. If `XDG_CONFIG_HOME` is unset, empty or relative, it uses `~/.config/pronto/config.toml`. A missing file leaves the existing command defaults unchanged. Invalid TOML, unknown keys and invalid option values stop the command with an error.

The `[audit]` table configures one-shot audits and the audit options used by `pronto serve`. The `[serve]` table configures server-only options. Command-line values take precedence over the file, including explicit `false` values. If you supply a repeatable option on the command line, its values replace that option's configured list rather than adding to it.

```toml
[audit]
# model = "provider/model-id"
skip_labels = ["do not review"]
skip_drafts = true
skip_approved = true
exclude = ["dist/**", "vendor/**"]
# One-shot CLI audits normally submit eligible reviews; set false to preview.
apply = false

[serve]
port = 8080
host = "127.0.0.1"
concurrency = 4
webhook_path = "/webhook"
verbose = false
```

Audit keys are `model`, `skip_labels`, `skip_drafts`, `skip_approved`, `report_skips`, `exclude`, `approve`, `allow_uncertain`, `approve_migrations` and `apply`. Server keys are `port`, `host`, `concurrency`, `webhook_path`, `verbose`, `replicated_state`, `mcp`, `mcp_public_url`, `mcp_allow_origins`, `audit_on_ready`, `audit_on_ready_exclude` and `require_review_from`. Use TOML booleans, integers, strings and arrays of strings as appropriate. For example, `mcp = true` requires `mcp_public_url` and `PRONTO_MCP_TOKEN`; keep credentials in environment variables, not this file.

The CLI can explicitly disable or enable configurable boolean flags with `--flag=false` or `--flag=true`. This includes `--verbose`, `--replicated-state`, `--mcp`, `--audit-on-ready`, `--report-skips`, `--allow-uncertain` and `--approve-migrations`. PR targets, `--pr` and per-invocation `--force` remain command-line-only.

## Quick start

You need Node.js 22.19 or newer and an existing Pi login. The project uses Node.js 26 for development; if you use mise, run `mise install node` to install it. If needed, run `pi` and use `/login` first.

Authenticate with `gh auth login`, `GITHUB_TOKEN`, or `GH_TOKEN`. Your GitHub token needs read access to the target PR and its code, including a fork's head repository.

```sh
npm install --ignore-scripts
npm link --ignore-scripts
pronto https://github.com/owner/repo/pull/42
```

Run `npm link --ignore-scripts` from this repository to install the global `pronto` command as a symlink to the source. Changes here take effect immediately, with no build or reinstall. You can run `pronto` from any directory. Audits share history and cached assessments through your [user state directory](#credentials-and-audit-storage). Run `npm unlink --global pronto` to remove the link.

From a Git checkout, omit the target to audit the current branch's PR. You can also select a PR by branch name or number:

```sh
pronto
pronto --apply
pronto feature/my-change
pronto 42
pronto example-org/example-repo#2423
```

Pronto reads your checkout's Git configuration and queries GitHub directly, using the same token as the audit. It does not run `gh pr view`. Without a target, it follows PR tracking refs and the branch's push configuration, including renamed branches and fork owners. Branch lookups prefer open PRs, then the newest matching closed or merged PR. Closed or merged PRs whose head is the repository's default branch are not selected.

Set `GH_REPO=owner/repo` (or `host/owner/repo`) to choose the repository explicitly. Otherwise, Pronto uses the default set by `gh repo set-default` (`remote.<name>.gh-resolved`), then prefers remotes named `upstream`, `github` and `origin`, in that order. HTTPS, SSH and scp-style Git URLs are supported. For an enterprise host, set `GITHUB_API_URL`; `GH_HOST`, if set, must match that host.

Use `owner/repo#number` to select a PR in a specific repository, for example `pronto example-org/example-repo#2423`. Number and branch selection in the current repository require Git and a checkout unless you set `GH_REPO`. An explicit PR URL or `owner/repo#number` target needs neither. The GitHub CLI is optional when you provide a token; Pronto only uses `gh auth token` as an authentication fallback. Selection failures stop the command before model setup or audit storage.

Pronto saves every skipped attempt locally with its reason and pinned commits, without creating an audit conversation or evidence. `run_audit` and `read_audit` identify saved attempts with a stable opaque `attemptId`; use it with the PR URL to retrieve an assessment or skip. Skips are logged without posting or previewing a review by default. Add `--report-skips` to report a skip; one-shot CLI audits post that review by default, while `--apply=false` previews it. In webhook mode, posting also requires `--apply` at startup. If the skip is caused by your authenticated GitHub account's approval of the current commit, Pronto only logs it, even with `--report-skips`. Skip reviews use `COMMENT`, never `APPROVE`, even with `--approve`.

They are pinned to the PR’s current head commit and use the same durable publication and local duplicate prevention as verdict reviews. The same reason at the same head does not post again when a receipt exists. A different reason or head can produce a new review.

Skipping preserves unfinished work and cached assessments, without collecting an audit snapshot or calling the model. The saved skip record is separate from audit evidence; a later eligible request follows the usual audit recovery and cache rules while keeping the skip history available. Publication failures exit with code 1 and keep the pending review for recovery.

Already merged PRs are skipped with a message and exit code 0, even with `--force`, `--apply` or `--approve`. Pronto checks live merge status before starting, resuming or reusing an audit.

Draft PRs are skipped by default (`--skip-drafts=true`). To audit a draft PR, turn off this check:

```sh
pronto --skip-drafts=false https://github.com/owner/repo/pull/42
```

You can also write `--skip-drafts false`. Pronto checks live draft status after the merged check and before starting, resuming or reusing an audit. A draft skip prints a message and exits with code 0, even with `--force`, `--apply` or `--approve`. It does not fetch review evidence or call the model. With `--report-skips --apply`, it posts the skip reason. Skipping preserves unfinished work and cached assessments. The flag does not persist across invocations. Other skip rules still apply when you use `--skip-drafts=false`.

Use `--skip <label>` to skip PRs with a matching label. Repeat the flag to provide multiple labels:

```sh
pronto --skip skip-audit --skip "do not review" https://github.com/owner/repo/pull/42
```

You can also write `--skip=skip-audit`. Labels match by full name, ignoring case. Any match skips the audit with a message and exit code 0. Without a match, the audit runs normally. The flag does not persist across invocations.

Pronto checks live labels before starting, resuming or reusing an audit, even with `--force`, `--apply` or `--approve`. It does not fetch review evidence or call the model when a label matches. With `--report-skips --apply`, it posts the skip reason. Skipping preserves unfinished work and cached assessments.

PRs already approved by any reviewer are skipped by default (`--skip-approved=true`), unless GitHub's review decision is `REVIEW_REQUIRED`. For example, an existing approval may not satisfy a rule requiring someone other than the last pusher to approve. Pronto checks each reviewer's latest approval, request for changes or dismissal, ignoring comment-only reviews. The PR counts as approved if at least one reviewer's latest decision approves its current head commit. An approval of an earlier commit does not count, so a PR with new commits is audited again. A dismissal or request for changes replaces that reviewer's approval, but does not cancel another reviewer's approval.

```sh
pronto --skip-approved=false https://github.com/owner/repo/pull/42
```

You can also write `--skip-approved false`. Like the label skip, this check runs after the merged, draft, label and size checks and before starting, resuming or reusing an audit, even with `--force`, `--apply` or `--approve`. Use `--skip-approved=false` to audit an approved PR anyway. An already-approved skip prints a message and exits with code 0, without fetching audit evidence or calling the model. If the skip is based on your authenticated GitHub account's approval, it never posts or previews a skip review. For an approval by another reviewer, `--report-skips` enables a preview, or a review with `--apply`. This distinction also applies to later @mentions, review requests and recovered reassessments. It preserves unfinished work and cached assessments. The check reads the PR’s reviews, following pagination. When it finds an approval, it checks GitHub's aggregate review decision and confirms the head and base commits have not changed. If that check fails or the commits changed, the audit stops instead of assuming it can skip. If GitHub reports `REVIEW_REQUIRED`, the audit proceeds; otherwise Pronto fetches your authenticated GitHub login to decide whether to post a skip review. This is not a general mergeability check: a `CHANGES_REQUESTED` decision or failing checks do not by themselves prevent an approved skip. The flag does not persist across invocations.

PRs that change more than 10,000 lines are also skipped with a message and exit code 0, even with `--force`, `--apply` or `--approve`. Pronto counts additions plus deletions from the PR's live metadata, so the check costs no extra request. It runs before fetching review evidence or calling the model. With `--report-skips --apply`, Pronto posts the skip reason.

Use `--exclude <path>` to leave generated or vendored files out of both the size limit and the audit. Repeat the flag for multiple paths, or write `--exclude=<path>`:

```sh
pronto --exclude package-lock.json --exclude 'dist/**' --exclude '**/*.snap' https://github.com/owner/repo/pull/42
```

Paths are relative to the repository root and match case-sensitively. `*` and `?` stay within one directory, `**` crosses directories (`**/*.snap` also matches a root-level `a.snap`), and a path that matches a directory excludes everything under it. So `package-lock.json` matches only the root lockfile; use `**/package-lock.json` for lockfiles at any depth. A renamed file is excluded only if both its old and new paths match, because a move across the boundary still changes reviewable code.

- **Size limit.** The PR's own line totals include excluded files, so when a PR is over the limit and you pass `--exclude`, Pronto reads the per-file line counts and subtracts the excluded files. This costs extra requests only for PRs that are over the limit. On very large PRs GitHub can omit line counts for some files. An excluded file without counts stays in the total, and Pronto says so.
- **Audit.** Excluded files stay in the evidence by path and status, with their patches withheld and an `excluded` marker. The model can therefore still see that a file such as a migration changed, and can read it if it needs to. Review comments are never excluded, including comments on excluded files.
- **Output.** Pronto lists the excluded files, up to 20 with a count of the rest, when it fetches evidence, reuses an assessment or skips the PR. It also says when a pattern matches no changed file. The verdict comment lists them under audit context, so reviewers can see what the audit did not read.
- **Caching.** Exclusions are part of the evidence. Changing `--exclude` refreshes the assessment and the refresh reason names the affected files, while the same exclusions reuse it. Resuming an unfinished audit keeps the exclusions of its saved evidence, so use `--force` to apply different ones.

You can also run the CLI without a global link using `npm run audit -- [<number> | <branch> | <owner/repo#number> | <GitHub PR URL>]` from this repository.

The auditor uses your saved Pi default model, or the first available model if there is no usable default. Choose a specific model by adding `provider/model-id` after an explicit target:

```sh
pronto https://github.com/owner/repo/pull/42 provider/model-id
```

Without `--pr`, a single positional argument is always a PR target, so branch names such as `feature/my-change` are not mistaken for models. Use a provider and model listed by Pi's `/model` command. The one-shot CLI is in [`src/cli/audit.ts`](src/cli/audit.ts).

## Concurrent audit batches

Use `--pr` once for each target to check several PRs in one process:

```sh
pronto --pr 42 --pr 43
pronto --pr feature/first --pr feature/second
pronto --pr example-org/example-repo#2423
pronto --pr https://github.com/owner/repo/pull/42 \
       --pr https://github.com/owner/repo/pull/43
```

Numbers and branches use the caller's Git checkout. Explicit URLs can select different repositories without a checkout. Pronto resolves and validates all targets before starting the batch. Duplicate PR targets are rejected, including aliases that differ only in repository-name case or a trailing slash.

All selected PRs run concurrently. Each repository has one shared database and harness, with separate state and assessment conversations for each PR. GitHub fetches and model requests overlap; database commits are serialised. Keep batches within your GitHub and model-provider rate limits.

Flags apply to every PR in the batch. With `--pr`, the optional positional argument is the model:

```sh
pronto --pr 42 --pr 43 provider/model-id --apply
```

Progress messages identify the repository and PR number. A failed PR does not stop the others. The CLI waits for all requests and exits 1 if any fail. Findings marked outstanding or uncertain are not operational failures.

Separate CLI processes cannot share a repository database concurrently. Use one batch invocation, run [`pronto serve`](#serve-mode), or share an auditor in your own process.

### Embed concurrent audits

The shared module in [`src/audit/auditor.ts`](src/audit/auditor.ts) accepts concurrent requests and keeps repository harnesses open until you close it:

```typescript
import { createAuditor } from "./src/audit/auditor.ts";
import { createModelRuntime } from "./src/model.ts";

const { models, model } = await createModelRuntime(process.cwd());
const auditor = createAuditor(models);
const options = { model: { provider: model.provider, modelId: model.id } };
try {
  await Promise.allSettled([
    auditor.audit("https://github.com/owner/repo/pull/42", options),
    auditor.audit("https://github.com/owner/repo/pull/43", options),
  ]);
} finally {
  await auditor.close();
}
```

An overlapping request for the same PR is rejected, including a forced restart. Pass a Chord context as the third `audit()` argument to cancel a caller's fetch or wait. Cancelling a wait does not cancel admitted model work or close another PR's harness. `close()` shuts down the owner and preserves unfinished work for recovery.

## Serve mode

`pronto serve` starts a server for a GitHub webhook. When someone requests your review or mentions you in a PR comment, Pronto runs the usual audit on that PR. It uses the same skips, cache and verdict as the CLI.

```sh
export PRONTO_WEBHOOK_SECRET="$(openssl rand -hex 32)"
pronto serve --apply --approve
```

To set it up:

1. Run the server where GitHub can reach it. It listens on `127.0.0.1:8080` and speaks plain HTTP, so put HTTPS in front of it with a reverse proxy or a tunnel such as smee, cloudflared or ngrok. `--host 0.0.0.0` accepts outside connections.
2. Add a webhook to the repository or organisation. Use the payload URL `https://<host>/webhook`, content type `application/json`, and the same secret as `PRONTO_WEBHOOK_SECRET`. Select the **Pull requests**, **Issue comments**, **Pull request review comments** and **Pull request reviews** events.
3. Authenticate as for the CLI. The token must belong to a user (a personal access token or `gh auth login`), not a GitHub App installation, because that user is who Pronto reviews as.

The server refuses to start without `PRONTO_WEBHOOK_SECRET`, with a token GitHub rejects, or with an unavailable model. It checks all three before listening.

### What starts an audit

- A review requested from the token's user. Logins match ignoring case. Requests for a team or another user are ignored, even if the user belongs to that team.
- A draft that becomes ready for review while the user is already a requested reviewer. Drafts are skipped by default, so a request made on a draft would otherwise be lost.
- With `--audit-on-ready`, the first event that makes a PR ready starts one audit. This includes PRs opened as ready and drafts that become ready. Repeat `--audit-on-ready-exclude <owner/repo>` to omit specified repositories from this trigger; names match case-insensitively. A draft becoming ready in an excluded repository follows the normal requested-reviewer rule, and review requests or comment mentions still trigger audits. Pronto saves the first-ready marker across restarts.
- A new or edited PR comment, inline comment or reply that mentions the token's user as `@login`. Submitted or edited review summaries also count. Mentions match whole logins, ignoring case. Emails, longer logins and team mentions do not count.

Use `--require-review-from <login>` to wait until GitHub shows a submitted review from that login before any audit proceeds. Repeat the flag to require a submitted review from each listed login. Pronto checks review history, so it does not need a `review_requested` event. A matching submitted-review webhook wakes the gate for an immediate recheck; polling remains as a fallback. Once a review exists, Pronto does not wait for another pass. Serve saves waiting webhook work and resumes it after a restart.

Ordinary issue comments, pending reviews and Pronto's marked audit output do not start audits. Other deliveries are acknowledged without starting an audit. Use `--verbose` to log why they were ignored.

Ignored-delivery logs include the PR URL and sender, plus the requested reviewer or team when present. Missing or unsafe values appear as `-`. Logged values have length limits, and delivery logs omit comment bodies and the full payload.

### Options

`--port <n>` (default `8080`; `0` picks a free port), `--host <address>`, `--concurrency <n>` (default `4`) and `--webhook-path <path>` (default `/webhook`) configure the server. `--audit-on-ready[=true|false]` enables or disables the first-ready trigger. Repeat `--audit-on-ready-exclude <owner/repo>` to exclude repositories from that trigger only; review requests and comment mentions remain enabled, and draft-ready events use the normal requested-reviewer rule. Repeat `--require-review-from <login>` to gate audits on submitted reviews. These options are fixed at startup. `GET /healthz` reports health. The audit flags (`--skip`, `--skip-drafts`, `--skip-approved`, `--report-skips`, `--exclude`, `--approve`, `--allow-uncertain`, `--approve-migrations`, `--apply`) and an optional `provider/model-id` are also fixed at startup for webhook audits, as described in the [quick start](#quick-start). Boolean options that have a configurable value accept `=true` or `=false`, including `--report-skips=false` and `--approve-migrations=false`. Without `--apply`, new webhook audits only log previews.

`--replicated-state[=true|false]` enables or disables experimental term-isolated S3 state. It defaults to off; ordinary serve, audits and chat do not need replica configuration or start replication. See [replicated state setup, RustFS tests and safety limits](REPLICATED_STATE.md) before enabling it. `GET /readyz` reports admission readiness separately from `/healthz` liveness. An unready replicated process returns 503 for application requests, without forwarding them.

`--mcp[=true|false] --mcp-public-url <https-url-or-http-loopback-url>` adds or disables an MCP endpoint on this listener. It requires `PRONTO_MCP_TOKEN`, which lets clients read and run audits; `run_audit` publishes reviews by default. Existing read-only MCP tokens gain this write permission. MCP is disabled by default and cannot be combined with `--replicated-state`. See [MCP setup](MCP.md) for access and client requirements.

`--force` and `--pr` are rejected. `--force` would bypass the assessment cache on every delivery. To audit a branch named `serve` from the CLI, write `pronto --pr serve`.

### Logs

Serve mode logs a compact activity feed. Each line has a UTC timestamp, level and PR label (or `serve` or `webhook` for messages without a PR). Audit summaries show finding counts, elapsed time, estimated USD cost and the published review URL. The estimate uses model prices configured in Pi; an unpriced model reports `$0`. Reusing a cached assessment reports `$0` for that delivery. Without `--apply`, summaries show `Preview only` and the intended verdict. Approval-blocking reasons remain visible. Queued deliveries include `requester=<login>`, taken from the webhook sender, including for comment mentions. Missing or unsafe logins appear as `-`.

```text
2026-06-01T14:33:12.000Z INFO  acme/demo#7                  Queued · review requested · requester=alice
2026-06-01T14:33:12.010Z INFO  acme/demo#7                  Preparing · fetching GitHub evidence
2026-06-01T14:33:16.200Z INFO  acme/demo#7                  Started · 12 comments
2026-06-01T14:34:06.000Z INFO  acme/demo#7                  Approved · 3 addressed · 0 outstanding · 0 uncertain · 9 not actionable · 54.0s · est. $0.02
2026-06-01T14:34:06.000Z INFO  acme/demo#7                  Review: https://github.com/acme/demo/pull/7#pullrequestreview-100
```

`Queued` means the delivery was accepted, even if an audit slot is available immediately. `Preparing` means the audit is making GitHub checks and fetching evidence. `Started` means the evidence is saved and ready for assessment. Preparation can instead end with a skip, a resumed snapshot or a reused assessment. The final elapsed time includes the GitHub checks and evidence fetch, not just model work.

MCP tool calls are logged at `INFO` with the tool name, outcome and duration. Each audit also records whether a GitHub webhook or the MCP `run_audit` tool triggered it. Add `--verbose[=true|false]` to include or omit observed GitHub event actions and review metadata, ignored deliveries, duplicates, coalesced requests, delivery IDs, model tool calls, cache changes and full reports. Event logs omit comment bodies and the full payload. Every line of a multiline report keeps its timestamp and PR label so concurrent audits remain identifiable. The regular CLI still prints its full report by default.

Retries, failures, recovery and shutdown messages remain visible without `--verbose`. Warnings and errors go to stderr; activity and debug messages go to stdout. For example, capture both with `pronto serve --apply 2>&1 | tee -a pronto.log`.

Incomplete-assessment errors include the conversation, submission and model identifiers, plus the latest saved assessment rejection when available. Diagnostics are length-limited and omit the reporting tool's argument dump.

### Webhook reliability

In serve mode, Pronto saves accepted audit requests before returning `202`. When you set `--require-review-from`, waiting audits wake on matching submitted-review webhooks and recheck GitHub's submitted review history; polling is the fallback, and waits use no audit slot. On startup, Pronto lists each recovered reviewer gate by PR and configured reviewer. The wait survives restarts. Waiting work and one queued rerun per PR also survive restarts. Delivery deduplication survives restarts for the last 1000 accepted delivery IDs per repository.

With `--apply`, Pronto saves verdict publication as a durable task. It does the same for skip reviews when `--report-skips` is enabled. Startup resumes pending publications without running the model again, including assessments first published from the cache. If an approval's head or base commit has changed, Pronto retires that publication and runs a fresh assessment with its saved publication choices. Preview-only assessments do not become pending writes when the server restarts with different flags.

GitHub submission and local storage are not one transaction. After an ambiguous POST, Pronto checks remote reviews for the saved author, head, review type, body and fingerprint before retrying. This reduces duplicates but does not guarantee exactly-once publication. See [serve mode recovery and limits](#stopping-and-restarting).

### How deliveries are handled

- **Verification.** The server checks the `X-Hub-Signature-256` signature over the raw body, in constant time, before it reads the payload. Bodies over 5 MiB are refused. GitHub's signature has no timestamp, so a captured delivery can be replayed. A replay only repeats an audit that GitHub reported, and the cache and verdict history stop it posting again.
- Responses: `202` means the verified audit request is saved in its repository database, or its delivery ID was already accepted. Admission commits before the response; audits run asynchronously. The server returns `503` if saving fails or shutdown has begun. GitHub shows `503` as a failed delivery, so you can redeliver it. Ignored deliveries still return `204`, bad signatures `401` and oversized bodies `413`.
- Redeliveries: the last 1000 accepted delivery IDs per repository are saved across restarts. Duplicate requests do not create work or add a rerun. Concurrent copies of an ID share one atomic admission. Missing or unsafe delivery IDs are not deduplicated. IDs from ignored or refused deliveries are not remembered.
- **One audit per PR.** A request for a PR that is waiting changes nothing. A request for a PR that is running queues one re-run behind the PRs already waiting, because its evidence may have changed. The re-run reuses the cached assessment when the evidence is unchanged and does not submit the same verdict review again.
- **Concurrency.** At most `--concurrency` audits run at once. The rest wait in order. Each audit makes GitHub and model requests, so keep the limit within your rate limits.
- **Failures.** A failed audit is logged at `ERROR` level with its PR label and does not affect other PRs.

### Stopping and restarting

On startup, the server recovers accepted webhook work, unfinished audits, pending verdict publications and each PR's latest failed assessment from saved repository databases. This includes failures saved by earlier versions. Ctrl+C, SIGTERM and crashes preserve waiting work and a queued rerun. Recovery and normal admission share one repository database owner. Recovery keeps databases with pending webhook work open, even if no assessment has started.

Interrupted audits resume their saved snapshot and model. Their saved publication choices do not change when startup flags change. A preview-only assessment stays preview-only, even if the server restarts with `--apply`. Conversely, an earlier explicit `--apply` remains authorised even if the server now defaults to previews. An interrupted fetch before evidence admission starts again with current server options. Waiting requests without an admitted assessment also use the audit options configured at restart. If a request was admitted with `--require-review-from`, its reviewer gate remains saved with that request. Recovery discovers repositories and saves all recovery intents before the server listens. It then dispatches recovered work through the same global concurrency limit. Cross-repository order after restart follows discovery and dispatch, not a persisted global FIFO.

An assessment that exhausted model retries (`model_error`), or finished without a complete report, gets a fresh attempt with current evidence and server options, retaining its saved publication choices. Older attempts without saved choices recover as previews. This attempt bypasses any older cached success. Startup queues each failed assessment once; another failure waits for the next restart or review request. Successful, cancelled and superseded attempts are not retried.

Every recovered audit repeats the live checks. A PR that is now merged, a draft, labelled, over the size limit or approved without a required review is skipped and keeps its saved work.

Webhook execution is at least once. Its queue task stays pending until the normal audit call settles, so an interruption can repeat live checks and cached verdict handling. A saved assessment is reused when the evidence is unchanged.

Verdict publication is a separate durable task. Fresh assessment completion and cache rechecks save any explicit publication intent atomically with their completion bookkeeping. Skips with `--report-skips --apply` save their reason and publication task without creating an assessment, except skips caused by your authenticated account's existing approval, which only log the reason. Startup resumes pending publications even without webhook work, using the saved review type, body, head and approval options. It does not run the model again or change previews into writes. Publication recovery finishes an already authorised action; it does not repeat audit skip checks. Approval retries still check the saved head and base before posting.

If either commit has changed, Pronto retires the stale approval and saves a reassessment request in the same transaction. It then fetches current evidence and reruns the model, bypassing the assessment cache. The fresh audit repeats live skip checks and retains the saved publication choices and account restriction, even if startup flags differ. Serve mode dispatches it through the normal concurrency limit. A crash before evidence admission preserves the reassessment request; after admission, the new assessment resumes normally. The new findings decide whether to approve or comment. This also applies when commits change during a live audit. Preview-only approvals still stop with an error rather than creating a reassessment request.

After a lost response or crash before receipt storage, Pronto lists remote reviews and matches the saved author, head, event, exact body and fingerprint marker before another POST. A match restores the receipt. Lookup failure stops the attempt. Failed deliveries remain pending for another startup or explicit `--apply`; they do not retry in a tight loop.

This reduces duplicates, but is not exactly-once publication. GitHub's create-review endpoint does not document a client idempotency key. Pronto does not rely on an `Idempotency-Key` header. An earlier POST can still be in flight or not yet visible during reconciliation. An edited, deleted or dismissed review may no longer match. A retry after an empty lookup can then post a duplicate. Keep the state directory and check the PR after ambiguous failures. See [durable verdict publication](DATABASE.md#durable-verdict-publication) for the storage protocol and limits.

A database with nothing to recover is closed at once, so the CLI can still use that repository while the server runs. A database another process holds is skipped with a message, and the server starts anyway. While the server runs it holds the lock on each repository database where it has accepted or recovered work, so a CLI run against one of those repositories fails with "Database is already in use". Stop the server first, or request the review instead.

## How the audit works

The controller fetches evidence before asking the model to assess it:

- PR title and description, all inline comments and replies, general PR comments, and non-empty human and bot review summaries
- actual inline-thread resolution and outdated state through paginated GitHub GraphQL queries
- changed files and available patches, plus the head and base commit SHAs

Answered and resolved findings remain in scope. Boilerplate is included for the agent to classify rather than discarded by a filter. The audit stops if the changed-file list is incomplete or the head or base SHA changes during fetching. Comments can still change during the fetch window; the report records that window and is not a live-state guarantee.

Pronto omits its own marked output from any account before saving evidence. This includes PR comments, inline comments and replies, and marked submitted review bodies. A standalone `<!-- pronto:review-audit -->` marker at the end identifies this output. Excluded comments are not archived separately, sent to the model or included in the evidence fingerprint. Ordinary discussion from the same accounts, quoted or embedded markers, and unmarked older reports remain in scope.

The model can read remote text files at those pinned commits, including the fork head. It can also read files outside the diff, such as files mentioned in the PR description or discussion. It cannot execute shell commands, access local files, edit code, post comments, or resolve threads. It does not fetch check results, workflow runs or logs. Inaccessible code needed to verify a fix leads to `uncertain`, not a guessed fix. Specific reports of external testing can count as reported evidence under the policy below.

The terminal report gives each finding its own numbered block as `addressed`, `outstanding`, `uncertain`, or `not-actionable`, with explanations and evidence links. GitHub thread resolution is reported separately. A resolved thread or a reply claiming a fix is not proof that the code addresses the finding. The host checks comment coverage and evidence references before printing a verdict. Assessment of the findings remains the model's judgement.

One comment or review summary can contain multiple findings, so finding counts can exceed source counts. Counts include `not-actionable` items. See [How findings are stored](DATABASE.md#how-findings-are-stored) for the saved structure and source relationships.

The audit checks whether existing review findings have been addressed. It is not a general code review or proof that the PR is correct.

### Finding-first terminal output

The report shows the total findings and sources, followed by one block per finding. Each block repeats its source key, author and URL. Inline findings also show the source thread's resolution and outdated state. Outstanding and uncertain findings retain their `Awaiting` person and `Next step`.

For example, one review summary can produce 2 findings. This shortened report shows both separately:

```text
Findings: 2 across 1 source
1 addressed · 0 outstanding · 0 uncertain · 1 not-actionable

[1] addressed: External key policy remains a deployment prerequisite
    Source: review:303 · reviewer[bot]
    https://github.com/owner/repo/pull/42#pullrequestreview-303
    The author documented the external policy requirement. No key-policy fix or deployment verification is claimed.
    Evidence: https://github.com/owner/repo/pull/42

[2] not-actionable: Change overview and review boilerplate
    Source: review:303 · reviewer[bot]
    https://github.com/owner/repo/pull/42#pullrequestreview-303
    The remaining review summarizes the implementation without requesting another change.
    Evidence: https://github.com/owner/repo/pull/42#pullrequestreview-303
```

Findings appear in saved source order, then in the order within each source's assessment. Numbers are local to the printed report, not persistent finding IDs. Saved assessments use this format without a database migration or another model assessment. The compact GitHub verdict comment remains unchanged.

### What addressed means

`addressed` can mean a code fix, an adequate explanation, an explicit future-work deferral, specific reported testing or an author-reported external artifact change. A scope or trade-off decision can address a finding without implementing the requested change.

The auditor judges a reasoned reply alongside the finding, quoted context, discussion and available pinned code. A concise explanation can address a concern when the evidence supports why it does not apply or is acceptable. The author need not restate context, provide exhaustive detail, explicitly accept a failure or independently prove inaccessible details. Before declaring an explanation unsupported, the auditor inspects relevant available code or patches and identifies missing or contradictory evidence. Quoted prior review text is not itself a new human demand.

A check's failure and threshold alone do not establish a mandatory merge requirement or contradict a supported explanation. The auditor states what remains unverified and what still fails; it does not infer check enforcement when unknown. Bare dismissals, contradicted claims, unmet mandatory requirements and unresolved human objections remain outstanding. Verification rules for claimed code fixes and testing still apply.

An explicit author decision not to fix a finding because of effort, complexity, likelihood or scope can qualify. A concise reply can be enough when the original finding supplies the context. Risk acceptance is not risk elimination: the auditor does not require a new safeguard, quantified probability or code change merely because a known bug remains possible.

A bot's “blocking” label does not establish a mandatory requirement. Explicit project requirements and unresolved human demands for a fix remain blocking. The auditor reads the full discussion, including later replies that soften a demand or leave the decision to the author.

For example, a bot reports that a transcript can list previews that fail to seed. The author replies, “skipped, don't think this is worth the fixing effort”. If no explicit project requirement or unresolved human demand requires a fix, this counts as `addressed` by an author trade-off decision. The report must still state that the transcript can reference missing previews and no consistency fix was made.

An explicit author reply saying the finding will be addressed in future work counts as a scope decision. The thread can supply the context. No separate rationale, mitigation, deadline or follow-up link is required. A reviewer requesting a change does not itself prohibit deferral. An explicit requirement to fix in this PR or an unresolved human rejection of deferral remains blocking.

For example, a guide claims multi-region support that the current code lacks. The author replies, “will soon be true see #307”. This can count as `addressed` by deferral. The report must state that the guide still overstates current coverage and the multi-region fix is not implemented. The auditor does not need to inspect the linked follow-up to accept the deferral.

The auditor checks factual claims about explanations and claimed fixes against pinned code and discussion. A known bug or documentation inconsistency remaining does not contradict a promise to fix it later. A future fix is not a current fix.

For example, a setup PR for first-time users can explain that re-runs overwrite active configuration, preserve backups, and leave smart merging to follow-up work. If the code supports those claims and the scope rationale adequately addresses the concern, the finding can be `addressed` through explanation. This does not mean configuration now merges. The finding's reason must identify the explanation and describe the remaining limitation and deferred work.

A relevant authoritative documentation link from a human author or maintainer counts as an explanation when offered in response to a finding. The auditor does not require excerpts or mark the finding `uncertain` solely because it cannot inspect the link. It marks the finding `addressed` unless available evidence contradicts the explanation, an explicit requirement remains unmet, or a human objection remains unresolved. The report cites the reply and states that the documentation was not independently inspected; it does not claim runtime verification. Bare acknowledgements, unrelated links and re-review pings do not qualify.

Bare acknowledgements and dismissals without a rationale do not qualify. A contradicted claim about an explanation or current fix remains `outstanding`. So does an unmet mandatory requirement or a concern outside the explanation or deferral. For example, code showing that a failure can occur contradicts “this cannot happen”, but not “this is not worth fixing”. Insufficient evidence leads to `uncertain`. An adequate explanation does not establish reviewer agreement or GitHub thread resolution.

### Reported external changes

Pronto reads an author's or maintainer's reply alongside the finding it answers. If they confirm a discrete, non-code change to an external artifact Pronto cannot inspect, that confirmation can address the finding. The finding must identify the requested change. The reply need not repeat the target or provide independent proof.

Pronto marks only the matching finding `addressed`. It cites the reply and says it did not independently verify the external change. Contradictory evidence, an unmet explicit requirement or an unresolved human objection still blocks it. A generic “fixed” without an identifiable external change is not enough.

For example, “Confluence backlink is now correct” addresses a finding that identifies the stale backlink and its intended destination. It does not fix a separate, incorrect path in the PR description. Pronto checks accessible code and PR metadata against GitHub evidence. Reports of testing or deployment still need the specific outcomes described below.

### Reported testing and deployment evidence

The auditor accepts specific reports of external testing, deployment or operator verification in the PR description or human discussion. Reports must identify what was exercised, the relevant environment and implementation, and observed outcomes that address the finding. Run or log links strengthen a report but are not mandatory.

For example, a report can describe held-lock failure with rollout skipped, recovery and a successful deployment of the final implementation. Operator confirmation that diagnostics are visible and a region warning is gone can address those verification concerns.

The auditor checks consistency with available code and discussion. It does not mark a finding `uncertain` solely because it cannot open external results. When reported testing addresses a finding, the reason identifies that basis and states that the results were not independently inspected. The evidence cites the PR URL or the human comment or reply containing the report.

For testing, claims such as “fixed”, “tests passed” or “everything passed” do not establish what was exercised and observed. Contradictions remain `outstanding`; reports that do not establish the relevant outcome can remain `uncertain`. This policy does not replace code inspection for claimed fixes to accessible code.

Reported testing counts as `addressed` for approval eligibility. This relies on the author's or human commenter's account; it does not establish that Pronto checked CI.

## Optional GitHub comments and approvals

### Post a verdict comment

One-shot CLI audits post the verdict review by default. It is an approval when eligible, or a comment otherwise. Pass `--apply=false` to preview without publishing. The review shows the verdict, finding counts, and each outstanding or uncertain finding with who raised it, who acts next, what they need to do, and the original review link. Reasoning, evidence links and audit metadata sit in collapsed GitHub Markdown sections:

```sh
pronto https://github.com/owner/repo/pull/42
```

Example comment:

```markdown
## Review audit · Changes needed

4 addressed · 1 outstanding · 1 uncertain · 2 not-actionable

### Changes needed: Missing access check

Next step: Check the user's role before granting access.

[Original review finding](https://github.com/owner/repo/pull/42#discussion_r101)

### Needs verification: Undefined access policy

Next step: Confirm which roles should have access.

[Original review finding](https://github.com/owner/repo/pull/42#issuecomment-202)

<details>
<summary>Reasoning and evidence</summary>

### Changes needed: Missing access check

The current code still grants access without checking the user's role.

Evidence:
- https://github.com/owner/repo/blob/0123456789abcdef0123456789abcdef01234567/src/access.ts#L1-L3

### Needs verification: Undefined access policy

The discussion does not specify which roles should have access, so the intended behaviour cannot be verified.

Evidence:
- https://github.com/owner/repo/pull/42#issuecomment-202

</details>

<details>
<summary>Audit context</summary>

- PR: [owner/repo#42](https://github.com/owner/repo/pull/42)
- model used: `provider/model-id`
- estimated audit cost: est. US$0.02
- audited head: `0123456789abcdef0123456789abcdef01234567`
- evidence fetched: 2026-06-01T12:00:00.000Z to 2026-06-01T12:00:03.000Z
- inline threads: 3/5 resolved (0 unknown)
- other findings: 2 not actionable

Addressed includes code fixes and supported explanations or scope decisions, not necessarily the requested code change.

PR-level comments and review summaries have no thread-resolution state.

This audit checks review findings, not overall PR correctness.

</details>

<!-- pronto:review-audit -->
```

The headline is “Changes needed” when findings remain outstanding, or “Verification needed” when only uncertainty remains. With neither, it says “All actionable findings addressed” if there is at least one addressed finding, or “No actionable findings identified” otherwise.

Outstanding findings appear before uncertain findings. Their reasoning and evidence appear in the first collapsed section. When a database migration blocks approval, its explanation appears there under “Database migration assessment”. The visible approval-block line stays short. The section is omitted when there are no pending findings or migration explanations. Audit context remains available, including the model used, estimated cost of model and tool usage, audited head, fetch window, thread-resolution counts, non-actionable count and meaning of `addressed`. Cached assessments retain the model and cost of the original assessment. In the posted comment, only the person who acts next is written as `@login`, and only on the `Awaiting` line, so GitHub notifies them once. The next step is a short imperative saying what to do. The person who raised the finding is never tagged on that basis, bots (`[bot]` accounts and Copilot) are never mentioned, and the terminal report stays plain. Each shows `Raised by` (the comment author, taken from the evidence) and `Awaiting` (the person who must act next). The auditor chooses `Awaiting` from the thread order: the PR author when a reply is missing or does not do what was asked, or when a bot raised the finding; the reviewer who opened the thread when the author's reply hands a decision back. The login must appear in the PR evidence or be `unknown`, and a report without it is rejected. Saved assessments without a specific next step or `Awaiting` use a generic action and `unknown`. The terminal report retains explanations and evidence for all findings.

One-shot CLI audits publish the verdict review by default: a comment unless approval is eligible. Pass `--apply=false` to preview without publishing. `--apply` can appear before or after the target or CLI model argument, and you can combine it with `--force`. Your GitHub token needs permission to submit PR reviews.

`--apply` checks local records of [submitted audit reviews](GLOSSARY.md#language) in the repository's SQLite database. When the verdict body, review type and audited head match a recorded review, Pronto skips the write and prints its saved URL. Evidence-fetch times and trailing whitespace do not affect the match. This applies to cached assessments and forced refreshes. A preview followed by `--apply` still posts if no matching receipt exists. Changed verdict content or a different head can produce a new review.

A submission receipt is saved after GitHub acknowledges the review, or after remote reconciliation finds a previously attempted publication. Receipts are shared across working directories, CLI and serve, and GitHub accounts using the same state directory. Remote history is checked only for a saved attempted publication. Earlier reviews without a local receipt or pending intent, including reviews from another machine or state directory, do not prevent posting. Editing, deleting or dismissing a review on GitHub does not remove its local receipt. `--force` refreshes the assessment, not review submission history.

The review is a `COMMENT` review, or an `APPROVE` review when approval is selected and eligible (see [Approve clean audits](#approve-clean-audits)). A recorded comment review does not prevent a later approval review. A recorded approval prevents another matching approval, even after a later dismissal or request for changes on GitHub. The separate live `--skip-approved` check skips PRs already approved at their current head unless GitHub still requires a review; use `--skip-approved=false` to audit approved PRs regardless.

Reviews are pinned to the audited head commit. Pronto never edits or replaces an earlier audit review or comment. Audit reviews include a hidden marker on their final line. Pronto uses it to exclude its own output from the evidence it assesses, so it does not invalidate the cache. Audit comments posted by earlier versions as plain PR comments are left as they are. The former `--sticky` flag has been removed; Pronto rejects it as an unknown option.

With `--apply`, the durable publisher posts verdict reviews only after a complete, validated assessment. Skip-reason reviews need no assessment and always use `COMMENT`. A cache hit can post a review, such as for an assessment first run as a preview. The model remains read-only. Marked Pronto comments and reviews do not invalidate the evidence cache. Changes to other PR discussion still do.

Publication choices are saved for the specific admitted assessment and publication task, not applied to unrelated audits. A failed request retains the completed assessment and publication intent and exits 1. Reopening that repository, or starting serve mode, can finish the earlier authorised write even without a new `--apply`. A new invocation with `--apply=false` does not authorise another write. A crash or receipt-storage failure leaves the publication recoverable, subject to the reconciliation limits above.

### Approve clean audits

One-shot CLI audits select and submit an approval by default when eligible. You can make that intent explicit with `--apply --approve`:

```sh
pronto --apply --approve https://github.com/owner/repo/pull/42
```

`--approve` defaults to true for one-shot CLI and MCP audits, and false for webhook audits configured by `pronto serve`. Set it to false to select a comment review instead. `--apply=false` previews the selected action without submitting a review. Approval requires a PR classified as `not-migration`, with no `outstanding` or `uncertain` findings. Audits with only `not-actionable` findings, or no findings, also qualify if the PR is not a database migration. No `addressed` finding is required.

Pronto does not approve database-migration PRs by default. The model classifies the PR using its title, description, changed files and patches, inspecting pinned code as needed. Database schema or data migrations, backfills and database cutovers block approval by default, even when the PR also contains unrelated changes. Migration-framework maintenance, documentation or test fixtures alone do not count as a database migration.

The audit still runs and saves its assessment. With `--apply`, it posts the verdict as a `COMMENT` review unless a matching receipt exists in local history. The terminal report and comment explain why approval is blocked. Finding statuses and the audit verdict remain unchanged. Neither `--allow-uncertain` nor `--force` overrides this approval block.

Approval is also blocked if migration status is `uncertain`, or an older saved report has no migration classification. Use `--force` to request a fresh assessment when classification is missing. Completed assessments from the previous policy are refreshed automatically.

Add `--approve-migrations` to allow approval of database-migration PRs:

```sh
pronto --apply --approve --approve-migrations https://github.com/owner/repo/pull/42
```

`--approve-migrations` defaults to false for each new audit. A pending publication retains its saved choice. It bypasses the migration approval block, including uncertain or missing migration classifications. Approval selection and publication must still be enabled (`--approve` and `--apply` true); both default to true for one-shot CLI and MCP audits. Outstanding findings always prevent approval. Uncertain findings still require `--allow-uncertain`.

The model always saves a migration classification. This flag only changes approval eligibility, not the classification, findings or cache. A cache hit uses the saved findings with the current approval options. With `--apply`, it posts only if the resulting verdict body, review type and head do not match a local submission receipt.

Supported explanations, scope decisions, explicit future-work deferrals and specific reported testing can count as `addressed`. Approval does not imply every requested code change was implemented or CI was independently checked. A skipped approval is not an operational failure.

Add `--allow-uncertain` to permit approval with uncertain findings, provided there are no outstanding findings:

```sh
pronto --apply --approve --allow-uncertain https://github.com/owner/repo/pull/42
```

`--allow-uncertain` defaults to false for each new audit. A pending publication retains its saved choice. Approval selection and publication must still be enabled (`--approve` and `--apply` true); both default to true for one-shot CLI and MCP audits. Audits with only uncertain findings can qualify. Audits with no actionable findings qualify without this flag. The migration approval block still applies unless you add `--approve-migrations`. The flag does not change finding statuses or the report: uncertain findings remain visible under “Verification needed”.

With `--apply`, the host submits the approval after a complete, validated assessment, including a cache hit. It rechecks the PR's head and base SHAs before approving. If either differs from the saved snapshot, it reruns the assessment with current evidence before publishing. The review is pinned to the audited head SHA. Its body is the verdict comment, so the verdict and the approval appear as one review rather than a comment plus a body-less approval. Approval assesses the supplied review findings, not the PR's overall correctness or CI status.

With `--apply --approve`, the host decides eligibility first. An eligible audit selects one `APPROVE` review carrying the verdict. Otherwise it selects a `COMMENT` review, and the terminal explains why approval was skipped. Either review is posted only if no matching receipt exists in local history. Your GitHub token needs permission to submit PR reviews. GitHub does not allow authors to approve their own PRs.

The approval choice is saved for that publication task and any reassessment needed because its commits changed, not applied to unrelated audits. Other approval errors exit 1 but retain the completed assessment and pending publication. Because the verdict is the approval review's body, a rejected approval does not fall back to a separate comment. A head or base change prevents publishing the stale approval. GitHub rejects approval of your own PR, for example. An explicit new audit with `--approve=false` can request a `COMMENT` review instead; it does not revoke an earlier pending approval. Check the PR after ambiguous network failures.

### Preview comments and approvals

To preview a one-shot CLI audit without writing to GitHub, pass `--apply=false`. It shows the exact comment body and planned action. Approval selection remains enabled by default; pass `--approve=false` as well to preview a comment-only action:

```sh
pronto --apply=false https://github.com/owner/repo/pull/42
```

The normal report is followed by a labelled comment preview and the planned actions. The preview checks local review submission history and says when posting would be skipped. It creates no publication task or submission receipt and makes no GitHub duplicate lookup for the preview. Opening a repository can still recover an earlier explicitly authorised publication. For an addressed verdict with no recorded approval, the action preview looks like this:

```text
[audit:dry-run] Comment would be posted with the approval review.
[audit:dry-run] PR would be approved at 0123456789abcdef0123456789abcdef01234567
```

Database migrations and uncertain or missing migration classifications skip approval unless you add `--approve-migrations`. Outstanding findings also skip approval. Uncertain findings skip approval unless you add `--allow-uncertain`. Audits with no actionable findings otherwise qualify for approval. An eligible approval still checks the current head and base SHAs; changed commits stop the preview with an error.

To submit the selected actions, leave `--apply` at its default or set `--apply=true`:

```sh
pronto --apply --approve https://github.com/owner/repo/pull/42
```

`--apply` defaults to true for one-shot CLI and MCP audits, and false for webhook audits configured by `pronto serve`. A true value authorises publication unless a matching review is recorded locally; with `--approve` true, the review is an approval if eligible. Set `--apply=false` to prevent a new GitHub write. A previously authorised publication can still finish during recovery, using its saved choices.

With no action flags, a one-shot CLI audit publishes its verdict review and approves when eligible. Pass `--apply=false` to preview; previews do not test GitHub write permissions or reviewer restrictions. The former `--dry-run` flag has been removed.

The audit otherwise runs normally: it fetches evidence, may call the model, saves its assessment and uses the cache. Dry-run mode prevents new publication requests, not local storage writes or model requests. It does not revoke earlier authorised publications. You can combine previews with `--force` to reassess fresh evidence.

## Assessment caching and restart

A normal invocation follows this flow:

```text
Open Durable storage
          ↓
Unfinished audit?
    ├─ yes → Resume its saved snapshot and submission
    └─ no  → Fetch current evidence and compute fingerprint
                         ↓
                 Match latest successful assessment?
                   ├─ yes → Record recheck and print saved report
                   └─ no  → Save new snapshot and conversation
                                      ↓
                              Run the agent and validate assessment
                                      ↓
                              Commit completion and cache publication
                                      ↓
                              Print report
```

Each fresh assessment attempt runs in its own agent conversation. An invocation does not always start a new conversation. Pronto first resumes an unfinished attempt or reuses the latest successful assessment if the evidence and policy match. A first run, a cache miss, `--force`, or recovery that schedules a fresh attempt creates a new conversation. Changed comments or comment metadata can cause a cache miss even if the head SHA is unchanged.

`--force`, or a saved restart intent, overrides this flow. It cancels any unfinished attempt, fetches fresh evidence and skips cache lookup.

After interruption, select the same PR again using the same state directory to resume its saved snapshot and model. A batch can resume several PRs independently. If an older unfinished snapshot contains marked Pronto output, resuming stops before model execution. Use `--force` to start with fresh, filtered evidence. Historical snapshots and transcripts remain unchanged.

After completion, the auditor fetches current evidence and compares it with the latest successful assessment. It reuses that assessment when the evidence and assessment policy match. A cache hit makes no model requests. With `--apply`, it still posts a new verdict comment. The terminal shows when the assessment was saved and when the evidence was rechecked.

Before refreshing an existing audit, Pronto prints the reasons in the terminal. These identify changed PR fields, added or removed comment keys, changed comment fields, and changed file paths. Comment changes include metadata such as timestamps, replies and thread state, even when the body is unchanged. For example:

```text
[audit] Refreshing audit 2; reasons:
[audit]   - comment:6029796791 changed (updatedAt)
[audit]   - comment:6029929136 removed
[audit]   - comment:6031034805 added
```

Pronto also reports policy changes, `--force`, saved restart intent, and missing or unusable cache state. Policy changes cover the model, inference settings, instructions and tools; the saved policy hash does not identify which changed. Output shows up to 10 reasons and counts any remaining changes. It does not print comment bodies or patches in these diagnostics. First-time audits and cache hits do not print refresh reasons. These messages do not change cache eligibility or add model requests.

The fingerprint includes:

- head and base SHAs and repository identities
- comment, reply and review text, metadata and thread state
- PR title, description, changed files and patches
- model ID, API, endpoint, token limits and sampling settings
- auditor version, thinking level, prompts and tool schemas

Snapshot IDs, fetch times and collection order do not affect the fingerprint. Matching assessments do not expire. Only the latest successful assessment is eligible for reuse, although older conversations remain stored. Success means a complete, validated report, even if findings remain outstanding or uncertain. Failed attempts do not replace the cache.

To request a new assessment, use `--force`:

```sh
pronto --force https://github.com/owner/repo/pull/42
```

The flag can appear before or after the URL or CLI model argument. It bypasses the cache. If an audit is unfinished, it cancels that attempt and starts again with fresh evidence. The controller saves its restart intent and selected model before cancelling or fetching. Once saved, they survive interruption before the new snapshot is admitted. Once that snapshot is saved, a normal invocation resumes the new attempt. Repeating `--force` deliberately restarts again.

Use `--force` after a temporary evidence-access failure, when revisiting a time-sensitive finding, or when a model alias changes behind its ID.

Cache pointers, fingerprints and recheck receipts live in Durable storage. Each assessment has a durable controller task that submits the saved evidence and publishes its result. Controller completion and cache publication share one transaction. They do not depend on the original caller still waiting. If the process dies before printing a completed report, the next invocation can reuse it after checking the evidence. Terminal output is not exactly-once delivery.

Each PR has its own controller document in the repository database. Old per-PR databases in `audits/` remain untouched and are not imported. Their history, caches and unfinished audits do not participate in the new storage model. If an unfinished audit resumes under a changed assessment policy, it can finish but cannot publish a mixed-policy cache entry. A successful but uncacheable assessment clears the cache slot rather than falling back to an older success. When changing tool behaviour, validation rules or dependency defaults, bump `AUDITOR_VERSION` in `src/audit/assessment.ts`. Prompt and tool-schema changes invalidate the cache automatically.

Within one shared auditor, Pronto rejects overlapping requests for the same PR but permits requests for other PRs. Across processes, the entire repository database has one owner.

Opening a repository restores Durable task state, but model requests and remote file reads remain paused for unselected PRs. Selecting a PR admits its conversation after live merge-status and label checks. Skipped PRs retain their saved work. Deferred-provider polling follows the same rule and resumes the saved remote job instead of submitting another. PRs already admitted in a running process continue if their caller stops waiting.

The one-shot CLI exits 0 when it produces a complete report, even if findings remain outstanding. Operational failures or an incomplete assessment exit 1. The report is not a CI pass/fail signal.

## Credentials and audit storage

The auditor reuses Pi's `ModelRuntime` for credentials, OAuth refresh, and custom models. It reads the normal `~/.pi/agent` directory, or the directory set by `PI_CODING_AGENT_DIR`. It does not copy tokens into this repo. Pi extensions, skills, MCP servers, and its full system prompt are not loaded.

`agent-reviews` 1.1.0 is a pinned npm dependency, imported directly; its CLI is not launched. Its authentication helper may invoke `gh`. Pronto pins `undici` 8.10.2 directly so HTTP(S) proxy requests stay asynchronous rather than depending on a transitive installation. The proxy helper can fall back to `curl` if proxy setup fails. `GITHUB_API_URL` and `GITHUB_GRAPHQL_URL` support enterprise and API-compatible endpoints.

Pronto stores databases outside your working directory. It chooses the state directory in this order:

1. `PRONTO_STATE_DIR`, if set to a non-empty absolute path.
2. `$XDG_STATE_HOME/pronto`, if `XDG_STATE_HOME` is a non-empty absolute path.
3. `~/.local/state/pronto`.

An empty override uses the next option. A relative `PRONTO_STATE_DIR` is rejected; a relative `XDG_STATE_HOME` is ignored. Pi credentials stay in their existing location.

For a custom installation or isolated test run, set:

```sh
export PRONTO_STATE_DIR="$HOME/pronto-state"
```

The state directory contains:

```text
pronto/
├── repos/
│   ├── <github-host>/
│   │   └── <owner>~<repo>.sqlite
│   └── <old-repo-hash>.sqlite  # earlier hash-named databases, if present
├── audits/                      # old per-PR databases, if present
│   └── <target-hash>.sqlite
└── chats/
    └── <cwd-hash>.sqlite
```

Each repository has one audit database, written by the CLI and serve mode and read by chat across working directories. Its path uses the lower-case GitHub hostname as a directory and the lower-case base-repository owner and name separated by `~`, not the PR number or fork head repository. The hostname is percent-encoded for use as a path component. Each PR has a separate controller document keyed by its PR number. Each assessment attempt still has an independent conversation. Chat databases are separate, keyed by the canonical absolute working directory; symlink aliases share a chat, while different worktrees do not. Chat database filenames use the first 20 hexadecimal characters of a SHA-256 hash.

No separate JSON or Markdown report file is written. Evidence is saved in a Durable document and as a submitted conversation input. Remote file reads become tool results. The structured assessment is also retained in the session.

Each database has a separate `<filename>.lock` file. Pronto holds an exclusive SQLite lock there until the harness closes. The operating system releases ownership after a crash, so restarts need no stale-lock cleanup. Lock files remain on disk; do not delete them while Pronto is running. One process owns each repository database, including a running [`pronto serve`](#serve-mode). PRs within it run concurrently through one harness; a second process targeting any PR in that repo is rejected. Different repository databases can be used by different processes.

Private review text and code are sent to your selected model provider and saved locally. New state directories use permissions `0700`; new database files use `0600`. Keep the state directory private and out of version control. SQLite protects against process crashes, but the newest commits can be lost on power failure.

See [Audit database contents](DATABASE.md#audit-database-contents) for the saved evidence, reports, execution state and read-only inspection commands.

Earlier hash-named repository databases in the root of `repos/`, old per-PR databases in `audits/`, and directory-local `.pi-durable/` databases are left untouched and are not imported. The first audit using the readable repository name starts a fresh database; old databases remain on disk as historical records. Only the configured state directory supplies history and recovery state. If no database exists there, Pronto starts a new session. Keep any old `.pi-durable/` directory out of version control.

## Optional audit discussion chat

The plain terminal chat in [`src/cli/agent.ts`](src/cli/agent.ts) discusses existing Pronto audits. It does not run audits or change their verdicts.

Start it after installing dependencies and logging in to Pi:

```sh
make chat
# or: npm start
```

Ask a question with a PR URL, then continue the conversation:

```text
you> Why is https://github.com/owner/repo/pull/42 still outstanding?
you> What did the author say about these findings?
you> Was this addressed by code, an explanation or reported testing?
you> Does the cited evidence support the auditor's reasoning?
you> What would satisfy the rubric?
you> What truthful explanation could address the concern?
```

The chat reads the saved assessment alongside original comments, replies, patches, code excerpts and audit instructions. It separates the auditor's recorded conclusion from its own analysis. Discussion does not mark findings addressed, rewrite the assessment or guarantee a changed verdict.

The selected attempt stays the same across follow-up questions and restarts, even if another audit finishes meanwhile. Ask explicitly to switch to the latest attempt or a particular audit ID. The chat identifies failed or incomplete attempts rather than silently falling back to an older successful assessment.

The chat uses your saved Pi default model, or the first available model if there is no usable default. Choose another model with:

```sh
npm start -- provider/model-id
```

A model argument also changes the model of an existing conversation. Answers stream as plain text; tool calls show their name and PR URL or file path. Enter `/help` for examples or `/quit` to exit.

### Chat tools and safety

The model has 2 tools:

| Tool | Reads |
| --- | --- |
| `read_audit` | Saved audits and skipped attempts: findings with original sources, discussion, patches, original instructions, successful code excerpts and skip history |
| `read_github_file` | Additional numbered code lines at the selected audit's pinned head or base commit, with citable URLs |

`read_audit` initially selects the latest saved attempt for a PR, whether it is an assessment or a skip. Terminal chat keeps an existing selection when selector arguments are omitted. `attemptId` with `prUrl` explicitly selects any saved attempt; `latest=true` explicitly switches to the latest. The `attempts` section lists saved skip history only, with each record's canonical opaque `attemptId`. Sections use character offsets and return at most 16,000 characters per call, with `nextOffset` for continuation. Long replies are not silently dropped. Assessment tools also accept the explicit `auditRef` returned by `read_audit`; remote MCP clients must retain and pass it because connections have no remembered selection. A skip has no `auditRef` or code evidence to inspect.

Audit retrieval uses a separate read-only SQLite connection. It can read while a CLI or server process owns the repository database. It cannot resume assessments, recover pending publications, migrate databases or create an audit when none exists.

Additional code reads are labelled as new inspection, not evidence the original auditor necessarily saw. Missing evidence or original instructions remain explicit limitations. The conversation reflects the saved snapshot, not current GitHub comments, thread resolution, approvals or mergeability.

There are no local filesystem, shell, coding or GitHub mutation tools. Pi skills, MCP servers and its full coding prompt are not loaded. The former `/audit` command is no longer supported: use `pronto <PR URL>` in a separate terminal to run an audit.

### Chat persistence and recovery

Discussion history, selected model and selected audit are saved in one conversation per canonical working directory in `<state-directory>/chats/<cwd-hash>.sqlite`. Audit records remain separate in `<state-directory>/repos/`.

Ctrl+C or SIGTERM saves unfinished discussion for restart. The next launch resumes it before accepting another question. Both tools are read-only and replay-safe. Existing chat histories are retained, but coding instructions and tool filters are replaced before recovery.

Pronto rejects a second chat process for the same working directory and state directory. To start a fresh discussion, stop the chat and move or delete its chat database and SQLite sidecars (`-wal` and `-shm`). Keep the repository databases to retain audits. Chat history contains your questions and retrieved evidence, so keep it private.

### Use another agent over MCP

`pronto serve --mcp --mcp-public-url https://audits.example.com/mcp` exposes audit tools and the canonical discussion skill on the webhook listener. It adds no model runtime or conversation store. The process keeps its usual serve credentials and startup recovery. The MCP token grants both audit reads and execution; `run_audit` publishes reviews by default. MCP supports `2026-07-28` only. Terminate HTTPS at a reverse proxy and keep the HTTP listener private. MCP is disabled without the flag and cannot be combined with experimental replicated state.

See [MCP setup and client requirements](MCP.md), including Caddy configuration, native skill loading and a runnable latest-SDK client. The token shares all readable audits and can run audits using the server's credentials; it is not a per-PR permission. The external agent owns its conversation history and selected audit reference.

## Development checks

```sh
npm run check
npm test
```

The tests use temporary state directories, simulated model providers and local GitHub endpoints. They do not contact a real provider or GitHub.

Audit tests cover source-backed CLI installation, evidence pagination, pinned fork code, report validation, citations, previews, approval safeguards, publication recovery, caching and concurrent batches. Serve tests cover verified webhook admission, queueing, process recovery and duplicate prevention.

Chat tests exercise real audit-reading tools against assessments created by the CLI. They cover original replies and code citations, bounded long-source retrieval, selected attempts across restarts and newer audits, missing evidence, blocked coding tools, and read-only inspection of interrupted assessments and pending publications while a writer owns the database. Storage tests cover path selection, private permissions, process locks and separate discussion history.

MCP tests exercise the latest SDK client and native skill verification over real HTTP. They cover authentication and protocol rejection, origin and Host validation, body limits, explicit references and read-only inspection. Combined serve tests cover audit execution, publication safeguards, shared concurrency and recovery.

Supplied model responses test retrieval, rendering, validation and action rules. They do not prove that a real model judges every explanation correctly.

Pi Durable is experimental. Pi packages are pinned to 1.5.0, with `package-lock.json` included alongside the code.

## References

- [Pi Durable introduction](https://earendil.com/posts/pi-durable)
- [Pi Durable README](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md)
