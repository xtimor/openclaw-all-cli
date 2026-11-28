import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

/** A copy of `env` without the cleared keys. The host applies the same list to a turn's env. */
export function withoutKeys(
  env: Record<string, string | undefined>,
  keys: readonly string[],
): Record<string, string | undefined> {
  const cleared = new Set(keys);
  return Object.fromEntries(Object.entries(env).filter(([key]) => !cleared.has(key)));
}

/** The variables a process reads its temp dir from (POSIX `TMPDIR`; `TMP` and `TEMP`, which Node also reads on Windows). */
export const TEMP_ENV_KEYS = ["TMPDIR", "TMP", "TEMP"] as const;

/** Whether `path` is `root` or lies under it. */
function within(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The real path of `path`, or `path` itself when it cannot be read. */
function realOrSelf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/**
 * Whether a temp dir the host set for a run lies in the user's files: inside the working directory (as given, or its
 * real path, which the host uses), or an OpenClaw run scratch folder `<root>/.openclaw/tmp` anywhere (OpenClaw 2026.11
 * puts it in the session's root, which can lie above the working directory).
 */
function inUserFiles(dir: string, cwd: string): boolean {
  const path = resolve(cwd, dir);
  if (basename(path) === "tmp" && basename(dirname(path)) === ".openclaw") return true;
  return within(path, resolve(cwd)) || within(realOrSelf(path), realOrSelf(resolve(cwd)));
}

/**
 * The env for a CLI process of a turn (the process, its version check, the usage reader): the host's turn env, then the
 * home's (AD-6). OpenClaw 2026.11 points a run's `TMPDIR`, `TMP`, and `TEMP` at `<workspace>/.openclaw/tmp` (its exec
 * scratch), and a CLI may write its logs and temp files into its temp dir, which would put CLI files into the user's
 * workspace (AD-7). Such a variable gets the Gateway's own value instead, and is dropped when the Gateway
 * has none (the CLI then uses the system default, as on OpenClaw 2026.10). Any other value stays.
 */
export function cliProcessEnv(
  turn: { env: Readonly<Record<string, string>>; cwd: string },
  homeEnv: Readonly<Record<string, string>>,
  gatewayEnv: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env: Record<string, string> = { ...turn.env };
  for (const key of TEMP_ENV_KEYS) {
    const value = env[key];
    if (!value || !inUserFiles(value, turn.cwd)) continue;
    const own = gatewayEnv[key];
    if (own && !inUserFiles(own, turn.cwd)) env[key] = own;
    else delete env[key];
  }
  return { ...env, ...homeEnv };
}
