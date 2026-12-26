// G6 simulation: the guest route against the real TSLAB bytecode on a local BSC testnet fork.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { parseAbi } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { GAS_GRANT, STOCK_GRANT, TSLAB, createGuestFaucet } from '../../prototypes/guest-faucet/route.js';

void describe('G6 guest faucet route (fork)', async () => {
  const { viem, networkHelpers } = await network.create({
    override: { chainId: 31337, forking: { url: 'https://bsc-testnet-rpc.publicnode.com' } },
  });
  const publicClient = await viem.getPublicClient();
  const [server] = await viem.getWalletClients();
  const freshAddress = () => privateKeyToAccount(generatePrivateKey()).address; // throwaway, never stored

  const post = (handler: (r: Request) => Promise<Response>, address: string, ip: string) =>
    handler(new Request('http://local/api/guest', { method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify({ address }) }));

  void it('sends tBNB and TSLAB to a new wallet, rate limits, and says when empty', async () => {
    const handler = createGuestFaucet({ publicClient, walletClient: server! });
    const guest = freshAddress();
    const first = await post(handler, guest, '10.0.0.1');
    assert.equal(first.status, 200);
    assert.equal(await publicClient.getBalance({ address: guest }), GAS_GRANT);
    const stock = await publicClient.readContract({
      address: TSLAB,
      abi: parseAbi(['function balanceOf(address) view returns (uint256)']),
      functionName: 'balanceOf',
      args: [guest],
    });
    assert.equal(stock, STOCK_GRANT);

    assert.equal((await post(handler, guest, '10.0.0.2')).status, 429); // same wallet
    assert.equal((await post(handler, freshAddress(), '10.0.0.1')).status, 429); // same IP
    assert.equal((await post(handler, 'not-an-address', '10.0.0.3')).status, 400);

    await networkHelpers.setBalance(server!.account.address, GAS_GRANT);
    const empty = await post(handler, freshAddress(), '10.0.0.4');
    assert.equal(empty.status, 503);
    console.log(`G6 local: 200 then 429/429/400/503; guest got ${GAS_GRANT} wei and ${STOCK_GRANT} TSLAB units`);
  });
});
