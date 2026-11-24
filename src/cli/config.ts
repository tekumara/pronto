import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parse } from "smol-toml";

export type AuditCliConfig = {
  model?: string;
  skip_labels?: string[];
  skip_drafts?: boolean;
  skip_approved?: boolean;
  report_skips?: boolean;
  exclude?: string[];
  approve?: boolean;
  allow_uncertain?: boolean;
  approve_migrations?: boolean;
  apply?: boolean;
};

export type ServeCliConfig = {
  port?: number;
  host?: string;
  concurrency?: number;
  webhook_path?: string;
  verbose?: boolean;
  replicated_state?: boolean;
  mcp?: boolean;
  mcp_public_url?: string;
  mcp_allow_origins?: string[];
  audit_on_ready?: boolean;
  audit_on_ready_exclude?: string[];
  require_review_from?: string[];
};

export type ProntoConfig = {
  audit?: AuditCliConfig;
  serve?: ServeCliConfig;
};

const auditKeys = new Set([
  "model", "skip_labels", "skip_drafts", "skip_approved", "report_skips", "exclude", "approve",
  "allow_uncertain", "approve_migrations", "apply",
]);
const serveKeys = new Set([
  "port", "host", "concurrency", "webhook_path", "verbose", "replicated_state", "mcp", "mcp_public_url",
  "mcp_allow_origins", "audit_on_ready", "audit_on_ready_exclude", "require_review_from",
]);

/** User configuration follows XDG_CONFIG_HOME, falling back to ~/.config when it is absent or relative. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME;
  const configHome = xdg && isAbsolute(xdg) ? xdg : join(env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir(), ".config");
  return join(configHome, "pronto", "config.toml");
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path} must be a TOML table`);
  }
  return value as Record<string, unknown>;
}

function checkKeys(table: Record<string, unknown>, allowed: Set<string>, path: string): void {
  for (const key of Object.keys(table)) {
    if (!allowed.has(key)) throw new Error(`${path}.${key} is not a supported Pronto config key`);
  }
}

function readSection<T>(root: Record<string, unknown>, name: string, keys: Set<string>, validate: (value: unknown, key: string) => unknown): T | undefined {
  const value = root[name];
  if (value === undefined) return undefined;
  const table = object(value, `[${name}]`);
  checkKeys(table, keys, name);
  const section: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(table)) section[key] = validate(field, `${name}.${key}`);
  return section as T;
}

function validateValue(value: unknown, key: string): unknown {
  const field = key.slice(key.lastIndexOf(".") + 1);
  if (["skip_labels", "exclude", "mcp_allow_origins", "audit_on_ready_exclude", "require_review_from"].includes(field)) {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
      throw new Error(`${key} must be an array of strings`);
    }
    return value;
  }
  if (["skip_drafts", "skip_approved", "report_skips", "approve", "allow_uncertain", "approve_migrations", "apply",
    "verbose", "replicated_state", "mcp", "audit_on_ready"].includes(field)) {
    if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
    return value;
  }
  if (["port", "concurrency"].includes(field)) {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error(`${key} must be an integer`);
    return value;
  }
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} must be a non-empty string`);
  return value;
}

/** Read and type-check the optional user TOML file. Command-specific option validation happens after CLI merging. */
export async function loadProntoConfig(env: NodeJS.ProcessEnv = process.env): Promise<ProntoConfig> {
  const path = configPath(env);
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Cannot read Pronto config at ${path}: ${(error as Error).message}`, { cause: error });
  }

  try {
    const root = object(parse(source), "config");
    checkKeys(root, new Set(["audit", "serve"]), "config");
    return {
      audit: readSection<AuditCliConfig>(root, "audit", auditKeys, validateValue),
      serve: readSection<ServeCliConfig>(root, "serve", serveKeys, validateValue),
    };
  } catch (error) {
    throw new Error(`Invalid Pronto config at ${path}: ${(error as Error).message}`, { cause: error });
  }
}
