#!/usr/bin/env node
import { serve } from "@hono/node-server";
import { getMainRoot, getRepoRoot, listCheckouts, type PortSource, resolvePort, storeDirFor } from "../shared/workspace.js";
import { importLegacyStore } from "./persistence.js";
import { createApp } from "./server.js";

function parseRepoFlag(argv: string[]): string | undefined {
  const idx = argv.indexOf("--repo");
  return idx !== -1 ? argv[idx + 1] : undefined;
}

function describeSource(source: PortSource): string {
  switch (source) {
    case "env":
      return "CODEVOLLEY_PORT";
    case "config":
      return ".codevolley/config.json";
    case "default":
      return "default";
  }
}

function die(prefix: string): (err: unknown) => never {
  return (err) => {
    console.error(`codevolley: ${prefix}${(err as Error).message}`);
    process.exit(1);
  };
}

async function main() {
  const repoFlag = parseRepoFlag(process.argv.slice(2));
  const checkout = await getRepoRoot(repoFlag ?? process.cwd()).catch(die("not a git repository ("));
  const mainRoot = await getMainRoot(checkout).catch(die("cannot resolve the repository's main checkout: "));
  const storeDir = storeDirFor(mainRoot);
  const { port, source } = await resolvePort(mainRoot).catch(die(""));

  // Earlier versions kept reviews inside each checkout's .codevolley/. Pull
  // those into the shared store the first time we run against the repository.
  for (const co of await listCheckouts(mainRoot).catch(() => [checkout])) {
    const moved = await importLegacyStore(co, storeDir).catch((err: Error) => {
      console.error(`codevolley: could not import reviews from ${co}/.codevolley — ${err.message}`);
      return 0;
    });
    if (moved > 0) console.log(`Imported ${moved} review(s) from ${co}/.codevolley into the store`);
  }

  const app = createApp({ mainRoot, checkout, storeDir, port });

  const server = serve({ fetch: app.fetch, port }, (info) => {
    console.log(`CodeVolley daemon listening on http://localhost:${info.port} (port from ${describeSource(source)})`);
    console.log(`Repository: ${mainRoot}`);
    if (checkout !== mainRoot) console.log(`Launched in worktree: ${checkout}`);
    console.log(`Store: ${storeDir}`);
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `codevolley: port ${port} is already in use. If a CodeVolley daemon is already running for this repository, you're done — one daemon serves every worktree. Otherwise pin a different port with "port" in .codevolley/config.json, or set CODEVOLLEY_PORT for this launch.`,
      );
    } else {
      console.error(`codevolley: failed to start — ${err.message}`);
    }
    process.exit(1);
  });
}

main();
