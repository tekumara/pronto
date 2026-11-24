import { parseAuditOptions, SERVE_USAGE } from "./audit-options.ts";
import type { ProntoConfig, ServeCliConfig } from "./config.ts";
import { DEFAULT_WEBHOOK_PATH } from "../server/serve.ts";

export const DEFAULT_PORT = 8080;
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_CONCURRENCY = 4;

const valueFlags = ["--port", "--host", "--concurrency", "--webhook-path", "--mcp-public-url", "--mcp-allow-origin", "--require-review-from", "--audit-on-ready-exclude"];
const booleanFlags = ["--replicated-state", "--mcp", "--verbose", "--audit-on-ready"];

/** Serve-only flags, then the audit flags that apply to every audit the server runs. */
export function parseServeOptions(args: string[], config: ProntoConfig = {}) {
  const server: ServeCliConfig = config.serve ?? {};
  const values = new Map<string, string>();
  const supplied = new Set<string>();
  const cliRequiredReviewers: string[] = [];
  const cliAuditOnReadyExcludeRepos: string[] = [];
  const cliAllowedOrigins: string[] = [];
  const rest: string[] = [];
  let verbose = server.verbose ?? false;
  let replicatedState = server.replicated_state ?? false;
  let mcpEnabled = server.mcp ?? false;
  let auditOnReady = server.audit_on_ready ?? false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const booleanFlag = booleanFlags.find((name) => arg === name || arg.startsWith(`${name}=`));
    if (booleanFlag) {
      if (supplied.has(booleanFlag)) throw new Error(`${booleanFlag} can be supplied only once\n${SERVE_USAGE}`);
      supplied.add(booleanFlag);
      const value = arg.startsWith(`${booleanFlag}=`) ? arg.slice(booleanFlag.length + 1) : "true";
      if (value !== "true" && value !== "false") throw new Error(`${booleanFlag} must be true or false\n${SERVE_USAGE}`);
      if (booleanFlag === "--verbose") verbose = value === "true";
      else if (booleanFlag === "--replicated-state") replicatedState = value === "true";
      else if (booleanFlag === "--mcp") mcpEnabled = value === "true";
      else auditOnReady = value === "true";
      continue;
    }
    const flag = valueFlags.find((name) => arg === name || arg.startsWith(`${name}=`));
    if (!flag) { rest.push(arg); continue; }
    const value = arg === flag ? args[++i] : arg.slice(flag.length + 1);
    if (!value?.trim() || (arg === flag && value.startsWith("-"))) throw new Error(`${flag} requires a value\n${SERVE_USAGE}`);
    if (flag === "--mcp-allow-origin") cliAllowedOrigins.push(value);
    else if (flag === "--audit-on-ready-exclude") {
      if (!/^[\w-]+\/[\w.-]+$/.test(value) || value.split("/").some((part) => part === "." || part === "..")) {
        throw new Error(`--audit-on-ready-exclude must be an owner/repo name\n${SERVE_USAGE}`);
      }
      if (!cliAuditOnReadyExcludeRepos.some((repo) => repo.toLowerCase() === value.toLowerCase())) cliAuditOnReadyExcludeRepos.push(value);
    } else if (flag === "--require-review-from") {
      if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\[bot\])?$/.test(value)) {
        throw new Error(`--require-review-from must be a GitHub login\n${SERVE_USAGE}`);
      }
      if (!cliRequiredReviewers.some((login) => login.toLowerCase() === value.toLowerCase())) cliRequiredReviewers.push(value);
    } else {
      if (values.has(flag)) throw new Error(`${flag} can be supplied only once\n${SERVE_USAGE}`);
      values.set(flag, value);
    }
  }
  const integer = (flag: string, fallback: number, min: number, max: number, description: string) => {
    const value = values.get(flag);
    if (value === undefined) {
      if (!Number.isSafeInteger(fallback) || fallback < min || fallback > max) {
        throw new Error(`Configured ${flag.slice(2).replaceAll("-", "_")} must be ${description}\n${SERVE_USAGE}`);
      }
      return fallback;
    }
    if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) throw new Error(`${flag} must be ${description}\n${SERVE_USAGE}`);
    return Number(value);
  };
  const port = integer("--port", server.port ?? DEFAULT_PORT, 0, 65535, "an integer from 0 to 65535");
  const concurrency = integer("--concurrency", server.concurrency ?? DEFAULT_CONCURRENCY, 1, Number.MAX_SAFE_INTEGER, "a positive integer");
  const path = values.get("--webhook-path") ?? server.webhook_path ?? DEFAULT_WEBHOOK_PATH;
  if (!/^\/[^\s?#]*$/.test(path) || path === "/healthz" || path === "/readyz") {
    throw new Error(`--webhook-path must start with / and cannot contain spaces, ? or #, and /healthz is reserved for health checks (/readyz is also reserved)\n${SERVE_USAGE}`);
  }
  const host = values.get("--host") ?? server.host ?? DEFAULT_HOST;
  const mcpExplicitlyDisabled = supplied.has("--mcp") && !mcpEnabled;
  const auditOnReadyExplicitlyDisabled = supplied.has("--audit-on-ready") && !auditOnReady;
  const publicUrl = values.get("--mcp-public-url") ?? (mcpExplicitlyDisabled ? undefined : server.mcp_public_url);
  const allowedOrigins = cliAllowedOrigins.length ? cliAllowedOrigins
    : mcpExplicitlyDisabled ? [] : server.mcp_allow_origins ?? [];
  const configuredMcpOptions = !!server.mcp_public_url || !!server.mcp_allow_origins?.length;
  if (!mcpEnabled && (values.has("--mcp-public-url") || cliAllowedOrigins.length || (configuredMcpOptions && !mcpExplicitlyDisabled))) {
    throw new Error(`MCP options require --mcp\n${SERVE_USAGE}`);
  }
  if (mcpEnabled && !publicUrl) throw new Error(`--mcp requires --mcp-public-url <https-url-or-http-loopback-url>\n${SERVE_USAGE}`);
  if (mcpEnabled && replicatedState) throw new Error(`--mcp is not yet supported with --replicated-state: MCP needs the active owner's term-isolated audit source\n${SERVE_USAGE}`);
  const mcp = mcpEnabled ? { publicUrl: publicUrl!, allowedOrigins } : undefined;
  if (mcp) {
    let endpoint: URL;
    try { endpoint = new URL(mcp.publicUrl); }
    catch { throw new Error(`--mcp-public-url must be an absolute URL\n${SERVE_USAGE}`); }
    if ([path, "/healthz", "/readyz"].includes(endpoint.pathname)) throw new Error(`The MCP path must differ from the webhook, health and readiness paths\n${SERVE_USAGE}`);
  }

  const requiredReviewers = cliRequiredReviewers.length ? cliRequiredReviewers : server.require_review_from ?? [];
  const auditOnReadyExcludeRepos = cliAuditOnReadyExcludeRepos.length ? cliAuditOnReadyExcludeRepos
    : auditOnReadyExplicitlyDisabled ? [] : server.audit_on_ready_exclude ?? [];
  const uniqueCaseInsensitive = (values: string[]) => values.filter((value, index) =>
    values.findIndex((candidate) => candidate.toLowerCase() === value.toLowerCase()) === index);
  for (const login of requiredReviewers) {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\[bot\])?$/.test(login)) {
      throw new Error(`Configured serve.require_review_from must contain valid GitHub logins\n${SERVE_USAGE}`);
    }
  }
  for (const repo of auditOnReadyExcludeRepos) {
    if (!/^[\w-]+\/[\w.-]+$/.test(repo) || repo.split("/").some((part) => part === "." || part === "..")) {
      throw new Error(`Configured serve.audit_on_ready_exclude must contain owner/repo names\n${SERVE_USAGE}`);
    }
  }
  const distinctReviewers = uniqueCaseInsensitive(requiredReviewers);
  const distinctExcludedRepos = uniqueCaseInsensitive(auditOnReadyExcludeRepos);
  if (distinctExcludedRepos.length && !auditOnReady) {
    throw new Error(`--audit-on-ready-exclude requires --audit-on-ready\n${SERVE_USAGE}`);
  }
  const audit = parseAuditOptions(rest, "serve", config.audit);
  return { ...audit, port, host, concurrency, path, verbose, replicatedState, mcp,
    auditOnReady, auditOnReadyExcludeRepos: distinctExcludedRepos, requiredReviewers: distinctReviewers };
}
