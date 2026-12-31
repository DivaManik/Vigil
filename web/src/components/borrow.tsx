"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { START_KEY, useGuest, useTryAsGuest } from "@/components/frame.tsx";
import { PriceHistory } from "@/components/price-history.tsx";
import { Line, SHARE } from "@/components/price-line.tsx";
import { Stranger } from "@/components/privacy.tsx";
import { Robot } from "@/components/robot.tsx";
import { Amount, type AmountProps, Button, Choose, count, Hero, Icon, type IconName, Mask, money, More, Roll, Secret, Tech, usd } from "@/components/ui.tsx";
import { BORROW_LIMIT_NOTE, CHAIN_PROBLEMS, HEALTH_MEANING, MOCK_BUYER, MOCK_SAVINGS, PRETEND_NOTE, PRICE_OLD, PRICE_UNSURE, RATE_UNREAD, SAVINGS_WARNING, WHY_LOWER_CLOSED, WHY_LOWER_CLOSING } from "@/content/copy.ts";
import { DEPLOYMENT } from "@/lib/chain/deployment.ts";
import { useClient, useReveal, useVigil } from "@/lib/vigil/context.tsx";
import { borrowRoom, termsOf } from "@/lib/vigil/engine.ts";
import { borrowMost, borrowWhy, savingsWhy, unlockRoom, unlockWhy } from "@/lib/vigil/why.ts";
import type { Choice, Choices, MarketState, PublicState, VaultView } from "@/lib/vigil/types";
import { countdown, formatUnits6, percent } from "@/lib/vigil/units.ts";
import { UseMyWallet } from "@/lib/wallet.tsx";

const TRIGGER = ["10%", "20%", "30%"];
const CAUTION = ["Balanced", "Careful", "Very careful"];
const LIMIT = ["41%", "35%", "30%"];
const SHARE_UNIT = 1_000_000n;
/** The robot setting chosen on the setup screen, until the reload that forgets it. */
const chosen = new Map<string, Choice>();
const DEFAULT: Choices = { trigger: 1, share: 1, caution: 0 };

const whole = (b: bigint) => (b >= 10_000n ? String(Math.floor(Number(b) / 1e4) / 100) : null);
/** To a thousandth of a share, as the figure on the key is shown. */
const whole3 = (b: bigint) => (b >= 1_000n ? String(Number(b / 1_000n) / 1_000) : null);
const some = (n: string) => `${n} ${n === "1" ? "share" : "shares"}`;
const less = (a: bigint, b: bigint) => (a > b ? a - b : 0n);
/** Said after a quiet refusal while the numbers are hidden: nothing private is worked out then. */
const OPEN_TO_SEE = "Press Show my numbers to see why.";

const Pick = ({ label, value, options, onChange }: { label: string; value: number; options: string[]; onChange(v: Choice): void }) => (
  <span className="pick">
    <select aria-label={label} value={value} onChange={(e) => onChange(Number(e.target.value) as Choice)}>
      {options.map((o, i) => (
        <option key={o} value={i}>{o}</option>
      ))}
    </select>
    <b aria-hidden="true">{options[value]}</b>
  </span>
);

/** What may be owed at this moment, and why it is less while the market is closed. */
function LimitNow({ market, caution }: { market: MarketState; caution?: Choice }) {
  const terms = termsOf(market);
  const why = !market.open ? WHY_LOWER_CLOSED : WHY_LOWER_CLOSING;
  let text: string;
  if (market.priceProblem) text = market.priceProblem === "old" ? PRICE_OLD : PRICE_UNSURE;
  else if (market.priceCents === 0n) text = BORROW_LIMIT_NOTE;
  else if (!terms) text = CHAIN_PROBLEMS.noClosingPrice;
  else if (terms.capped) {
    const counted = market.open ? "" : `, counted at ${usd(Number(terms.priceCents) / 100)}, the lower of the closing price and the price now`;
    text = `Right now you can owe up to 30% of what your shares are worth${counted}. ${why}`;
  } else {
    const part = caution === undefined ? "about 30% to 41% of what your shares are worth, depending on how careful your robot is" : `about ${LIMIT[caution]} of what your shares are worth`;
    text = `Right now you can owe up to ${part}.`;
  }
  return <p className="small" data-testid="limit-now">{text}</p>;
}

/** The price the loan counts with, in dollars, while a test switch moves it away from the real one. */
const testPrice = (m: MarketState) => (m.priceMultiplierBps !== null && m.priceMultiplierBps !== 10_000 ? Number(m.priceCents) / 100 : null);

