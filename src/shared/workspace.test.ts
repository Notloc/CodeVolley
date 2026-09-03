import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_PORT,
  encodeRepoPath,
  getMainRoot,
  getRepoRoot,
  listCheckouts,
  resolvePort,
  storeDirFor,
} from "./workspace.js";

const execFileAsync = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await execFileAsync("git", args, { cwd })).stdout.trim();

// One throwaway repo with a single commit, plus a linked worktree of it.
let tmp: string;
let mainRoot: string;
let worktreeRoot: string;

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "codevolley-workspace-"));
  mainRoot = path.join(tmp, "main");
  worktreeRoot = path.join(tmp, "wt");
  await mkdir(mainRoot);
  await git(mainRoot, "init", "-q");
  await git(mainRoot, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  await git(mainRoot, "worktree", "add", "-q", worktreeRoot);
  // git reports canonical paths; compare against those rather than the tmp spelling
  mainRoot = await git(mainRoot, "rev-parse", "--show-toplevel");
  worktreeRoot = await git(worktreeRoot, "rev-parse", "--show-toplevel");
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const noEnv: NodeJS.ProcessEnv = {};

describe("getRepoRoot / getMainRoot", () => {
  it("resolves each checkout's own root, and the same main root for both", async () => {
    const sub = path.join(worktreeRoot, "a", "b");
    await mkdir(sub, { recursive: true });
    expect(await getRepoRoot(sub)).toBe(worktreeRoot);
    expect(await getRepoRoot(mainRoot)).toBe(mainRoot);

    expect(await getMainRoot(mainRoot)).toBe(mainRoot);
    expect(await getMainRoot(worktreeRoot)).toBe(mainRoot);
  });
});

describe("listCheckouts", () => {
  it("lists the main checkout and its linked worktrees", async () => {
    const checkouts = await listCheckouts(mainRoot);
    expect(checkouts[0]).toBe(mainRoot);
    expect(checkouts).toContain(worktreeRoot);
    expect(checkouts).toHaveLength(2);
  });
});

describe("store location", () => {
  it("flattens the main root into a directory name under CODEVOLLEY_HOME", () => {
    expect(encodeRepoPath("/home/dev/Work/repo")).toBe("-home-dev-Work-repo");
    expect(storeDirFor("/home/dev/Work/repo", { CODEVOLLEY_HOME: "/tmp/cvhome" })).toBe(
      path.join("/tmp/cvhome", "-home-dev-Work-repo"),
    );
  });

  it("defaults to ~/.codevolley", () => {
    expect(storeDirFor("/r", noEnv)).toBe(path.join(os.homedir(), ".codevolley", "-r"));
  });
});

describe("resolvePort", () => {
  it("uses the default when nothing is configured, for main checkout and worktree alike", async () => {
    expect(await resolvePort(mainRoot, noEnv)).toEqual({ port: DEFAULT_PORT, source: "default" });
    expect(await resolvePort(await getMainRoot(worktreeRoot), noEnv)).toEqual({ port: DEFAULT_PORT, source: "default" });
    expect(await resolvePort(undefined, noEnv)).toEqual({ port: DEFAULT_PORT, source: "default" });
  });

  it("honours the repository's .codevolley/config.json, and ignores a malformed one", async () => {
    const dir = path.join(mainRoot, ".codevolley");
    await mkdir(dir);
    await writeFile(path.join(dir, "config.json"), JSON.stringify({ port: 5123 }));
    expect(await resolvePort(mainRoot, noEnv)).toEqual({ port: 5123, source: "config" });

    await writeFile(path.join(dir, "config.json"), "{ not json");
    expect(await resolvePort(mainRoot, noEnv)).toEqual({ port: DEFAULT_PORT, source: "default" });
    await rm(dir, { recursive: true });
  });

  it("lets CODEVOLLEY_PORT override everything and rejects a non-numeric value", async () => {
    expect(await resolvePort(mainRoot, { CODEVOLLEY_PORT: "4999" })).toEqual({ port: 4999, source: "env" });
    await expect(resolvePort(mainRoot, { CODEVOLLEY_PORT: "nope" })).rejects.toThrow(/CODEVOLLEY_PORT/);
  });
});
