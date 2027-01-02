# Vigil web

The website. The committed deployment file names the BSC testnet vault, so it runs on the chain (see "The chain
adapter" below). With no vault address it runs on a **preview adapter**: everything lives in memory in the browser
tab, nothing is on chain, and every page says so. All tokens, the savings ledger and the buyer of sold shares are
mocks.

```
npm ci
npm test          # preview adapter, calendar, main UI flows, rule drift against ../sim
npm run test:chain   # chain adapter; needs the local chain described below
npm run build
npm start         # http://localhost:3000
npm run data      # refresh the copied rules, simulation results and mainnet evidence from ../sim and ../docs
npm run screenshots   # needs `npm start -- -p 3117` running and Microsoft Edge (BROWSER_CHANNEL=chrome also works)
```

## The design

The look follows the owner's mockup (`../Vigil-mockup/`, not in the repository). Two root layouts keep the two
looks apart: `src/app/(landing)` is the concrete wall with the 3D robot (`src/components/world/`), `src/app/(site)`
is the app on the sunset picture (`src/lib/sky.js`). The third-party font, textures and studio light, with their
licences, are listed in [`ASSETS.md`](ASSETS.md). `node scripts/design-shots.mjs` saves the site
beside the mockup into `.screenshots/design/` (practice build, `npm start -- -p 3117`).

## Walkthrough for screen recording

```
npm run walkthrough          # rehearsal on the local node (start it first, as for the chain tests)
BASE_URL=https://… VIDEO=1 npm run walkthrough   # a deployment: real transactions from a new guest wallet
```

Off camera it first prepares two guest wallets (test shares wrapped, vaults opened, the second one already
borrowing), then records the video's scenes at 1920x1080: 2:39 on the local chain. It writes
`.screenshots/walkthrough/scenes.txt` with the time of every step and marks each wait longer than 4 s, so it can
be cut from a slower chain's recording. `VIDEO=1` also records a `.webm`; run `npx playwright-core install ffmpeg`
once first. `PACE`, `ZOOM`, `HEADED` and `EXPLORER_URL` are described at the top of `scripts/walkthrough.mjs`. A
local run is labelled "rehearsal, not evidence" on every frame. On a deployment each run takes two grants from the
guest faucet, and the demo switches move the price for every visitor until the script ends the scenario or an hour
has passed.

## Guest wallet

"Launch the app" (and the app's own "Connect" keys) open a menu: "Try as guest" or "Connect wallet". Nothing starts
before one is chosen, and from the front page the app opens only after the choice (with your own wallet: once it
is connected and on the right network).

"Disconnect", in the wallet menu, signs out of the site only and holds after a reload. Guest keys stay in the browser, so
"Try as guest" brings the same wallet back. It waits while a transaction is under way.

"Try as guest" and "New guest wallet" make real testnet wallets in the browser and ask `POST /api/guest` for 0.006 tBNB and
10 TSLAB. Only the address is sent. The keys are
kept in this browser's storage (clearing site data loses them). Copy `.env.example` to `.env.local` to switch the route on; without a key
it answers that the faucet is off and sends nothing.

Limits per day (UTC): 1 per address, 10 per IP (IPv6 by /64), 50 in total; change them with
`GUEST_LIMIT_PER_ADDRESS`, `GUEST_LIMIT_PER_IP` and `GUEST_LIMIT_TOTAL`.
**On serverless hosting they need a shared store with an atomic increment**: a Redis database reached over
Upstash's REST API (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`). Without it the route stays off,
unless `GUEST_LIMITS_IN_MEMORY=1` says there is a single long-running process. IP addresses are stored only as
a keyed hash that changes daily, and expire after two days. The IP comes from `x-real-ip` or the last
`x-forwarded-for` entry, so the host's proxy must set one of them; with no proxy a caller can forge it and
only the total cap holds. Two instances sending at once can collide on a nonce; the send is retried.

## Where things are

| Path | Content |
|---|---|
| `src/content/copy.ts` | Sentences and public numbers that are likely to change |
| `src/lib/vigil/types.ts` | `VigilClient`, the only interface the UI uses for vault and pool actions |
| `src/lib/vigil/preview.ts` | The in-memory implementation |
| `src/lib/vigil/rules/` | Generated copy of `../sim/src/vigil.ts` and `rates.ts`; do not edit |
| `src/lib/guest/` | Guest wallet: browser side, faucet route logic, limits |
| `src/components/` | One file per screen; `ui.tsx` holds the shared keys and hidden values, `frame.tsx` the menu and notes |
| `src/lib/wallet.tsx` | "Connect wallet": connect and switch to chain 97 only, no transactions |

## The chain adapter

`src/lib/chain/deployment.json` is the one deployment file (`chainId`, `rpcUrl`, `vault`). While `vault` is empty
the site is the preview above. With a vault address it runs `src/lib/chain/client.ts` instead, and shows no
preview data or preview wording. The other contract addresses are read from the vault. `rpcUrl` is shipped to
the browser, so it must not contain an API key.

Guest wallets sign in the browser. The user's own wallet confirms each step and is asked to switch to BSC
Testnet (97). "Check my loan now" runs the five steps for the connected wallet's vault only.

### Testing it against a local chain

The contracts of `../contracts`, deployed on the fhevm mock with stand-ins for the test tokens and Venus's
oracle (`chain/contracts/TestDoubles.sol`). The harness uses the root packages, which are installed in WSL here:

```sh
cd web/chain && node prepare.mjs && npx hardhat build && npx hardhat node   # leave running
cd web && npm run test:chain        # the adapter
cd web && npm run e2e:chain         # the screens in Edge: guest wallet and injected wallet, at two widths
cd web && npm run checklist:chain   # the owner's checklist items 3-16, 18, 19 and 22 in Edge
```

The browser runs build with `NEXT_PUBLIC_LOCAL_VAULT` set, which can select only the local chain (31337).
Run `npm run build` again afterwards before serving the site. Screenshots and the checklist's
`results.json` go to `.screenshots/`.

"Check my loan now" does for one wallet what `keeper/` does for all: it books the savings ledger's yield, ticks
the wallet's vault and books its lender interest.

### SDK versions

`@zama-fhe/sdk` 3.10.0 (pinned) bundles `@fhevm/sdk` 0.13.9. The repository's contracts and mock use
`@fhevm/solidity` 0.14.9 and `@fhevm/hardhat-plugin-v3` 0.14.2. Checked locally: encryption with input proofs,
confidential transfers, user decryption and a refused decryption by another key all work. One adjustment is
needed for the local mock only: the SDK's `hardhat` preset names another mock's gateway chain id and verifying
contracts, so the tests read them from the chain (`eip712Domain()`). The BSC testnet preset matches what is
deployed on chain 97.

### Zama's key files

Hiding a value needs Zama's public key (33 KB) and CRS (4.6 MB), which sit on Amazon S3. On 29 December 2026,
from one network, the CRS download often stopped partway and never ended (curl 4 of 8, Chrome 5 of 8), and the SDK
waits on it for ever. So the site's server fetches both, picking up where a download stops (`src/lib/fhe-key`), and
gives them to the SDK through its `fheEncryptionKey` option. A whole download is kept in `.cache/fhe-key`. They are served at `/api/fhe-key` and fetched when the
server starts. The SDK still checks them against the chain. A wait with nothing sent ends after 90 seconds.

On a serverless host the file is sent as a stream, because a response sent whole is capped (4.5 MB on Vercel, under the
4.6 MB of the CRS). Where the disk is read-only nothing is kept on it, and each new server instance downloads the files
again. The site is hosted on Vercel at <https://vigil-testnet.vercel.app>; hiding values worked there on 2027-01-02.

### Price and market hours

The share price follows the Venus price on BNB Chain mainnet, copied to the test network by our own robot, its only
writer; if it is too old, new loans wait until it is back. While the market is open the limit is about 41%, 35% or 30%
of value, by the robot's caution setting. New loans while the US market is closed are capped at 30% of your shares' value,
because shares cannot be sold until it reopens, counted at the lower of the closing price and the price now. A price gap of more than 70% before the open could still cause a loss
that the reserve may not fully cover.

### The price chart

The Borrow page draws the recorded Venus mainnet price from `/api/price-history` (`docs/price-history.md`). Where no
store is set, `npm run price-history` copies the history from the price writer's server once a minute into
`.cache/price-history.json` (`npm run local` does the same and starts the built site on 3000). It reads over ssh, read
only, with settings in the git-ignored `.env.history`; the route finds the file through `PRICE_HISTORY_FILE` in
`.env.local`.

The hosted site reads it from the store: the price writer sends the series there every 5 minutes (checked point by point
against the writer's database on 2027-01-02).

### Against BSC testnet

`node scripts/testnet-checklist.mjs <phase>` drives a built site (`npm run build`) in Edge against the deployed
contracts and Zama's relayer. **It sends real testnet transactions** from `WEB_TEST_PRIVATE_KEY` in the root `.env`,
which is also the guest faucet's key and signs for a stand-in wallet extension. The phases are written for the state
the earlier ones leave behind; each step records its transactions in `.screenshots/testnet/results.json`. A browser
pass of 2026-12-27, on the earlier vault, showed guest funding, vault, deposit, borrow, the quiet refusal, reveal, the stranger refusal,
lending, settings, repay, withdraw, and keeper passes for a gain, a repayment from savings, a 5% sale, an
emergency sale and a closed market (which that vault answered by refusing the loan).
On 2026-12-31 one new guest went through the current vault with the market closed (headless Chrome, production build
on this computer): set-up, a loan within 30%, a quiet refusal, a robot check at a test price, History, a refused
stranger, lending and taking back ([`record`](../docs/evidence/testnet-d38-site-visit.json)).
On 2027-01-02 one guest on the hosted site set up a vault, borrowed, disconnected, came back and repaid
([`record`](../docs/evidence/testnet-d38-hosted-visit.json)).

### Still not tested

- A successful run with a real wallet extension. The stand-in signs in Node and never shows a prompt.
- On the hosted site: the daily limits per network address and in total (only the limit per wallet
  address was tried).
- The site across a real market reopening, and the site in the last hour before a close (the 30% limit then was
  checked by script).
- Two vaults with different caution, and the one-hour expiry of a demo switch, on testnet.

## Where the preview differs from the design

- A keeper pass runs for every preview wallet at once; on chain it is one position per pass.
- The pool starts with $5,000 of seed liquidity so a guest can borrow.
- Keeper pay, its daily limits and the reserve balance are not shown; they are sealed on chain.
- No signature is requested for "Show my numbers".
- The sale and the profit lock are sized together at "defend", so the "Plan the profit lock" step does nothing
  of its own.
- The yield pause switches rates at once. In the contract a span in which the funding ran out gets the paused
  lender tier as a whole, and so does the first span after new funding (vault-spec section 3).
