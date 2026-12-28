// M-03 / M-04: read-only dry run against BSC mainnet.
//
// Usage (WSL, from the repo root):
//   source scripts/wsl-env.sh && npm run build && node deploy/mainnet-dryrun.ts
// DRYRUN_OUT=<file> writes the evidence there instead, so that an earlier run is kept.
//
// Nothing is sent to any network. The only requests to BSC are reads. VenusPriceSource and
// UsEquityCalendar are deployed into an in-memory fork on this machine, using Hardhat's local
// test account; no private key or wallet is read or created.
//
// The expected NYSE session is taken from NYSE's own publications as fetched during the run, with New
// York time from the runtime's time zone database, so it does not depend on the contract's own tables.
// NYSE's page dropped 2026 in December 2026, so NYSE Group's announcement of that year is read too.
// The announcement's host refuses some clients; NYSE_2026_FILE=<saved copy of that page> reads it from
// disk, and the evidence file says so.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHardhatRuntimeEnvironment } from 'hardhat/hre';
import {
  BaseError,
  createPublicClient,
  createWalletClient,
  custom,
  http,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
} from 'viem';

const RPC_URL = process.env.BSC_RPC_URL ?? 'https://bsc-rpc.publicnode.com';
const NYSE_URL = 'https://www.nyse.com/trade/hours-calendars';
const NYSE_2026_URL =
  'https://ir.theice.com/press/news-details/2025/NYSE-Group-Announces-2026-2027-and-2028-Holiday-and-Early-Closings-Calendar/default.aspx';
const OUT = process.env.DRYRUN_OUT ?? 'docs/evidence/mainnet-dryrun.json';
const MULTICALL3: Address = '0xcA11bde05977b3631167028862bE2a173976CA11';

const config = JSON.parse(readFileSync('contracts/config/bsc-mainnet.json', 'utf8'));

const abi = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function underlying() view returns (address)',
  'function comptroller() view returns (address)',
  'function oracle() view returns (address)',
  'function markets(address) view returns (bool, uint256, bool, uint256, uint256, uint96, bool)',
  'function getPrice(address) view returns (uint256)',
  'function getTokenConfig(address) view returns ((address asset, address[3] oracles, bool[3] enableFlagsForOracles, bool cachingEnabled))',
  'function tokenConfigs(address) view returns (address asset, address feed, uint256 maxStalePeriod)',
  'function boundValidator() view returns (address)',
  'function validateConfigs(address) view returns (address asset, uint256 upperBoundRatio, uint256 lowerBoundRatio)',
  'function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)',
]);

interface Check {
  check: string;
  expected: string;
  actual: string;
  pass: boolean;
}

const checks: Check[] = [];

function check(name: string, expected: unknown, actual: unknown): void {
  const e = String(expected).toLowerCase();
  const a = String(actual).toLowerCase();
  checks.push({ check: name, expected: String(expected), actual: String(actual), pass: e === a });
}

// ---- NYSE published calendar

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function isoDate(year: string, month: string, day: string): string {
  return `${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}-${day.padStart(2, '0')}`;
}

function textOf(fragment: string): string {
  return fragment
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function download(url: string): Promise<string> {
  const response = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; docs-reader)' } });
  if (!response.ok) throw new Error(`NYSE page ${url}: HTTP ${response.status}`);
  return response.text();
}

async function readNysePublication(url: string, savedCopy?: string) {
  const page = savedCopy ? readFileSync(savedCopy, 'utf8') : await download(url);
  // For a saved copy, the time it was written is the time it was fetched.
  const fetchedAt = (savedCopy ? statSync(savedCopy).mtime : new Date()).toISOString();
  const body = page.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, ' ');

  // Holiday table: header "Holiday | 2026 | 2027 | 2028", one row per holiday.
  const holidays = new Map<string, string>();
  const table = (body.match(/<table[\s\S]*?<\/table>/g) ?? []).find((t) => /Juneteenth/.test(t));
  if (!table) throw new Error('NYSE page: holiday table not found');
  const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/g)].map((r) =>
    [...r[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => textOf(c[1])),
  );
  const years = rows[0].slice(1).map((c) => c.match(/20\d\d/)?.[0]);
  for (const [name, ...cells] of rows.slice(1)) {
    cells.forEach((cell, i) => {
      const date = cell.match(new RegExp(`(${MONTHS.join('|')}) (\\d{1,2})`));
      const year = years[i];
      if (date && year) holidays.set(isoDate(year, date[1], date[2]), name);
    });
  }

  // Early closes are footnotes: "... close early at 1:00 p.m. ... on <dates>".
  const earlyCloses = new Set<string>();
  for (const note of textOf(body)
    .split(/(?=Each market will close early)/)
    .slice(1)) {
    const sentence = note.slice(0, note.search(/NYSE American/));
    for (const d of sentence.matchAll(new RegExp(`(${MONTHS.join('|')}) (\\d{1,2}), (20\\d\\d)`, 'g'))) {
      earlyCloses.add(isoDate(d[3], d[1], d[2]));
    }
  }

  return {
    url,
    readFrom: savedCopy ? 'a saved copy' : 'the site, during the run',
    fetchedAt,
    sha256: createHash('sha256').update(page).digest('hex'),
    years,
    holidays,
    earlyCloses,
  };
}

