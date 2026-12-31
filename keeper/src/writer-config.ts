// The price writer's settings. Its key only ever comes from the environment.
import path from 'node:path';
import { parseEther } from 'viem';
import type { Address } from './chain.ts';

/** Public BNB Chain mainnet servers, run by different parties. */
const MAINNET_RPCS = 'https://bsc-dataseed.bnbchain.org,https://bsc-rpc.publicnode.com';
/** Venus ResilientOracle and TSLAB on BNB Chain mainnet (contracts/config/bsc-mainnet.json). */
const ORACLE = '0x6592b5DE802159F3E74B2486b091D11a8256ab8A';
const ASSET = '0x5b1910eAaD6450E50f816082Aa078C41F10C292f';

export interface WriterConfig {
  privateKey: `0x${string}`;
  rpcUrl: string;
  board: Address;
  priceSource: Address;
  mainnetRpcUrls: string[];
  mainnetOracle: Address;
  mainnetAsset: Address;
  intervalMs: number;
  maxPosts: number;
  dailyCap: bigint;
  lowBalance: bigint;
  statusFile: string;
  stateFile: string;
  /** Stocks stored in the history beside TSLAB. They are never posted. */
  stocks: Stock[];
  /** The SQLite file of the price history, beside the status file unless set. */
  historyFile: string;
  /** Where the chart series is sent; null until both settings exist. */
  send: { url: string; token: string } | null;
  /** When it stops for good, in milliseconds; null: it runs until stopped. */
  runUntil: number | null;
}

export interface Stock {
  symbol: string;
  asset: Address;
  /** The vault's US calendar applies, so a session's closing price means something. */
  us: boolean;
}

/** Venus tokens on BNB Chain mainnet, `SYMBOL=address` and `:us` for a stock of a US exchange. */
const STOCKS = [
  'NVDAB=0x02Fca66C1D1aFB4E2A7884261eB00F63598a7436:us',
  'SPCXB=0xbe9D156892E55e7154BcD3cB0FEA677F9D3103E1:us',
].join(',');

export function readStocks(list: string): Stock[] {
  const stocks = list
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const found = /^([A-Z0-9]{1,12})=(0x[0-9a-fA-F]{40})(:us)?$/.exec(entry);
      if (!found || found[1] === 'TSLAB') throw new Error('WRITER_STOCKS must be SYMBOL=address[:us], without TSLAB.');
      return { symbol: found[1]!, asset: found[2] as Address, us: !!found[3] };
    });
  if (new Set(stocks.map((s) => s.symbol)).size !== stocks.length) throw new Error('WRITER_STOCKS repeats a symbol.');
  return stocks;
}

export interface WriterDeployment {
  rpcUrl?: string;
  priceBoard?: string;
  priceSource?: string;
}

export function readWriterConfig(env: Record<string, string | undefined>, deployment?: WriterDeployment): WriterConfig {
  const need = (name: string, shape: RegExp, fallback?: string) => {
    const value = env[name]?.trim() || fallback;
    if (!value) throw new Error(`Set ${name}.`);
    if (!shape.test(value)) throw new Error(`${name} is not in the expected form.`);
    return value;
  };
  const address = (name: string, fallback?: string) => need(name, /^0x[0-9a-fA-F]{40}$/, fallback) as Address;
  const whole = (name: string, fallback: number) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive whole number.`);
    return value;
  };
  const coin = (name: string, fallback: string) => {
    const value = env[name]?.trim() || fallback;
    if (!/^\d+(\.\d{1,18})?$/.test(value) || parseEther(value) === 0n)
      throw new Error(`${name} must be an amount above 0.`);
    return parseEther(value);
  };
  const urls = (env.MAINNET_RPC_URLS?.trim() || MAINNET_RPCS).split(',').map((u) => u.trim());
  if (new Set(urls).size < 2 || urls.some((u) => !/^(https:\/\/|http:\/\/127\.0\.0\.1[:/])\S*$/.test(u))) {
    throw new Error('MAINNET_RPC_URLS must be at least two different https addresses, separated by commas.');
  }
  const until = env.RUN_UNTIL?.trim();
  const runUntil = until ? Date.parse(until) : null;
  if (Number.isNaN(runUntil)) throw new Error('RUN_UNTIL must be a time such as 2027-01-24T00:00:00Z.');
  const statusFile = env.WRITER_STATUS_FILE || 'writer-status.json';
  const [url, token] = [env.UPSTASH_REDIS_REST_URL?.trim(), env.UPSTASH_REDIS_REST_TOKEN?.trim()];
  return {
    runUntil,
    stocks: readStocks(env.WRITER_STOCKS ?? STOCKS),
    historyFile: env.WRITER_HISTORY_FILE || path.join(path.dirname(statusFile), 'price-history.db'),
    send: url && token && /^https:\/\/\S+$/.test(url) ? { url, token } : null,
    privateKey: need('PRICE_WRITER_PRIVATE_KEY', /^0x[0-9a-fA-F]{64}$/) as `0x${string}`,
    rpcUrl: need('RPC_URL', /^https?:\/\/\S+$/, deployment?.rpcUrl),
    board: address('BOARD_ADDRESS', deployment?.priceBoard),
    priceSource: address('PRICE_SOURCE_ADDRESS', deployment?.priceSource),
    mainnetRpcUrls: urls,
    mainnetOracle: address('MAINNET_ORACLE', ORACLE),
    mainnetAsset: address('MAINNET_ASSET', ASSET),
    intervalMs: whole('WRITER_INTERVAL_SECONDS', 60) * 1000,
    maxPosts: whole('WRITER_MAX_POSTS', 100),
    dailyCap: coin('WRITER_DAILY_CAP_TBNB', '0.003'),
    lowBalance: coin('WRITER_LOW_BALANCE_TBNB', '0.002'),
    statusFile,
    stateFile: env.WRITER_STATE_FILE || 'writer-state.json',
  };
}
