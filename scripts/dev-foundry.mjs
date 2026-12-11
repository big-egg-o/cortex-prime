/**
 * Starts the local DEVELOPMENT Foundry VTT instance (never production).
 *
 * Runs the Foundry V14 Node.js build with its own user data folder, with UPnP and external IP
 * discovery disabled and hot reload enabled. Works on Linux and Windows.
 *
 * Default paths: `~/FoundryDev/app` and `~/FoundryDev/userdata` (Windows: `D:\FoundryDev\…`).
 * Override them with the FOUNDRY_DEV_APP / FOUNDRY_DEV_DATA environment variables.
 *
 * Foundry runs on the Node.js in `~/FoundryDev/node` if there is one (an unpacked nodejs.org
 * archive, for when the system's Node.js is too old), else on the one running this script.
 * FOUNDRY_DEV_NODE names another executable.
 *
 * Usage:   npm run foundry [-- --world <id>] [-- --port <n>]
 *          node scripts/dev-foundry.mjs --world cp-tests
 * @module scripts/dev-foundry
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const SYSTEM_ID = "cortex-prime";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_ROOT = process.platform === "win32" ? "D:\\FoundryDev" : join(homedir(), "FoundryDev");

const { values } = parseArgs({
  options: {
    world: { type: "string" },
    port: { type: "string", default: "30000" }
  }
});

const appPath = process.env.FOUNDRY_DEV_APP || join(DEFAULT_ROOT, "app");
const dataPath = process.env.FOUNDRY_DEV_DATA || join(DEFAULT_ROOT, "userdata");

const main = join(appPath, "main.js");
if ( !existsSync(main) ) {
  console.error(`Foundry not found at ${main} (expected the V14 Node.js build here).`);
  process.exit(1);
}

const localNode = join(DEFAULT_ROOT, "node", ...(process.platform === "win32" ? ["node.exe"] : ["bin", "node"]));
const nodePath = process.env.FOUNDRY_DEV_NODE || (existsSync(localNode) ? localNode : process.execPath);
const nodeVersion = execFileSync(nodePath, ["--version"], { encoding: "utf8" }).trim().replace(/^v/, "");

// Foundry 14.371 declares engines.node ">=24.22.3 <25.0.0 || >=26.13.1 <27.0.0"
const [major, minor, patch] = nodeVersion.split(".").map(Number);
const atLeast = (m, p) => (minor > m) || ((minor === m) && (patch >= p));
if ( !((major === 24) && atLeast(22, 3)) && !((major === 26) && atLeast(13, 1)) ) {
  console.error(`Foundry 14.371 requires Node.js 24.x (>=24.22.3) or 26.x (>=26.13.1); found v${nodeVersion} at ` +
    `${nodePath}. Unpack a newer one from nodejs.org into ${join(DEFAULT_ROOT, "node")}.`);
  process.exit(1);
}

mkdirSync(dataPath, { recursive: true });
checkSystemLink(join(dataPath, "Data", "systems", SYSTEM_ID));

const nodeArgs = [
  main,
  `--dataPath=${dataPath}`,
  `--port=${values.port}`,
  "--noupnp",        // never ask the router to open a port
  "--noipdiscovery", // no outbound lookup of the public IP
  "--noupdate",      // core updates are done deliberately, not automatically
  "--hotReload"      // live-reload CSS / templates / lang declared in system.json
];
if ( values.world ) nodeArgs.push(`--world=${values.world}`);

console.log(`Dev Foundry  : ${appPath}`);
console.log(`User data    : ${dataPath}`);
console.log(`Node.js      : v${nodeVersion}`);
console.log(`URL          : http://localhost:${values.port}   (Ctrl+C to stop)`);

const child = spawn(nodePath, nodeArgs, { stdio: "inherit" });
for ( const signal of ["SIGINT", "SIGTERM"] ) process.on(signal, () => child.kill(signal));
child.on("exit", code => process.exit(code ?? 0));

/**
 * Warns when the system folder in the dev data path is not a link to this repository. A plain
 * folder there (for example after installing the system from Foundry's Setup screen) means repo
 * changes no longer reach dev Foundry.
 * @param {string} systemPath
 */
function checkSystemLink(systemPath) {
  const fix = process.platform === "win32"
    ? `New-Item -ItemType Junction -Path "${systemPath}" -Target "${REPO_ROOT}"`
    : `ln -s "${REPO_ROOT}" "${systemPath}"`;
  if ( !existsSync(systemPath) ) {
    console.warn(`WARNING: ${systemPath} does not exist. Link it to the repository:\n  ${fix}`);
    return;
  }
  if ( !lstatSync(systemPath).isSymbolicLink() || (realpathSync(systemPath) !== realpathSync(REPO_ROOT)) ) {
    console.warn(`WARNING: ${systemPath} is not a link to ${REPO_ROOT}, so repository changes will not ` +
      `reach dev Foundry. Stop Foundry, remove that folder, then run:\n  ${fix}`);
  }
}