/** NYSE's current page, filled in with the announcement of 2026. The two must agree where both speak. */
async function fetchNyseCalendar() {
  const current = await readNysePublication(NYSE_URL);
  const announced = await readNysePublication(NYSE_2026_URL, process.env.NYSE_2026_FILE);
  // Only the years the calendar contract covers. (In December 2026 the two differ on July 2028.)
  const shared = ['2026', '2027'].filter((year) => current.years.includes(year) && announced.years.includes(year));
  if (shared.length === 0) throw new Error('NYSE pages: no year in common to compare');
  for (const year of shared) {
    const dates = (all: Iterable<string>) =>
      [...all]
        .filter((d) => d.startsWith(year))
        .sort()
        .join();
    if (
      dates(current.holidays.keys()) !== dates(announced.holidays.keys()) ||
      dates(current.earlyCloses) !== dates(announced.earlyCloses)
    ) {
      throw new Error(`NYSE pages disagree on ${year}`);
    }
  }
  const holidays = new Map([...announced.holidays, ...current.holidays]);
  const earlyCloses = new Set([...announced.earlyCloses, ...current.earlyCloses]);

  for (const year of ['2026', '2027']) {
    const count = [...holidays.keys()].filter((d) => d.startsWith(year)).length;
    if (count !== 10) throw new Error(`NYSE page: parsed ${count} holidays for ${year}, expected 10; layout changed?`);
  }
  if (earlyCloses.size === 0) throw new Error('NYSE page: no early closes parsed; layout changed?');

  return {
    sources: [current, announced].map((p) => ({
      url: p.url,
      readFrom: p.readFrom,
      fetchedAt: p.fetchedAt,
      sha256: p.sha256,
      years: p.years,
    })),
    comparedYears: shared,
    holidays,
    earlyCloses,
  };
}

function nyseSession(calendar: Awaited<ReturnType<typeof fetchNyseCalendar>>, timestamp: number) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'long',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(timestamp * 1000))
      .map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const weekend = parts.weekday === 'Saturday' || parts.weekday === 'Sunday';
  const holiday = calendar.holidays.get(date);
  const early = calendar.earlyCloses.has(date);
  const dayType = weekend ? 'weekend' : holiday ? `holiday: ${holiday}` : early ? 'early close' : 'regular day';
  const closeHour = early ? 13 : 16;
  const second = Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second);
  const open = !weekend && !holiday && second >= 9.5 * 3600 && second < closeHour * 3600;
  // A close is long when the next New York day has no session (the next open is > 24 h away).
  const next = new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000);
  const nextDate = next.toISOString().slice(0, 10);
  const longClose =
    next.getUTCDay() === 0 || next.getUTCDay() === 6 || calendar.holidays.has(nextDate) || nextDate >= '2028';
  const windowHours: number = longClose
    ? config.usEquityCalendar.longCloseWindowH
    : config.usEquityCalendar.dailyWindowH;
  const inPreCloseWindow = open && closeHour * 3600 - second <= windowHours * 3600;
  // Strict target: any day without a session, any gap that touches one, and the long window.
  const hasSession = (offsetDays: number): boolean => {
    const day = new Date(Date.parse(`${date}T12:00:00Z`) + offsetDays * 86_400_000);
    const iso = day.toISOString().slice(0, 10);
    const inRange = iso >= '2026' && iso < '2028';
    return inRange && day.getUTCDay() !== 0 && day.getUTCDay() !== 6 && !calendar.holidays.has(iso);
  };
  const longWindow = closeHour * 3600 - second <= config.usEquityCalendar.longCloseWindowH * 3600;
  const strictTargetActive = !hasSession(0)
    ? true
    : second < 9.5 * 3600
      ? !hasSession(-1)
      : !hasSession(1) && (!open || longWindow);
  return {
    newYorkDate: date,
    newYorkTime: `${parts.weekday} ${parts.hour}:${parts.minute}:${parts.second}`,
    dayType,
    coreSession: weekend || holiday ? 'none' : `09:30-${closeHour}:00 New York`,
    open,
    inPreCloseWindow,
    strictTargetActive,
  };
}

