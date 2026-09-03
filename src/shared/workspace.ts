import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { type WorkspaceConfig, WorkspaceConfigSchema } from "./internal-api.js";

// Where a repository's reviews live and how the daemon and adapter agree on
// it. Both processes run this against the checkout they were launched in, so
// they meet at the same store and the same port without any registration.
//
// Vocabulary used throughout:
//   checkout  — a working tree: the main checkout or any linked worktree.
//   mainRoot  — the main checkout of the repository the checkout belongs to.
//               Every worktree of a repository resolves to the same mainRoot.
//   storeDir  — ~/.codevolley/<encoded mainRoot>/, holding reviews/ and
//               index.json for the whole repository, worktrees included.

const execFileAsync = promisify(execFile);

// Design doc: fixed default port, deliberately off the beaten path
// (3000/5173/8000/8080/5000/4200 are common local-dev squatters).
export const DEFAULT_PORT = 4877;

export interface Workspace {
  mainRoot: string;
  // The checkout the daemon was launched in. Requests that don't name a
  // checkout (the UI, curl) capture from here.
  checkout: string;
  storeDir: string;
  port: number;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

// Resolves to the checkout root regardless of which subdirectory we were
// launched from. In a linked worktree this is the worktree's own root.
export async function getRepoRoot(cwd: string): Promise<string> {
  return git(cwd, ["rev-parse", "--show-toplevel"]);
}

// The common git dir is `<mainRoot>/.git` for every checkout of a repository,
// so its parent is the main checkout — the identity the store is keyed on.
export async function getMainRoot(checkout: string): Promise<string> {
  const commonDir = path.resolve(checkout, await git(checkout, ["rev-parse", "--git-common-dir"]));
  return path.dirname(commonDir);
}

// Every checkout of the repository, main first, as git reports them.
export async function listCheckouts(mainRoot: string): Promise<string[]> {
  const out = await git(mainRoot, ["worktree", "list", "--porcelain"]);
  return out
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

export function codevolleyHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEVOLLEY_HOME ?? path.join(os.homedir(), ".codevolley");
}

// Mirrors Claude Code's ~/.claude/projects layout: the absolute path with its
// separators flattened, so the directory name reads as the repo it belongs to.
export function encodeRepoPath(mainRoot: string): string {
  return mainRoot.replace(/[\\/:]/g, "-");
}

export function storeDirFor(mainRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(codevolleyHome(env), encodeRepoPath(mainRoot));
}

// The one thing that stays in the repository: per-repo UI config (file-tree
// sections, pinned port). Read from the main checkout so every worktree of the
// repository sees the same config.
export function workspaceConfigPath(mainRoot: string): string {
  return path.join(mainRoot, ".codevolley", "config.json");
}

// Missing file → empty config; a malformed one is logged and treated as empty
// so it never breaks the UI.
export async function readWorkspaceConfig(mainRoot: string): Promise<WorkspaceConfig> {
  let raw: string;
  try {
    raw = await readFile(workspaceConfigPath(mainRoot), "utf8");
  } catch {
    return { sections: [] };
  }
  try {
    return WorkspaceConfigSchema.parse(JSON.parse(raw));
  } catch (err) {
    console.error(`codevolley: ignoring invalid .codevolley/config.json — ${(err as Error).message}`);
    return { sections: [] };
  }
}

export type PortSource = "env" | "config" | "default";

export interface PortResolution {
  port: number;
  source: PortSource;
}

// Precedence: CODEVOLLEY_PORT in the environment, then "port" in the
// repository's .codevolley/config.json, then DEFAULT_PORT. `mainRoot` may be
// undefined when the caller isn't inside a git checkout; only the env and
// default rules apply then.
export async function resolvePort(
  mainRoot: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PortResolution> {
  if (env.CODEVOLLEY_PORT) {
    const port = Number(env.CODEVOLLEY_PORT);
    if (Number.isInteger(port) && port > 0) return { port, source: "env" };
    throw new Error(`CODEVOLLEY_PORT must be a positive integer, got "${env.CODEVOLLEY_PORT}"`);
  }
  if (mainRoot !== undefined) {
    const configPort = (await readWorkspaceConfig(mainRoot)).port;
    if (configPort !== undefined) return { port: configPort, source: "config" };
  }
  return { port: DEFAULT_PORT, source: "default" };
}
