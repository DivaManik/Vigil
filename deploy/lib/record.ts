// The evidence of what a journalled run sent: each transaction with its real gas and cost, from receipts.
import { formatEther } from 'viem';

import { createSender, type SenderOptions } from './send.ts';

export const EXPLORER_TX = 'https://testnet.bscscan.com/tx/';

export async function sentRecord(options: SenderOptions) {
  const sender = createSender(options);
  const transactions = [];
  let gas = 0n;
  let cost = 0n;
  for (const step of await sender.keys('')) {
    // A step that is done is only read, never sent again.
    const receipt = await sender.send(step, async () => ({}));
    gas += receipt.gasUsed;
    cost += receipt.gasUsed * receipt.effectiveGasPrice;
    transactions.push({
      step: step.replace(/:\d+$/, ''),
      link: `${EXPLORER_TX}${receipt.transactionHash}`,
      block: Number(receipt.blockNumber),
      gasUsed: String(receipt.gasUsed),
      ...(receipt.contractAddress ? { created: receipt.contractAddress } : {}),
    });
  }
  return { transactions, gasUsed: String(gas), tbnbSpent: formatEther(cost) };
}
