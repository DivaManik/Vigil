// scripts/verify.ts against a fake explorer on this machine: for every contract the plugin must find that
// the deployed bytecode is ours and submit it with the arguments and libraries. Nothing leaves the machine.
//   VIGIL_FORK=1 npx hardhat test nodejs deploy/test/verify.test.ts
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';

import { createHardhatRuntimeEnvironment } from 'hardhat/hre';

import config from '../../hardhat.config.ts';
import { targets, verifyAll } from '../../scripts/verify-core.ts';
import { deployVigil } from '../testnet-core.ts';
import { forkSetup } from './fork.ts';

void describe('source verification', { skip: process.env.VIGIL_FORK !== '1' }, () => {
  void it('submits all ten contracts to both explorers', async () => {
    const env = await forkSetup();
    await deployVigil(env.context());

    const submitted: { url: string; body: string }[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', async () => {
        const url = request.url!;
        const reply = (status: number, value: unknown) => {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify(value));
        };
        // The plugin also reads the chain: hand those calls to the fork.
        if (url === '/rpc') {
          const call = JSON.parse(body) as { id: number; method: string; params: unknown[] };
          // The plugin refuses local chain ids, so the chain says it is 97 here.
          const result =
            call.method === 'eth_chainId'
              ? '0x61'
              : await env.provider.request({ method: call.method, params: call.params });
          return reply(200, { jsonrpc: '2.0', id: call.id, result });
        }
        if (request.method === 'POST') {
          submitted.push({ url, body });
          // Refuse, so that nothing is polled: the test is about what is submitted.
          return url.includes('/v2/verify/')
            ? reply(400, { customCode: 'test', message: 'seen', errorId: 'x' })
            : reply(200, { status: '0', message: 'NOTOK', result: 'seen' });
        }
        if (url.includes('/v2/contract/'))
          return reply(404, { match: null, creationMatch: null, runtimeMatch: null, chainId: '97', address: url });
        return reply(200, { status: '1', message: 'OK', result: [{ SourceCode: '' }] });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    const local = `http://127.0.0.1:${address.port}`;
    const hre = await createHardhatRuntimeEnvironment(
      {
        ...config,
        networks: { local: { type: 'http', chainType: 'l1', chainId: 97, url: `${local}/rpc` } },
        verify: { etherscan: { apiKey: 'test-key' }, sourcify: { apiUrl: local } },
        chainDescriptors: {
          97: { name: 'local', blockExplorers: { etherscan: { url: local, apiUrl: `${local}/api` } } },
        },
      },
      { buildProfile: 'default', network: 'local' },
    );

    // Before anything is submitted: both explorers must be the one on this machine.
    assert.equal(hre.config.chainDescriptors.get(97n)?.blockExplorers.etherscan?.apiUrl, `${local}/api`);
    assert.equal(hre.config.verify.sourcify.apiUrl, local);

    const list = targets(env.out, env.account.address);
    assert.equal(list.length, 10);
    const failures = await verifyAll(list, hre, ['etherscan', 'sourcify']);
    server.close();

    for (const target of list) {
      for (const explorer of ['verifysourcecode', '/v2/verify/']) {
        assert.ok(
          submitted.some(
            (s) => s.url.includes(explorer) && (s.url + s.body).toLowerCase().includes(target.address.toLowerCase()),
          ),
          `${target.name} was not submitted (${explorer}): ${failures.join(' | ')}`,
        );
      }
    }
  });
});