/** The robot's three settings as one sentence. */
function Rules({ v, set }: { v: Choices; set(next: Choices): void }) {
  return (
    <p className="rules">
      When the price rises <Pick label="How much the price must rise" value={v.trigger} options={TRIGGER} onChange={(trigger) => set({ ...v, trigger })} />, save{" "}
      <Pick label="How much of the gain to save" value={v.share} options={SHARE} onChange={(share) => set({ ...v, share })} /> of the gain. Be{" "}
      <Pick label="How careful the robot is" value={v.caution} options={CAUTION.map((c) => c.toLowerCase())} onChange={(caution) => set({ ...v, caution })} />.
    </p>
  );
}

export function Borrow() {
  const state = useVigil();
  if (!state) return <Hero title="Borrow against your shares" lead="Reading the network…" />;
  if (!state.account) return <Start />;
  return <Wallet key={state.account.label} state={state} />;
}

const HOW: [IconName, string, string][] = [
  ["privacy", "Lock your shares", "They stay yours, in a box only you can open."],
  ["borrow", "Borrow test dollars", "How much you owe stays private too."],
  ["eye", "The robot keeps watch", "If the price falls, it steps in first. No penalty."],
];

function Start() {
  const start = useTryAsGuest();
  // "Use my wallet" on the front page lands here and asks the wallet at once.
  const [ask, setAsk] = useState(false);
  useEffect(() => {
    if (sessionStorage.getItem(START_KEY) !== "wallet") return;
    sessionStorage.removeItem(START_KEY);
    setAsk(true);
  }, []);
  return (
    <>
      <Hero big title="Borrow against your shares" lead="Keep your Tesla shares, get dollars, and let a robot guard the loan. This is practice money.">
        <div className="row">
          <Button action={start}>Try as guest</Button>
          <UseMyWallet autoStart={ask} />
        </div>
      </Hero>
      <section className="sheet how">
        {HOW.map(([icon, title, text]) => (
          <div key={title}>
            <Icon n={icon} />
            <h2>{title}</h2>
            <p>{text}</p>
          </div>
        ))}
      </section>
    </>
  );
}

// Which setup step a wallet is on. The chain cannot say whether shares were made private or locked (that is
// hidden), so this browser remembers it. The practice preview forgets everything on reload, and so does this.
const memory = new Map<string, number>();
function useStep(state: PublicState) {
  const client = useClient();
  // A step belongs to the vault it was taken on: a new deployment starts the setup again.
  const key = `vigil.setup.${DEPLOYMENT.vault}.${state.account!.label}`;
  const [stored, setStored] = useState(() => (client.preview ? (memory.get(key) ?? 0) : Number(localStorage.getItem(key)) || 0));
  const set = (step: number) => {
    setStored(step);
    if (client.preview) memory.set(key, step);
    else localStorage.setItem(key, String(step));
    if (step === 9) scrollTo(0, 0);
  };
  const step = state.hasVault
    ? stored >= 3 && stored <= 5 ? stored : 9
    : stored === 2 || stored === 3 ? stored : state.plainShares > 0n ? 2 : 1;
  return [step, set] as const;
}

/** The guest faucet is still sending this wallet its coins: a transaction of its own could not pay yet. */
function usePaying(state: PublicState) {
  return useGuest().state === "asking" && state.account!.id !== "own";
}

function Wallet({ state }: { state: PublicState }) {
  const [step, setStep] = useStep(state);
  return step === 9 ? <Dashboard state={state} /> : <Steps state={state} step={step} setStep={setStep} />;
}