// ---- run

async function main(): Promise<void> {
  const mainnet = createPublicClient({ transport: http(RPC_URL) });
  const chainId = await mainnet.getChainId();
  if (chainId !== config.chainId) throw new Error(`RPC is chain ${chainId}, expected ${config.chainId}`);
  const block = await mainnet.getBlock({ blockNumber: (await mainnet.getBlockNumber()) - 3n });
  const blockNumber = block.number;
  const blockTime = Number(block.timestamp);

  const read = async <T>(address: Address, functionName: string, args: readonly unknown[] = []): Promise<T> =>
    (await mainnet.readContract({ address, abi: abi as Abi, functionName, args, blockNumber })) as T;

  // M-04: addresses, on the real chain at one block.
  const tslab: Address = config.tokens.TSLAB.address;
  const usdt: Address = config.tokens.USDT.address;
  const resilient: Address = config.venus.resilientOracle;
  const comptroller: Address = config.venus.comptroller;
  const vtslab: Address = config.venus.vTSLAB;

  for (const [name, address] of Object.entries({ tslab, usdt, resilient, comptroller, vtslab })) {
    const code = await mainnet.getCode({ address, blockNumber });
    check(`${name} has code`, true, !!code && code !== '0x');
  }
  for (const [name, token] of Object.entries({ TSLAB: config.tokens.TSLAB, USDT: config.tokens.USDT })) {
    const t = token as { address: Address; symbol: string; decimals: number };
    check(`${name} symbol`, t.symbol, await read(t.address, 'symbol'));
    check(`${name} decimals`, t.decimals, await read(t.address, 'decimals'));
  }
  check('vTSLAB symbol', 'vTSLAB', await read(vtslab, 'symbol'));
  check('vTSLAB underlying is TSLAB', tslab, await read(vtslab, 'underlying'));
  check('vTSLAB comptroller', comptroller, await read(vtslab, 'comptroller'));
  check('comptroller oracle is ResilientOracle', resilient, await read(comptroller, 'oracle'));
  const market = await read<readonly [boolean, bigint, boolean, bigint, bigint]>(comptroller, 'markets', [vtslab]);
  check('vTSLAB listed', true, market[0]);
  check('collateral factor (bps)', config.venus.collateralFactorBps, market[1] / 10n ** 14n);
  check('liquidation threshold (bps)', config.venus.liquidationThresholdBps, market[3] / 10n ** 14n);
  check('liquidation incentive (bps)', config.venus.liquidationIncentiveBps, market[4] / 10n ** 14n);

  // Price, Venus's sources, their max age and deviation bounds.
  const price = await read<bigint>(resilient, 'getPrice', [tslab]);
  const tokenConfig = await read<{ oracles: readonly Address[]; enableFlagsForOracles: readonly boolean[] }>(
    resilient,
    'getTokenConfig',
    [tslab],
  );
  check('Venus main source', config.venus.tslabMainOracle, tokenConfig.oracles[0]);
  check('Venus pivot source', config.venus.tslabPivotOracle, tokenConfig.oracles[1]);

  const sources = [];
  for (const [i, role] of ['main', 'pivot'].entries()) {
    const source = tokenConfig.oracles[i];
    const [, feed, maxStalePeriod] = await read<readonly [Address, Address, bigint]>(source, 'tokenConfigs', [tslab]);
    const sourcePrice = await read<bigint>(source, 'getPrice', [tslab]);
    // An eth_call without a sender may read the feed; a contract may not (checked below).
    const round = await read<readonly bigint[]>(feed, 'latestRoundData');
    const ageSeconds = blockTime - Number(round[3]);
    check(`${role} feed within Venus max age`, true, ageSeconds >= 0 && ageSeconds <= Number(maxStalePeriod));
    sources.push({
      role,
      source,
      feed,
      price18: sourcePrice.toString(),
      venusMaxAgeSeconds: Number(maxStalePeriod),
      feedUpdatedAt: Number(round[3]),
      feedAgeSeconds: ageSeconds,
    });
  }
  const boundValidator = await read<Address>(resilient, 'boundValidator');
  const [, upper, lower] = await read<readonly [Address, bigint, bigint]>(boundValidator, 'validateConfigs', [tslab]);
  const mainPrice = BigInt(sources[0].price18);
  const pivotPrice = BigInt(sources[1].price18);
  // Same ratio as Venus's BoundValidator: anchor (pivot) over reported (main), bounds inclusive.
  const pivotOverMain = (pivotPrice * 10n ** 18n) / mainPrice;
  check('pivot/main ratio within Venus bounds', true, pivotOverMain >= lower && pivotOverMain <= upper);

  // A contract cannot read the feeds, so we cannot re-check their timestamps ourselves.
  // Multicall3 is a contract already on BSC, so the feed sees a contract as its caller.
  const probes = await mainnet.multicall({
    contracts: sources.map((s) => ({ address: s.feed, abi: abi as Abi, functionName: 'latestRoundData' })),
    multicallAddress: MULTICALL3,
    allowFailure: true,
    blockNumber,
  });
  sources.forEach((s, i) => check(`${s.role} feed refuses a contract caller`, 'failure', probes[i].status));

  // NYSE's own page.
  const published = await fetchNyseCalendar();
  const expected = nyseSession(published, blockTime);

  // M-03: our two contracts on a local fork of that block.
  const hre = await createHardhatRuntimeEnvironment({
    chainDescriptors: { 56: { name: 'BSC', hardforkHistory: { prague: { blockNumber: 0 } } } },
    networks: {
      fork: {
        type: 'edr-simulated',
        chainType: 'l1',
        chainId: 56,
        hardfork: 'prague',
        forking: { url: RPC_URL, blockNumber: Number(blockNumber) },
      },
    },
  });
  const connection = await hre.network.create('fork');
  const transport = custom(connection.provider);
  const local = createPublicClient({ transport });
  const [account] = await createWalletClient({ transport }).getAddresses();
  const wallet = createWalletClient({ account, transport });

  let localTime = blockTime;
  const nextBlockAt = async (timestamp: number) => {
    localTime = timestamp;
    await connection.provider.request({ method: 'evm_setNextBlockTimestamp', params: [timestamp] });
  };

  async function deploy(name: string, args: readonly unknown[]) {
    const artifact = JSON.parse(readFileSync(`artifacts/contracts/${name}.sol/${name}.json`, 'utf8'));
    await nextBlockAt(localTime + 1);
    const hash = await wallet.deployContract({
      abi: artifact.abi as Abi,
      bytecode: artifact.bytecode as Hex,
      args,
      chain: null,
    });
    const receipt = await local.waitForTransactionReceipt({ hash });
    if (!receipt.contractAddress) throw new Error(`${name} not deployed on the local fork`);
    return { address: receipt.contractAddress, abi: artifact.abi as Abi };
  }

  const hours = config.usEquityCalendar;
  const calendar = await deploy('UsEquityCalendar', [
    BigInt(hours.dailyWindowH),
    BigInt(hours.longCloseWindowH),
    hours.demoMode,
  ]);
  const params = config.venusPriceSource;
  const source = await deploy('VenusPriceSource', [
    resilient,
    tslab,
    calendar.address,
    BigInt(params.maxJumpBps),
    BigInt(params.jumpConfirmDelaySeconds),
    BigInt(params.maxUnchangedOpenSeconds),
    params.demoMode,
  ]);

  const call = async <T>(c: { address: Address; abi: Abi }, functionName: string, args: readonly unknown[] = []) =>
    (await local.readContract({ ...c, functionName, args })) as T;

  type Quote = readonly [bigint, boolean, boolean, boolean];
  const [priceCents, valid, confirmed, possiblyStale] = await call<Quote>(source, 'peek');
  check('VenusPriceSource valid', true, valid);
  check('VenusPriceSource confirmed', true, confirmed);
  check('VenusPriceSource not flagged possibly stale', false, possiblyStale);
  check('VenusPriceSource cents = oracle / 1e16', price / 10n ** 16n, priceCents);

  const isOpen = await call<boolean>(calendar, 'isOpen');
  const inPreCloseWindow = await call<boolean>(calendar, 'inPreCloseWindow');
  const strictTargetActive = await call<boolean>(calendar, 'strictTargetActive');
  check('calendar covers this year', true, await call<boolean>(calendar, 'isCovered'));
  check('calendar isOpen matches NYSE', expected.open, isOpen);
  check('calendar inPreCloseWindow matches NYSE', expected.inPreCloseWindow, inPreCloseWindow);
  check('calendar strictTargetActive matches NYSE', expected.strictTargetActive, strictTargetActive);

  // Demo overrides must revert with demoMode = false (M-05).
  const revertsWithDemoDisabled = async (c: { address: Address; abi: Abi }, functionName: string, args: unknown[]) => {
    try {
      await local.simulateContract({ ...c, functionName, args, account });
      return 'did not revert';
    } catch (error) {
      if (!(error instanceof BaseError)) throw error;
      return error.message.includes('DemoDisabled') ? 'DemoDisabled' : error.shortMessage;
    }
  };
  check('setPriceOverride reverts', 'DemoDisabled', await revertsWithDemoDisabled(source, 'setPriceOverride', [5000n]));
  check('forceSession reverts', 'DemoDisabled', await revertsWithDemoDisabled(calendar, 'forceSession', [1]));

  // Move local time past both max ages: Venus reverts and our source says not ok.
  const jumpSeconds = Math.max(...sources.map((s) => s.venusMaxAgeSeconds)) + 1;
  await nextBlockAt(localTime + jumpSeconds);
  await connection.provider.request({ method: 'evm_mine', params: [] });
  const [agedCents, agedValid] = await call<Quote>(source, 'peek');
  check('price rejected after Venus max age', false, agedValid);
  await connection.close();

  const passed = checks.every((c) => c.pass);
  const evidence = {
    ids: ['M-03', 'M-04'],
    generatedAt: new Date().toISOString(),
    script: 'deploy/mainnet-dryrun.ts',
    method:
      'Reads of BSC mainnet at one block, and our two contracts deployed only into an in-memory local fork of that block. No transaction was sent to any network.',
    passed,
    chainId,
    rpc: RPC_URL,
    block: {
      number: Number(blockNumber),
      hash: block.hash,
      timestamp: blockTime,
      utc: new Date(blockTime * 1000).toISOString(),
    },
    price: {
      asset: 'TSLAB',
      tokenDecimals: config.tokens.TSLAB.decimals,
      oracleDecimals: 36 - config.tokens.TSLAB.decimals,
      oraclePrice: price.toString(),
      priceCents: Number(priceCents),
      valid,
      confirmed,
      possiblyStale,
    },
    staleness: {
      protection: "Venus's own, not ours.",
      statement:
        "IResilientOracle.getPrice returns no timestamp and Venus's TSLAB feeds refuse contract callers, so VenusPriceSource cannot detect a stale price by itself. A stale price is rejected only because Venus reverts past its own max age, which Venus governance can change.",
      heuristic: {
        maxUnchangedOpenSeconds: params.maxUnchangedOpenSeconds,
        calibrated: false,
        note: 'VenusPriceSource also flags possiblyStale when the price is unchanged for this much open market time. It is a heuristic, not proof of freshness, and this run does not exercise it.',
      },
      demonstration: { localTimeAdvancedSeconds: jumpSeconds, valid: agedValid, priceCents: Number(agedCents) },
    },
    deviation: {
      venus: {
        boundValidator,
        upperBoundRatio18: upper.toString(),
        lowerBoundRatio18: lower.toString(),
        pivotOverMainRatio18: pivotOverMain.toString(),
      },
      ours: {
        maxJumpBps: params.maxJumpBps,
        jumpConfirmDelaySeconds: params.jumpConfirmDelaySeconds,
        note: 'The jump guard is not exercised by this run; see tests T-17.',
      },
      sources,
    },
    session: {
      calendarContract: {
        isOpen,
        dailyWindowH: hours.dailyWindowH,
        longCloseWindowH: hours.longCloseWindowH,
        inPreCloseWindow,
        strictTargetActive,
      },
      nysePublished: { sources: published.sources, comparedYears: published.comparedYears, ...expected },
      scope: `Checks the single instant of this block (${expected.dayType}). Other days, DST and boundaries are covered by test/plain/UsEquityCalendar.t.sol.`,
    },
    checks,
  };

  mkdirSync('docs/evidence', { recursive: true });
  writeFileSync(OUT, JSON.stringify(evidence, null, 2) + '\n');

  const failed = checks.filter((c) => !c.pass);
  console.log(`block ${blockNumber}  price ${priceCents} cents  NYSE ${expected.dayType}, open ${expected.open}`);
  console.log(`${checks.length - failed.length}/${checks.length} checks passed -> ${OUT}`);
  for (const f of failed) console.log(`FAIL ${f.check}: expected ${f.expected}, got ${f.actual}`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
