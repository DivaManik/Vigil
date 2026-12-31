// The price writer against the real PriceBoard, VenusPriceSource and UsEquityCalendar,
// from the root build's artifacts (`npm run build` in the repository root first). A local chain only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const program = path.join(root, 'keeper', 'src', 'price-writer.ts');
const PRICE = 384_540_000_000_000_000_000n;
/** Monday 4 January 2027, 20:40 UTC: 20 minutes before the close in New York. */
const NEAR_CLOSE = Date.UTC(2027, 0, 4, 20, 40) / 1000;
const CLOSE = Date.UTC(2027, 0, 4, 21) / 1000;

const artifact = (name: string) =>
  JSON.parse(readFileSync(path.join(root, 'artifacts', 'contracts', `${name}.sol`, `${name}.json`), 'utf8')) as {
    abi: never[];
    bytecode: `0x${string}`;
  };

describe('against the real price contracts', () => {
  it('the writer posts to the board and the price source records the close', async () => {
    const hre = await import('hardhat');
    const node = await hre.network.createServer(undefined, '127.0.0.1', 0);
    const { port, address } = await node.listen();
    let price = PRICE;
    const mainnet = createServer((request, response) => {
      request.resume();
      response.end(JSON.stringify({ result: `0x${price.toString(16).padStart(64, '0')}` }));
    });
    await new Promise<void>((resolve) => mainnet.listen(0, '127.0.0.1', resolve));
    const at = `http://127.0.0.1:${(mainnet.address() as AddressInfo).port}`;
    const dir = mkdtempSync(path.join(tmpdir(), 'writer-real-'));
    let child: ReturnType<typeof spawn> | undefined;
    try {
      const rpc = `http://${address}:${port}`;
      const { createPublicClient, createTestClient, createWalletClient, http } = await import('viem');
      const { privateKeyToAccount } = await import('viem/accounts');
      const { hardhat: local } = await import('viem/chains');
      // The first of Hardhat's published development keys: worthless anywhere but a local chain.
      const key = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as const;
      const account = privateKeyToAccount(key);
      const client = createPublicClient({ chain: local, transport: http(rpc), pollingInterval: 100 });
      const wallet = createWalletClient({ chain: local, transport: http(rpc), account });
      const time = createTestClient({ chain: local, mode: 'hardhat', transport: http(rpc) });
      await time.setNextBlockTimestamp({ timestamp: BigInt(NEAR_CLOSE) });
      await time.mine({ blocks: 1 });

      const deploy = async (abi: never[], bytecode: `0x${string}`, args: unknown[]) => {
        const hash = await wallet.deployContract({ abi, bytecode, args } as never);
        return { abi, address: (await client.waitForTransactionReceipt({ hash })).contractAddress! };
      };
      const stubAsset = await hre.artifacts.readArtifact('StubAsset');
      const asset = await deploy(stubAsset.abi as unknown as never[], stubAsset.bytecode as `0x${string}`, []);
      const real = (name: string, args: unknown[]) => deploy(artifact(name).abi, artifact(name).bytecode, args);
      const calendar = await real('UsEquityCalendar', [1n, 4n, true]);
      const board = await real('PriceBoard', [asset.address, account.address, account.address, 5_400n, 600n, 1_500n]);
      // The source takes a first price when it is made, if there is one.
      const first = await wallet.writeContract({
        address: board.address,
        abi: board.abi,
        functionName: 'post',
        args: [PRICE - 10n ** 18n],
      } as never);
      await client.waitForTransactionReceipt({ hash: first });
      // The board takes the next post no sooner than this.
      await time.increaseTime({ seconds: 600 });
      await time.mine({ blocks: 1 });
      const source = await real('VenusPriceSource', [
        board.address,
        asset.address,
        calendar.address,
        1_500n,
        600n,
        0n,
        true,
      ]);

      child = spawn(process.execPath, [program], {
        env: {
          ...process.env,
          PRICE_WRITER_PRIVATE_KEY: key,
          RPC_URL: rpc,
          BOARD_ADDRESS: board.address,
          PRICE_SOURCE_ADDRESS: source.address,
          MAINNET_RPC_URLS: `${at}/a,${at}/b`,
          WRITER_INTERVAL_SECONDS: '1',
          WRITER_STATUS_FILE: path.join(dir, 'status.json'),
          WRITER_STATE_FILE: path.join(dir, 'state.json'),
          DEPLOYMENT_FILE: path.join(dir, 'none.json'),
        },
      });
      let output = '';
      child.stdout!.on('data', (d) => (output += d));
      child.stderr!.on('data', (d) => (output += d));
      const read = (contract: typeof board, functionName: string) =>
        client.readContract({ address: contract.address, abi: contract.abi, functionName } as never);
      const deadline = Date.now() + 60_000;
      let close: readonly bigint[] = [0n, 0n];
      while (close[1] !== BigInt(CLOSE)) {
        assert.ok(Date.now() < deadline, output);
        await new Promise((r) => setTimeout(r, 200));
        close = (await read(source, 'lastClose')) as readonly bigint[];
      }
      assert.equal(close[0], 38_454n);
      assert.equal(await read(board, 'price'), PRICE);

      // A fall of 40%: full steps, each taken by the board and confirmed by the jump guard without a wait.
      price = (PRICE * 6n) / 10n;
      for (let steps = 0; (await read(board, 'price')) !== price; steps++) {
        assert.ok(steps < 5, output);
        const before = (await read(board, 'price')) as bigint;
        await time.increaseTime({ seconds: 600 });
        await time.mine({ blocks: 1 });
        const until = Date.now() + 30_000;
        let after = before;
        while (after === before || (await read(source, 'referencePrice')) !== after) {
          assert.ok(Date.now() < until, output);
          await new Promise((r) => setTimeout(r, 200));
          after = (await read(board, 'price')) as bigint;
        }
        const [, , confirmed] = (await read(source, 'peek')) as [bigint, boolean, boolean, boolean];
        assert.equal(confirmed, true);
      }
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