function Steps({ state, step, setStep }: { state: PublicState; step: number; setStep(n: number): void }) {
  const client = useClient();
  const [choices, setChoices] = useState(DEFAULT);
  const paying = usePaying(state);
  const revealed = useReveal().values?.vault ?? null;
  // What was typed on the way here, for a first loan that fits it. The vault itself tells nobody.
  const [wrapped, setWrapped] = useState(10n * SHARE_UNIT);
  const [locked, setLocked] = useState(10n * SHARE_UNIT);
  const caution = revealed?.choices.caution ?? chosen.get(state.account!.label);
  const stock = revealed?.stock ?? (wrapped < locked ? wrapped : locked);
  // An unknown setting is taken as the most careful one, so the figure offered is never too much.
  const room = borrowRoom({ stock, debt: revealed?.debt ?? 0n, caution: caution ?? 2 }, state.market);
  const dollar = Number(room / SHARE_UNIT);
  const first = dollar >= 50 ? String(dollar - (dollar % 50)) : dollar > 0 ? String(dollar) : "";
  const terms = termsOf(state.market);
  const next = (n: number) => () => setStep(n);
  const skip = (n: number, text: string) => (
    <button type="button" className="textkey" onClick={next(n)}>{text}</button>
  );

  const body = {
    1: (
      <>
        <h1>Get free test shares</h1>
        <p className="lead">Practice copies of Tesla shares. They have no real value.</p>
        <Button action={() => client.takeTestShares()} onDone={next(2)} disabled={paying}>Get 10 test shares</Button>
        {skip(2, "I already have test shares")}
      </>
    ),
    2: (
      <>
        <h1>Make them private</h1>
        <p className="lead">After this, nobody can see how many you use.</p>
        <Amount
          unit="shares"
          button="Make private"
          say={(n) => `Make ${some(n)} private`}
          start={state.plainShares > 0n ? formatUnits6(state.plainShares < 10_000_000n ? state.plainShares : 10_000_000n, 6) : "10"}
          action={(a) => {
            setWrapped(a);
            return client.wrap(a);
          }}
          onDone={next(3)}
          hint="Others can see the number you type here. It tells them the most you could lock, not what you lock."
        />
        <p className="small">Ordinary shares in your wallet, which anyone can see: <b data-testid="plain-shares">{count(state.plainShares)}</b></p>
        {skip(3, "My shares are already private")}
      </>
    ),
    3: state.hasVault ? (
      <>
        <h1>Your vault is open</h1>
        <Button action={async () => ({ status: "done" })} onDone={next(4)}>Continue</Button>
      </>
    ) : (
      <>
        <h1>Set up your robot</h1>
        <Rules v={choices} set={setChoices} />
        <p>These settings are private.</p>
        <LimitNow market={state.market} caution={choices.caution} />
        <Button
          action={() => {
            chosen.set(state.account!.label, choices.caution);
            return client.openVault(choices);
          }}
          onDone={next(4)}
        >
          Open my vault
        </Button>
      </>
    ),
    4: (
      <>
        <h1>Lock your shares</h1>
        <p className="lead">They go into your vault. How many is private from here on.</p>
        <Amount
          unit="shares"
          button="Lock shares"
          say={(n) => `Lock ${some(n)}`}
          start="10"
          action={(a) => {
            setLocked(a);
            return client.deposit(a);
          }}
          onDone={next(5)}
        />
        {skip(5, "Skip this step")}
      </>
    ),
    5: (
      <>
        <h1>Borrow test dollars</h1>
        <LimitNow market={state.market} caution={caution} />
        {terms && (
          <p className="lead">
            With 10 shares at {usd(Number(terms.priceCents) / 100)}, that is about{" "}
            {usd(Math.round(Number(borrowRoom({ stock: 10n * SHARE_UNIT, debt: 0n, caution: caution ?? 2 }, state.market)) / 1e7) * 10)}.
          </p>
        )}
        <Amount unit="$" button="Borrow" start={first} all={revealed && whole(room)} why={(a) => (revealed ? borrowWhy(revealed, state.market, a) : OPEN_TO_SEE)} action={(a) => client.borrow(a)} onDone={next(9)} hint="Ask for too much and nothing moves. No error gives your limit away." />
        {skip(9, "Not now")}
        {!client.preview && (
          <More title="The share price over time">
            <PriceHistory testPrice={testPrice(state.market)} />
          </More>
        )}
      </>
    ),
  }[step];

  return (
    <section className="sheet setup" aria-label="Set up your loan">
      <p className="count">Step {step} of 5</p>
      <div className="walk" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((n) => (
          <i key={n} className={n <= step ? "on" : ""} />
        ))}
      </div>
      <div key={step} className="enter">{body}</div>
    </section>
  );
}

type Verb = "borrow" | "repay" | "lock" | "unlock" | "savings";
const VERBS: [Verb, string, IconName][] = [
  ["borrow", "Borrow", "borrow"],
  ["repay", "Pay back", "repay"],
  ["lock", "Lock shares", "privacy"],
  ["unlock", "Unlock shares", "unlock"],
  ["savings", "Take savings", "savings"],
];
const HEADLINE = {
  Safe: ["Your loan is safe", "It can get through a weekend."],
  Watch: ["Your loan is fine for now", "The robot would make it safer before a long market break."],
  Danger: ["Your loan is in danger", "The robot acts as soon as its rules allow."],
};

