# Future work

**Everything on this page is future work. It is not part of the submission:** the website and contracts in this
repository do not do it.

## Guest privacy

### The problem

Vigil encrypts what is in a vault, not who owns it. A vault can be linked to a person through:

- **the wallet address**, which is public in every transaction;
- **the funding of gas**: whoever pays a new wallet its first coins is visible on the chain, and our guest faucet
  learns the guest's address when it does;
- **the network IP**, which the RPC provider and other services a browser talks to can see next to that address.

### What was tried on testnet

An experiment on 2026-12-31 let a guest pay no gas (NodeReal's MegaFuel testnet paymaster) and sent the page's
requests to the RPC provider and the paymaster through the Nym mixnet.

- **Sponsored small steps worked.** A new wallet holding 0 tBNB called the test token's faucet at gas price 0:
  [transaction](https://testnet.bscscan.com/tx/0xfc72e449a073885807027e32cb3475015b641e686d57ebf98d04b98ab2b9b8f1).
  Opening a vault (1,685,000 gas) was sponsored too.
- **A whole visit did not.** The paymaster refuses a transaction with a gas limit above 2,000,000. Vigil's large
  steps (deposit, borrow, repay, withdraw and lend) asked for 2.28 to 2.74 million (the estimate plus 10%), and
  the estimate for a deposit is above the cap even without that margin. All of them were refused.
- **Nym was reachable from desktop Chrome, but slow and unstable.** Connecting took 9 to 35 seconds in the
  website, the first call to a server 6 to 25 seconds, and later calls 0.6 to 3 seconds. Single requests were
  dropped, one page load got an exit that kept timing out, and the tab crashed in two early long runs (cause not
  found).

### The honest limit

Even working in full, this route hides **only the visitor's IP from the RPC provider and the paymaster**.

- Wallets and transactions stay public on the chain, including the fact that the paymaster paid.
- Zama's relayer still sees the IP together with the wallet, so it can link the two.
- The website's own server still sees the IP.

It does not make a visitor anonymous.

### Options, all untried

- A higher gas cap per transaction at the paymaster: ask NodeReal, or use another paymaster.
- Lower gas in the contracts, or large steps split into smaller ones.
- An ERC-4337 smart account.
- A path to Zama's relayer that does not join the IP and the wallet.
- A more stable Nym client.

## A second version of the vault (v2)

The submission stays on the current vault. v2 is an experiment whose code is not in this repository.

### Purpose

The current vault already encrypts positions and robot settings. v2 aims to let a lender, or someone probing
the pool, learn less about the pool itself.

### Built and tested, on a local mock only

- Deposits into the pool and withdrawals from it are requests, settled together once per epoch (6 hours, 10
  minutes in demo mode).
- When cash is short, every withdrawal request is paid the same share.
- A small fast withdrawal, up to 1,000 test dollars, from a buffer.
- An interest rate set once per epoch from the average use of the pool.
- Caps on borrowing: per loan, per vault per day and for the whole pool per day.
- Two public yes/no checks of the pool's health.
- An optional auditor whom the owner may allow to read pool totals. The current vault lets no account do that.

v2 has never run on a live network, has had no review or audit, and the robot and the website do not support it.
The mock keeps values in cleartext, so it shows the logic and the computation limits, not the encryption.

### What it would cost users

- Waiting for an epoch before a deposit starts earning or a queued withdrawal is paid, longer if the pool is
  short.
- Borrowing caps.
- A fee for each request.

### What would still leak

- **Who and when:** who asked to supply or withdraw, and who borrowed or acted, is public; amounts are not.
- **Share paid:** someone with a large request can estimate the pool's free cash from how much of it was paid.
- **Fast withdrawals:** by emptying the buffer with several accounts, someone learns which size step it is
  refilled to.
- **Borrowing:** a refused loan still tells a borrower with enough collateral something about the free cash or the
  daily cap.
- **Rate:** the interest level stays public, and a large borrower can move the average and watch it.
- **Health checks:** repeated deposits and loans of one's own can locate the point where an answer changes.
- **Auditor:** the grant is public, and values the auditor was once allowed to read stay readable by it.

### Next

1. Planned rule changes:
   - the auditor is fixed when the vault is deployed (**not built**: today the owner can grant one later);
   - a fee of a fixed public amount for each withdrawal request;
   - a claim always pays the owner of the request;
   - anyone can call the settlement.

   The experimental code already follows the last three; they are to stay as rules.
2. A separate testnet deployment, leaving the current vault running.
3. An outside review before any use on mainnet.

No dates are promised.
