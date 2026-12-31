// Local only, while there is no hosted store: once a minute, reads the price history on the server over ssh (read
// only, ~/vigil/data), thins it as the price writer does, and writes the file /api/price-history reads.
//   npm run price-history              copy once a minute until stopped
//   npm run local                      the same, with the built site on port 3000
// Settings come from .env.history (never committed): VIGIL_SSH_HOST, VIGIL_SSH_PORT, VIGIL_SSH_USER, VIGIL_SSH_KEY.
// The site finds the file through PRICE_HISTORY_FILE=.cache/price-history.json in .env.local.
// The server is shared, so sessions must not pile up there: one copier at a time on this computer, one connection
// at a time in it, each read ended by the server itself after 30 s, keepalives, and the connection closed on stop.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RANGES, thin } from "../../keeper/src/history.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
process.loadEnvFile(`${root}.env.history`);
const { VIGIL_SSH_HOST: host, VIGIL_SSH_PORT: port, VIGIL_SSH_USER: user, VIGIL_SSH_KEY: key } = process.env;
if (!host || !port || !user || !key) throw new Error("set VIGIL_SSH_HOST, _PORT, _USER and _KEY in web/.env.history");

/** Runs on the server. It opens the database read only and prints the rows. */
const READ = `
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.env.HOME + "/vigil/data/price-history.db", { readOnly: true });
db.exec("PRAGMA busy_timeout = 2000");
process.stdout.write(JSON.stringify({
  rows: db.prepare("SELECT stock, t, price, session FROM readings ORDER BY stock, t").all(),
  closes: db.prepare("SELECT stock, session, price FROM closes").all(),
}));
db.close();
`;
/** The server ends the read itself, even if this computer has gone away. */
const COMMAND = "timeout -k 5 30 node --input-type=module -";
let running: ChildProcess | null = null;

interface Copy {
  rows: { stock: string; t: number; price: number | null; session: number }[];
  closes: { stock: string; session: number; price: number }[];
}

function read(): Promise<Copy> {
  const options = ["BatchMode=yes", "ConnectTimeout=15", "ConnectionAttempts=1", "ServerAliveInterval=5", "ServerAliveCountMax=3", "ControlMaster=no", "ControlPath=none"];
  const args = ["-T", "-C", "-i", key!, "-p", port!, ...options.flatMap((o) => ["-o", o]), `${user}@${host}`, COMMAND];
  return new Promise((resolve, reject) => {
    const ssh = spawn("ssh", args, { stdio: ["pipe", "pipe", "ignore"], timeout: 50_000 });
    running = ssh;
    let out = "";
    ssh.stdout.on("data", (d) => (out += d));
    ssh.on("error", reject);
    ssh.on("close", (code) => {
      running = null;
      if (code !== 0) return reject(new Error(`ssh ended with ${code}`));
      try {
        resolve(JSON.parse(out) as Copy);
      } catch {
        reject(new Error("the answer was cut short"));
      }
    });
    ssh.stdin.end(READ);
  });
}

async function copy() {
  const { rows, closes } = await read();
  const now = Math.floor(Date.now() / 1000);
  const all = Object.fromEntries(
    [...new Set(rows.map((r) => r.stock))].map((stock) => {
      const own = rows.filter((r) => r.stock === stock);
      const recorded = new Map(closes.filter((c) => c.stock === stock).map((c) => [c.session, c.price]));
      return [stock, Object.fromEntries(RANGES.map((range) => [range, thin(stock, range, own, recorded, now)]))];
    }),
  );
  mkdirSync(`${root}.cache`, { recursive: true });
  writeFileSync(`${root}.cache/price-history.json.part`, JSON.stringify(all));
  renameSync(`${root}.cache/price-history.json.part`, `${root}.cache/price-history.json`);
  return rows.length;
}

const LOCK = `${root}.cache/price-history.lock`;
/** True when another copier on this computer is at work: it then does the copying alone. */
function taken() {
  try {
    if (Date.now() - statSync(LOCK).mtimeMs > 150_000) return false;
    process.kill(Number(readFileSync(LOCK, "utf8")), 0);
    return true;
  } catch {
    return false;
  }
}

let site: ChildProcess | null = null;
if (process.argv.includes("--with-site")) {
  const next = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));
  site = spawn(process.execPath, [next, "start", "-p", "3000"], { cwd: root, stdio: "inherit" });
  site.on("close", (code) => stop(code ?? 0));
}

/** Ends the open connection and the site, and gives up the lock. */
function stop(code: number): never {
  running?.kill();
  site?.kill();
  if (mine) rmSync(LOCK, { force: true });
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, () => stop(0));

mkdirSync(`${root}.cache`, { recursive: true });
const mine = !taken();
if (!mine) {
  console.log("another price history copy is already running; this one copies nothing");
  if (!site) process.exit(0);
}

let said = "";
while (mine) {
  writeFileSync(LOCK, String(process.pid));
  // The server's address is never printed: an ssh error could carry it, so ssh's own messages are dropped.
  const now = await copy().then(
    (n) => `price history copied (${n} readings)`,
    (e: Error) => `price history not copied: ${e.message}`,
  );
  const kind = now.replace(/\d+/g, "");
  if (kind !== said) console.log(now);
  said = kind;
  if (process.argv.includes("--once")) stop(0);
  await new Promise((r) => setTimeout(r, 60_000));
}