/** The amount form behind each verb. Anything taken from hidden numbers is passed only while they are open. */
function useForms(vault: VaultView | null, dollars: bigint, wrapped: bigint, market: MarketState): Record<Verb, AmountProps> {
  const client = useClient();
  const v = vault;
  const terms = termsOf(market);
  // Without a closing price nothing comes out while anything is owed. These say the rule, never a private figure.
  const stuck = !market.open && !market.priceProblem && !terms && market.priceCents > 0n;
  const noClose = "While you owe anything, nothing comes out until the market opens: tonight's closing price was not recorded. Paying back works.";
  const lower = "counted at the lower of the closing price and the price now";
  const unlockHint = stuck
    ? noClose
    : terms?.capped
      ? `Right now what stays locked must cover your loan at 30%${market.open ? "" : `, ${lower}`}.`
      : "Works as long as the rest still covers your loan.";
  return {
    borrow: {
      unit: "$", button: "Borrow", action: (a) => client.borrow(a), all: v && whole(borrowMost(v, market)),
      after: (a) => v && `You will owe ${money(v.debt + a)}.`,
      why: (a) => (v ? borrowWhy(v, market, a) : OPEN_TO_SEE),
      hint: "Ask for too much and nothing moves. No error gives your limit away.",
    },
    repay: {
      unit: "$", button: "Pay back", action: (a) => client.repay(a), all: v && whole(v.debt < dollars ? v.debt : dollars),
      after: (a) => v && `You will owe ${money(less(v.debt, a))}.`,
      hint: "No waiting and no penalty. You can always pay back.",
    },
    lock: {
      unit: "shares", button: "Lock shares", say: (n) => `Lock ${some(n)}`, action: (a) => client.deposit(a), all: v && whole(wrapped),
      after: (a) => v && `You will have ${count(v.stock + a)} shares locked.`,
      hint: "Uses shares you already made private.",
    },
    unlock: {
      unit: "shares", button: "Unlock shares", say: (n) => `Unlock ${some(n)}`, action: (a) => client.withdrawStock(a),
      all: v && (v.debt === 0n ? (v.stock > 0n ? String(Number(v.stock) / 1e6) : null) : whole3(unlockRoom(v, market))),
      after: (a) => v && (unlockWhy(v, market, a) ?? `You will have ${count(less(v.stock, a))} shares locked.`),
      why: (a) => (v ? (unlockWhy(v, market, a) ?? "By your numbers this should fit: the price or your interest may have moved. Try a little less.") : OPEN_TO_SEE),
      hint: (v && unlockWhy(v, market)) || unlockHint,
    },
    savings: {
      unit: "$", button: "Take savings", say: (n) => `Take ${n} out of savings`, action: (a) => client.withdrawSavings(a), all: v && whole(v.savings), warn: true,
      why: () => (v ? savingsWhy(v, market) : OPEN_TO_SEE),
      hint: stuck ? `${SAVINGS_WARNING} ${noClose}` : !market.open && terms ? `${SAVINGS_WARNING} While closed, your loan is checked ${lower}.` : SAVINGS_WARNING,
    },
  };
}

