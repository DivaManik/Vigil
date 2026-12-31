// Checks README.md: relative links and anchors resolve, other links answer, every address has code, and every
// transaction link has a successful receipt on chain 97 that called one of our contracts or tokens. Where a
// transaction link's text is a function name, the transaction must have called that function.
// Reads only; takes under a minute. BscScan refuses scripts, so its pages are checked through the chain.
//
//   node scripts/check-readme.ts        (after a contract build, for the ABIs)
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { createPublicClient, http, toFunctionSelector, type Abi, type Address, type Hex } from 'viem';

import { artifact } from '../deploy/lib/artifacts.ts';

process.chdir(path.resolve(import.meta.dirname, '..'));
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const readme = readFileSync('README.md', 'utf8');
const failures: string[] = [];
const fail = (message: string) => failures.push(message);

// Old records' transactions are still served by this node; some public nodes have dropped them.
const client = createPublicClient({ transport: http('https://data-seed-prebsc-1-s1.bnbchain.org:8545') });

const known = new Map<string, string>();
const add = (names: Record<string, unknown>, suffix = '') => {
  for (const [name, value] of Object.entries(names))
    if (typeof value === 'string' && value.startsWith('0x')) known.set(value.toLowerCase(), name + suffix);
};
const current = json('web/src/lib/chain/deployment.json');
add({ vault: current.vault });
add(current.contracts);
const retired = json('docs/evidence/testnet-deploy.json').addresses;
add(retired, ' (retired)');

const selectors = new Map<Hex, string>();
for (const source of ['contracts/VigilVault.sol', 'contracts/VenusPriceSource.sol', 'contracts/UsEquityCalendar.sol']) {
  for (const item of artifact(source).abi as Abi)
    if (item.type === 'function') selectors.set(toFunctionSelector(item), item.name);
}

const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-');
const prose = readme.replace(/```[\s\S]*?```/g, '');
const anchors = new Set([...prose.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1]!.trim())));

const links = [...prose.matchAll(/\[((?:[^[\]]|\[[^\]]*\])*)\]\(([^)\s]+)\)|<(https?:\/\/[^>\s]+)>/g)].map((m) => ({
  text: m[1] ?? '',
  url: m[2] ?? m[3]!,
}));
const external = new Set<string>();
const addresses = new Set<string>();
const transactions: { text: string; hash: Hex }[] = [];
for (const { text, url } of links) {
  const tx = url.match(/testnet\.bscscan\.com\/tx\/(0x[0-9a-fA-F]{64})/);
  const address = url.match(/testnet\.bscscan\.com\/address\/(0x[0-9a-fA-F]{40})/);
  if (tx) transactions.push({ text, hash: tx[1] as Hex });
  else if (address) addresses.add(address[1]!);
  else if (url.startsWith('http')) external.add(url);
  else if (url.startsWith('#')) {
    if (!anchors.has(url.slice(1))) fail(`no heading for ${url}`);
  } else if (!existsSync(url.split('#')[0]!)) fail(`no file ${url}`);
}
for (const [address] of readme.matchAll(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g)) addresses.add(address);

async function inBatches<T>(items: T[], run: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += 6) await Promise.all(items.slice(i, i + 6).map(run));
}

await inBatches(transactions, async ({ text, hash }) => {
  try {
    const [receipt, tx] = await Promise.all([client.getTransactionReceipt({ hash }), client.getTransaction({ hash })]);
    const target = known.get(receipt.to?.toLowerCase() ?? '');
    const called = selectors.get(tx.input.slice(0, 10) as Hex);
    if (receipt.status !== 'success') fail(`${hash} reverted`);
    if (!target) fail(`${hash} called an unknown contract ${receipt.to}`);
    if (/^[a-z][A-Za-z]+$/.test(text) && called !== text) fail(`${hash} is linked as ${text} but called ${called}`);
    console.log(`tx ${hash.slice(0, 10)} ${receipt.status} ${target} ${called ?? tx.input.slice(0, 10)}`);
  } catch (error) {
    fail(`${hash}: ${(error as Error).message.split('\n')[0]}`);
  }
});

// Accounts have no code; every other address on the page must have.
const accounts = new Set(
  [...readme.matchAll(/^\| (?:Deployer and admin|Keeper|Price writer) \| `(0x[0-9a-fA-F]{40})`/gm)].map((m) => m[1]!),
);
await inBatches([...addresses], async (address) => {
  const code = await client.getCode({ address: address as Address });
  if (!accounts.has(address) && !code) fail(`${address} has no code`);
});

await inBatches([...external], async (url) => {
  try {
    const response = await fetch(url.split('#')[0]!, {
      headers: { 'user-agent': 'generic-client' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) fail(`${response.status} ${url}`);
  } catch (error) {
    fail(`${(error as Error).name} ${url}`);
  }
});

console.log(
  `\n${links.length} links: ${transactions.length} transactions, ${addresses.size} addresses, ${external.size} other URLs`,
);
for (const failure of failures) console.log(`FAIL ${failure}`);
console.log(failures.length ? `${failures.length} failures` : 'all pass');
process.exit(failures.length ? 1 : 0);
