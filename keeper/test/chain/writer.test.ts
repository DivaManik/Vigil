// The price writer as a program, against stubs on a local chain and a stand-in for the mainnet servers.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openHistory } from '../../src/history.ts';

const program = fileURLToPath(new URL('../../src/price-writer.ts', import.meta.url));
const PRICE = 384n * 10n ** 18n;

async function until(done: () => Promise<boolean>, output: () => string) {
  const deadline = Date.now() + 60_000;
  while (!(await done())) {
    assert.ok(Date.now() < deadline, output());
    await new Promise((r) => setTimeout(r, 200));
  }
}

describe('the price writer on a local chain', () => {
  it('posts the price both servers give, records the close, and stops posting when they fail', async () => {
    const hre = await import('hardhat');
    const node = await hre.network.createServer(undefined, '127.0.0.1', 0);
    const { port, address } = await node.listen();
    let mainnetDown = false;
    const mainnet = createServer((request, response) => {
      request.resume();
      response.setHeader('content-type', 'application/json');
      response.end(
        mainnetDown
          ? '{"error":{"message":"execution reverted"}}'
          : JSON.stringify({ result: `0x${PRICE.toString(16).padStart(64, '0')}` }),
      );
    });
    await new Promise<void>((resolve) => mainnet.listen(0, '127.0.0.1', resolve));
    const at = `http://127.0.0.1:${(mainnet.address() as AddressInfo).port}`;
    const dir = mkdtempSync(path.join(tmpdir(), 'writer-run-'));
    const statusFile = path.join(dir, 'status.json');
    let child: ReturnType<typeof spawn> | undefined;
    // The history starts corrupt: the writer must post all the same.
    const database = path.join(dir, 'price-history.db');
    writeFileSync(database, 'this is not a database, '.repeat(100));
    try {
      const rpc = `http://${address}:${port}`;
      const { createPublicClient, createWalletClient, http } = await import('viem');
      const { privateKeyToAccount } = await import('viem/accounts');
      const { hardhat: local } = await import('viem/chains');
      // The first of Hardhat's published development keys: worthless anywhere but a local chain.
      const key = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as const;
      const account = privateKeyToAccount(key);
      const client = createPublicClient({ chain: local, transport: http(rpc), pollingInterval: 100 });
      const wallet = createWalletClient({ chain: local, transport: http(rpc), account });
      const deploy = async (name: string, args: unknown[]) => {
        const { abi, bytecode } = await hre.artifacts.readArtifact(name);
        const hash = await wallet.deployContract({ abi, bytecode: bytecode as `0x${string}`, args });
        return { abi, address: (await client.waitForTransactionReceipt({ hash })).contractAddress! };
      };
      const board = await deploy('StubPriceBoard', [account.address]);
      const source = await deploy('StubClosing', []);
      const now = Number((await client.getBlock()).timestamp);
      const hash = await wallet.writeContract({
        address: source.address,
        abi: source.abi,
        functionName: 'setSession',
        args: [BigInt(now + 900), BigInt(now - 86_400)],
      });
      await client.waitForTransactionReceipt({ hash });

      child = spawn(process.execPath, [program], {
        env: {
          ...process.env,
          PRICE_WRITER_PRIVATE_KEY: key,
          RPC_URL: rpc,
          BOARD_ADDRESS: board.address,
          PRICE_SOURCE_ADDRESS: source.address,
          MAINNET_RPC_URLS: `${at}/a,${at}/b`,
          WRITER_INTERVAL_SECONDS: '1',
          WRITER_STATUS_FILE: statusFile,
          WRITER_STATE_FILE: path.join(dir, 'state.json'),
          DEPLOYMENT_FILE: path.join(dir, 'none.json'),
        },
      });
      let output = '';
      child.stdout!.on('data', (d) => (output += d));
      child.stderr!.on('data', (d) => (output += d));
      const read = (contract: typeof board, functionName: string) =>
        client.readContract({ address: contract.address, abi: contract.abi, functionName });

      await until(
        async () => ((await read(source, 'lastClose')) as bigint[])[1] === BigInt(now + 900),
        () => output,
      );
      assert.equal(await read(board, 'price'), PRICE);
      assert.equal(await read(board, 'posts'), 1n, 'the same price is not posted again within the hour');

      await until(
        async () => existsSync(statusFile) && /price history: .*not a database/.test(readFileSync(statusFile, 'utf8')),
        () => output,
      );
      // Removed, it is made anew, with a row for every stock.
      rmSync(database);
      const history = await openHistory(database);
      await until(
        async () => history.stocks().length === 3 && history.reference('NVDAB') !== null,
        () => output,
      );
      assert.equal(history.reference('TSLAB'), 384);

      mainnetDown = true;
      await until(
        async () => /fewer than two/.test(readFileSync(statusFile, 'utf8')),
        () => output,
      );
      assert.equal(await read(board, 'posts'), 1n);
      const status = readFileSync(statusFile, 'utf8');
      assert.ok(!output.includes(key.slice(2)) && !status.includes(key.slice(2)));
      assert.equal(JSON.parse(status).lastError, null);
      assert.equal(JSON.parse(status).historyWarning, null);
    } finally {
      // It still writes until it has ended.
      const ended = child && child.exitCode === null ? new Promise((r) => child!.once('exit', r)) : null;
      child?.kill();
      await ended;
      mainnet.close();
      await node.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