function Dashboard({ state }: { state: PublicState }) {
  const client = useClient();
  const values = useReveal().values;
  const paying = usePaying(state);
  const [verb, setVerb] = useState<Verb>("borrow");
  const [edit, setEdit] = useState<Choices | null>(null);
  const v = values?.vault ?? null;
  const b = values?.balances ?? null;
  const forms = useForms(v, b?.dollars ?? 0n, b?.wrappedShares ?? 0n, state.market);
  const word = !v ? ["Your loan is private", "Nobody else can open these numbers."] : v.debt === 0n ? ["You owe nothing", "Your shares are locked and ready."] : HEADLINE[v.health];
  const worried = !!v && v.debt > 0n && v.health !== "Safe";
  const price = Number(state.market.priceCents) / 100;

  return (
    <>
      <Hero
        keyed
        title={word[0]}
        lead={word[1]}
        nums={[
          ["You owe", "red", <Secret key="d" testid="debt">{() => v && <Roll value={v.debt} f={money} />}</Secret>],
          ["Shares locked", "blue", <Secret key="s" i={1} testid="collateral">{() => v && <Roll value={v.stock} f={count} />}</Secret>],
          ["Safety savings", "yellow", <Secret key="y" i={2} testid="savings">{() => v && <Roll value={v.savings} f={money} />}</Secret>],
        ]}
      />
      <section className="sheet" aria-label="Your loan">
        {!client.preview && (
          <div className="price-top">
            <PriceHistory heading="The share price over time" testPrice={testPrice(state.market)} />
          </div>
        )}
        <Choose label="What do you want to do" value={verb} onChange={setVerb} options={VERBS} />
        <div className="two">
          <div>
            {verb === "borrow" && <LimitNow market={state.market} caution={v?.choices.caution} />}
            <Amount key={verb} {...forms[verb]} />
            {verb === "lock" && (
              <More title="Need more private shares?">
                <Button line action={() => client.takeTestShares()} done="10 test shares are in your wallet." disabled={paying}>Get 10 test shares</Button>
                <p>Ordinary shares in your wallet, which anyone can see: <b>{count(state.plainShares)}</b></p>
                <Amount
                  unit="shares"
                  button="Make private"
                  say={(n) => `Make ${some(n)} private`}
                  action={(a) => client.wrap(a)}
                  done="Done. Your shares are now private."
                  hint="Others can see the number you type here. It tells them the most you could lock, not what you lock."
                />
              </More>
            )}
          </div>
          <div className="bot">
            <div className="bot-head">
              <Robot mood={worried ? "worried" : "calm"} />
              <h2>Your robot is on watch</h2>
            </div>
            {edit ? (
              <>
                <Rules v={edit} set={setEdit} />
                <div className="row">
                  <Button action={() => client.setChoices(edit)} onDone={() => setEdit(null)}>Save settings</Button>
                  <button type="button" className="btn line" onClick={() => setEdit(null)}>Cancel</button>
                </div>
              </>
            ) : (
              <>
                {v ? (
                  <p className="rules">When the price rises {TRIGGER[v.choices.trigger]}, it saves {SHARE[v.choices.share]} of the gain. It is {CAUTION[v.choices.caution]!.toLowerCase()}.</p>
                ) : (
                  <p className="rules">Its settings are private. <Mask /></p>
                )}
                <button type="button" className="btn line" onClick={() => setEdit({ ...(v?.choices ?? DEFAULT) })}>Change settings</button>
              </>
            )}
            {v?.cooldownEndsAt && v.cooldownEndsAt > state.now ? (
              <p className="small">
                The robot waits between small sales. In test mode the next one is possible in {countdown(v.cooldownEndsAt - state.now)}; normally the wait is 30 minutes.
              </p>
            ) : null}
          </div>
        </div>
        <div className="part">
          <div className="split">
            <h2>Where the robot steps in</h2>
            <Link className="btn line" href="/demo">
              <Icon n="test" />
              Try another price
            </Link>
          </div>
          <Line price={price} />
          <p className="small">{PRETEND_NOTE}</p>
        </div>
      </section>
      <section className="sheet slim">
        <More title="My wallet and interest">
          <dl className="rows">
            <div><dt>Test dollars</dt><dd><Secret testid="dollars">{() => b && <Roll value={b.dollars} f={money} />}</Secret></dd></div>
            <div><dt>Private shares, not locked</dt><dd><Secret testid="wrapped">{() => b && count(b.wrappedShares)}</Secret></dd></div>
            <div><dt>Ordinary shares, anyone can see</dt><dd data-testid="plain-shares">{count(state.plainShares)}</dd></div>
            <div><dt>You can still borrow</dt><dd><Secret testid="max-borrow">{() => v && money(borrowRoom({ ...v, caution: v.choices.caution }, state.market))}</Secret></dd></div>
            <div><dt>How safe your loan is</dt><dd><Secret testid="health">{() => v && v.health}</Secret></dd></div>
            <div><dt>Interest you pay each year</dt><dd><Secret testid="rate">{() => v && (v.borrowAprBps === null ? RATE_UNREAD : percent(v.borrowAprBps))}</Secret></dd></div>
          </dl>
          <p>{MOCK_SAVINGS} {MOCK_BUYER}</p>
        </More>
        <More title="What Safe, Watch and Danger mean">
          <ul className="plain" aria-label="What the safety levels mean">
            {(Object.keys(HEALTH_MEANING) as (keyof typeof HEALTH_MEANING)[]).map((status) => (
              <li key={status} aria-current={v?.health === status || undefined}>
                <b>{status}</b>: {HEALTH_MEANING[status]}.
              </li>
            ))}
          </ul>
        </More>
        <More title="Can anyone else read it?">
          <Stranger />
        </More>
        <Tech>
          <p>Private shares are cTSLAB, a confidential token whose balances are encrypted on chain; making them private wraps the public TSLAB token. Your vault&apos;s numbers are encrypted with Zama&apos;s FHE.</p>
        </Tech>
      </section>
    </>
  );
}
