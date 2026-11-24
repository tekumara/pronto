import { compileExclusions } from "../audit/exclusions.ts";
import { parseReviewTarget } from "../github/reviews.ts";

export const AUDIT_CLI_USAGE = "Usage: pronto [--skip <label>]... [--skip-drafts[=true|false]] [--skip-approved[=true|false]] [--report-skips] [--exclude <path>]... [--force] [--approve[=true|false]] [--allow-uncertain] [--approve-migrations] [--apply[=true|false]] [<number> | <branch> | <owner/repo#number> | <GitHub PR URL> | --pr <target>...] [provider/model-id]";

export const SERVE_USAGE = "Usage: pronto serve [--port <n>] [--host <address>] [--concurrency <n>] [--webhook-path <path>] [--verbose] [--audit-on-ready] [--audit-on-ready-exclude <owner/repo>]... [--require-review-from <login>]... [--replicated-state] [--mcp --mcp-public-url <https-url-or-http-loopback-url> [--mcp-allow-origin <https-origin>]...] [--skip <label>]... [--skip-drafts[=true|false]] [--skip-approved[=true|false]] [--report-skips] [--exclude <path>]... [--approve[=true|false]] [--allow-uncertain] [--approve-migrations] [--apply[=true|false]] [provider/model-id]";

export function parseAuditOptions(args: string[], source: "cli" | "serve") {
  const usage = source === "cli" ? AUDIT_CLI_USAGE : SERVE_USAGE;
  // These flags accept optional explicit values so preview and approval selection remain configurable.
  const booleanFlags = ["--skip-drafts", "--skip-approved", "--approve", "--apply"];
  const flags = ["--force", ...booleanFlags, "--report-skips", "--allow-uncertain", "--approve-migrations"];
  const supplied = new Set<string>();
  const positional: string[] = [];
  const targets: string[] = [];
  const skipLabels: string[] = [];
  const exclude: string[] = [];
  const booleans: Record<string, boolean> = {
    "--skip-drafts": true, "--skip-approved": true,
    "--approve": source === "cli", "--apply": source === "cli",
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("-")) { positional.push(arg); continue; }
    if (source === "serve" && (arg === "--force" || arg === "--pr" || arg.startsWith("--pr="))) {
      const flag = arg === "--force" ? arg : "--pr";
      throw new Error(`${flag} is not supported by pronto serve: ${flag === "--force"
        ? "it would bypass the assessment cache on every delivery"
        : "serve audits the PRs that GitHub reports"}\n${usage}`);
    }
    if (arg === "--pr" || arg.startsWith("--pr=")) {
      const target = arg === "--pr" ? args[++i] : arg.slice("--pr=".length);
      if (!target?.trim() || target.startsWith("-")) throw new Error(`--pr requires a non-empty target\n${usage}`);
      targets.push(target);
      continue;
    }
    if (arg === "--skip" || arg.startsWith("--skip=")) {
      const label = arg === "--skip" ? args[++i] : arg.slice("--skip=".length);
      if (!label?.trim() || (arg === "--skip" && label.startsWith("-"))) {
        throw new Error(`--skip requires a non-empty label\n${usage}`);
      }
      skipLabels.push(label);
      continue;
    }
    if (arg === "--exclude" || arg.startsWith("--exclude=")) {
      const path = arg === "--exclude" ? args[++i] : arg.slice("--exclude=".length);
      if (!path?.trim() || (arg === "--exclude" && path.startsWith("-"))) {
        throw new Error(`--exclude requires a non-empty path\n${usage}`);
      }
      try { compileExclusions([path]); } catch (error) {
        throw new Error(`${(error as Error).message}\n${usage}`, { cause: error });
      }
      exclude.push(path);
      continue;
    }
    const flag = booleanFlags.find((name) => arg.startsWith(`${name}=`)) ?? arg;
    if (!flags.includes(flag)) throw new Error(`Unknown audit option: ${arg}\n${usage}`);
    if (supplied.has(flag)) throw new Error(`${flag} can be supplied only once\n${usage}`);
    supplied.add(flag);
    if (booleanFlags.includes(flag)) {
      const value = arg.startsWith(`${flag}=`) ? arg.slice(flag.length + 1)
        : ["true", "false"].includes(args[i + 1]) ? args[++i] : "true";
      if (value !== "true" && value !== "false") throw new Error(`${flag} must be true or false\n${usage}`);
      booleans[flag] = value === "true";
    }
  }
  if (targets.length ? positional.length > (source === "cli" ? 1 : 0)
    : positional.length > (source === "cli" ? 2 : 1)) throw new Error(usage);
  // Serve takes no targets, so its one positional argument is the model.
  const selectors = source === "serve" ? [] : targets.length ? targets : [positional[0] ?? ""];
  const requested = targets.length || source === "serve" ? positional[0] : positional[1];
  if ((targets.length || source === "serve") && requested && (requested.includes("://") || !requested.includes("/"))) {
    throw new Error(`${source === "serve" ? "pronto serve takes no PR targets" : "Use --pr for every target in a batch"}; the only positional argument is provider/model-id\n${usage}`);
  }
  // Validate every explicit URL before credentials, storage or network access.
  for (const selector of selectors) if (selector.includes("://")) parseReviewTarget(selector);
  return { selectors, requested, skipLabels, skipDrafts: booleans["--skip-drafts"], skipApproved: booleans["--skip-approved"], reportSkips: supplied.has("--report-skips"), exclude, force: supplied.has("--force"),
    approve: booleans["--approve"], allowUncertain: supplied.has("--allow-uncertain"),
    approveMigrations: supplied.has("--approve-migrations"), apply: booleans["--apply"] };
}
