// Token Launch Radar model, radar-4: one implementation, two homes. main.ts fits the model
// with lib/server.mjs and copies THIS file into the dashboard as model.js (exports stripped),
// so the page runs the same scoring functions and recomputes every row live. Nothing here
// reads the clock or an unseeded random source, so two runs write byte-identical output.
//
// Every protocol sits in exactly one lane: live (a token is on record), ranked (no token on
// record, and not a bridge, staked or wrapped form of a traded token, an exchange product or
// a versioned pool), or set aside with a reason. Two fits are made on the snapshot's own
// figures: a robust (Huber) log-log size curve on the live protocols that carry a market
// cap, and a ridge logistic model of "a token is on record" fitted by IRLS on the
// launch-eligible peers only — the live and ranked lanes — from log TVL, age, growth and
// category, and reported out-of-fold (see lib/server.mjs). Radar-4 adds one term to that
// odds model: an indicator for a protocol with no listing date on record, a block the age
// term alone imputes to exactly one year and so cannot price on its own record; the term
// was kept only because it improved every held-out split on two fold protocols at once
// (see lib/server.mjs). Implied value = curve value x
// launch odds. An extra curve term is kept only if it passes two held-out tests (a
// deterministic split and a walk-forward split); a placebo term drawn from the slug must
// fail, and does (see lib/server.mjs).
// Farm economics are pro-rata: an assumed community drop of 8% of the launch value, shared
// by deposit against the farm capital assumed to chase it, net of gas, capital cost and
// expected loss: a net figure, a rate per active hour, and a FARM / THIN / SKIP verdict.

export const MODEL_VERSION = 'radar-4';

/** The stated assumptions of the farm economics, printed on the page beside the verdicts. */
export const ASSUMPTIONS = {
  drop_share: 0.08,
  farmer_share: 0.15,
  capital_apr: 0.05,
  risk_rate: 0.03,
  setup_gas_usd: 4,
  weekly_gas_usd: 0.5,
  exit_gas_usd: 3,
  farm_net_min_usd: 20,
  farm_usd_per_hour_min: 4,
};

const DAY_MS = 86_400_000;

/** FNV-1a hash of a slug: the deterministic split's and the placebo term's source. */
export function slugHash(slug) {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function ageDays(asOf, listedAt) {
  if (listedAt === null || listedAt === undefined) return null;
  const a = Date.parse(asOf + 'T00:00:00Z');
  const b = Date.parse(listedAt + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function isPreToken(p) {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const BRIDGE_CATS = new Set(['Bridge', 'Canonical Bridge', 'Cross Chain Bridge']);
const STAKED_CATS = new Set(['Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** Why a pre-token protocol is set aside instead of ranked, or null when it is ranked. */
export function setAsideReason(p) {
  if (BRIDGE_CATS.has(p.category)) return 'bridge: a moved form of assets that already trade elsewhere';
  if (STAKED_CATS.has(p.category)) return 'staked or wrapped form of a token that already trades';
  if (p.category === 'CEX') return 'exchange product, not a protocol launch candidate';
  if (WRAPPED_WORD.test(p.name)) return 'name marks it as a staked or wrapped form of a traded token';
  if (VERSIONED.test(p.name)) return 'a versioned pool of another protocol, not a launch of its own';
  for (const e of EXCHANGES) if (p.name === e || p.name.startsWith(e + ' ')) return 'begins with an exchange name: an exchange product';
  return null;
}

/** The lane every protocol belongs to: 'live', 'ranked' or 'aside'. */
export function laneOf(p) {
  if (!isPreToken(p)) return 'live';
  return setAsideReason(p) === null ? 'ranked' : 'aside';
}

export function clipGrowth(p) {
  const g = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  return Math.min(120, Math.max(-60, g));
}

export function ageYears(p, asOf) {
  const a = ageDays(asOf, p.listed_at);
  return (a === null ? 365 : a) / 365;
}

/** The size curve's feature row for one protocol, under a set of extra terms. */
export function curveFeatures(p, asOf, terms) {
  const v = [1, Math.log(p.tvl_usd)];
  if (terms.includes('growth')) v.push(clipGrowth(p) / 100);
  if (terms.includes('age')) v.push(Math.log1p(ageYears(p, asOf)));
  if (terms.includes('placebo')) v.push(slugHash('placebo:' + p.slug) / 4294967296 - 0.5);
  return v;
}

/** A protocol's curve value under a fitted curve: exp(beta . features(TVL, kept terms)). */
export function curveValueOf(p, curve, asOf) {
  const x = curveFeatures(p, asOf, curve.terms);
  return Math.exp(x.reduce((acc, xi, j) => acc + curve.beta[j] * xi, 0));
}

/**
 * The odds model's feature row: intercept, size, age, growth, one column per category, and a
 * final column that is 1 when the protocol has no listing date on record. Age alone imputes
 * such a protocol to exactly one year (see ageYears), which hides a block of 96 peers whose
 * own record — almost always already carrying a token — the fit could not price; the column
 * lets it. The absence of the date is a field of the protocol's own record, known at scoring
 * time; it is no part of the label, which is the token on record (mcap, gecko id, symbol).
 */
export function oddsFeatures(p, asOf, categories) {
  const v = [1, (Math.log(p.tvl_usd) - 18) / 2, Math.log1p(ageYears(p, asOf)), clipGrowth(p) / 100];
  for (const c of categories) v.push(p.category === c ? 1 : 0);
  v.push(p.listed_at === null || p.listed_at === undefined ? 1 : 0);
  return v;
}

export function sigmoid(z) {
  const c = Math.max(-30, Math.min(30, z));
  return 1 / (1 + Math.exp(-c));
}

export function oddsOf(p, asOf, categories, beta) {
  const x = oddsFeatures(p, asOf, categories);
  return sigmoid(x.reduce((acc, xi, j) => acc + beta[j] * xi, 0));
}

/** The deposit a farm position of this protocol is sized at, from its TVL. */
export function depositFor(tvl) {
  if (tvl >= 1e9) return 2000;
  if (tvl >= 2.5e8) return 1000;
  if (tvl >= 5e7) return 500;
  if (tvl >= 1e7) return 300;
  return 250;
}

/** How long a position is held, from the protocol's age: younger ones get a longer window. */
export function holdDaysFor(age) {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

const round2 = (n) => Math.round(n * 100) / 100;
export const money = (n) => Math.round(n);

/**
 * The farm economics of one ranked protocol at a given deposit: the pro-rata expected reward
 * (launch odds x curve value x the drop share x the deposit's share of the assumed farm
 * capital), net of cash gas, the capital's opportunity cost and an expected-loss allowance.
 */
export function farmEconomics(curveValue, odds, tvl, age, deposit) {
  const A = ASSUMPTIONS;
  const hold = holdDaysFor(age);
  const weeks = Math.ceil(hold / 7);
  const cashCosts = A.setup_gas_usd + A.weekly_gas_usd * weeks + A.exit_gas_usd;
  const capitalCost = deposit * A.capital_apr * (hold / 365);
  const expectedLoss = deposit * A.risk_rate * (hold / 365);
  const share = deposit / (A.farmer_share * tvl);
  const expectedGross = odds * curveValue * A.drop_share * share;
  const net = expectedGross - cashCosts - capitalCost - expectedLoss;
  const hours = 0.5 + weeks * (10 / 60) + 0.25;
  const usdPerHour = net / hours;
  const verdict = net >= A.farm_net_min_usd && usdPerHour >= A.farm_usd_per_hour_min ? 'FARM' : net > 0 ? 'THIN' : 'SKIP';
  return {
    deposit_usd: deposit, hold_days: hold, weeks,
    cash_costs_usd: round2(cashCosts), capital_cost_usd: round2(capitalCost), expected_loss_usd: round2(expectedLoss),
    share, expected_gross_usd: round2(expectedGross), net_usd: round2(net),
    hours: round2(hours), usd_per_hour: round2(usdPerHour), verdict,
  };
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p) {
  return p.chains.length > 0 ? p.chains[0] : 'its main chain';
}

/** The category's core action, in words a farmer can follow. */
function actionFor(p, deposit, chain) {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'Supply $' + deposit + ' of USDC to ' + name + ' on ' + chain + ' as lending collateral and keep the position open';
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return 'Provide $' + deposit + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open';
  if (c.includes('bridge')) return 'Bridge $' + deposit + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app';
  if (c.includes('staking') || c.includes('restak')) return 'Stake $' + deposit + ' of the chain staking asset through ' + name + ' and keep the receipt token in the same wallet';
  if (c.includes('perpetual') || c.includes('derivative')) return 'Deposit $' + deposit + ' of USDC as margin on ' + name + ' and open one small hedged trade';
  if (c.includes('prediction')) return 'Fund $' + deposit + ' and place one market position on ' + name + ' that you are willing to hold to settlement';
  if (c.includes('curator') || c.includes('allocator')) return 'Deposit $' + deposit + ' into a ' + name + ' vault on ' + chain + ' and keep the vault shares';
  if (c.includes('stable')) return 'Mint or deposit $' + deposit + ' of the stable asset through ' + name + ' on ' + chain;
  if (c.includes('rwa')) return 'Mint $' + deposit + ' of the yield asset ' + name + ' issues on ' + chain + ' and hold it';
  if (c.includes('insurance')) return 'Buy $' + deposit + ' of cover from ' + name + ' on ' + chain + ' and keep the policy active';
  return 'Deposit $' + deposit + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open';
}

/** A step as one string: the action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step) {
  let s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
  if (s.length > 600) s = s.slice(0, 596) + '...';
  if (s.length < 20) s = s + ' Hold the position and check the protocol page weekly.';
  return s;
}

const usd0 = (n) => '$' + Math.round(n).toLocaleString('en-US');

/**
 * A protocol's farm plan: ten concrete steps whose figures are the row's own economics,
 * derived from its category, chains, TVL and age, never from a hand-written list of names.
 */
export function farmSteps(p, econ, odds, curveValue) {
  const chain = chainOf(p);
  const dep = econ.deposit_usd;
  const steps = [
    { text: 'Set up a fresh wallet that holds only the funds for this farm, keep its seed phrase offline, and fund it with ' + usd0(dep) + ' plus a small gas buffer on ' + chain, cost: 'about $' + ASSUMPTIONS.setup_gas_usd + ' of gas to fund and approve', time: '10 minutes' },
    { text: 'Open ' + p.name + ' only from its official site or its verified listing, and check the contract address on ' + chain + ' against the one its own documentation publishes before approving anything', cost: 'nothing to verify, and it is the step that prevents most losses', time: '5 minutes' },
    { text: actionFor(p, dep, chain), cost: usd0(dep) + ' of capital plus about $1 of gas on ' + chain, time: '15 minutes to set up' },
    { text: 'Make a second, different qualifying action in the same week, such as a borrow against the position, a swap inside the app, a vote, or a second deposit, so the wallet shows real use rather than one deposit', cost: 'about $1 of gas', time: '10 minutes' },
    { text: 'Repeat one qualifying action every week for ' + econ.weeks + ' weeks; the radar costed ' + econ.weeks + ' weekly actions at $' + ASSUMPTIONS.weekly_gas_usd + ' of gas each', cost: 'about $' + (ASSUMPTIONS.weekly_gas_usd * econ.weeks).toFixed(2) + ' of gas in all', time: '10 minutes a week' },
    { text: 'Hold the position for at least ' + econ.hold_days + ' days so the activity spans more than one activity snapshot; withdrawing early is the most common way a farm earns nothing', cost: 'the ' + usd0(dep) + ' stays in the position, an opportunity cost of about ' + usd0(econ.capital_cost_usd), time: econ.hold_days + ' days' },
    { text: 'The economics, stated plainly: at the fitted curve value of ' + usd0(curveValue) + ' and launch odds of ' + Math.round(odds * 100) + '%, a ' + usd0(dep) + ' deposit is a ' + (econ.share * 100).toFixed(3) + '% share of the farm capital the model assumes, worth about ' + usd0(econ.expected_gross_usd) + ' in expectation before costs', cost: 'an expectation, not a promise: most single farms pay less, a few pay far more', time: '2 minutes to read' },
    { text: 'Budget the risks as part of the plan: the model charges this position an expected loss of about ' + usd0(econ.expected_loss_usd) + ' for contract and market risk, and the verdict for this protocol is ' + econ.verdict + ' at ' + usd0(econ.net_usd) + ' net, about ' + usd0(econ.usd_per_hour) + ' per active hour', cost: 'never farm money whose loss would change your plans', time: '5 minutes' },
    { text: 'Check the protocol points or rewards page weekly, and claim only from the link the protocol itself publishes; never pay a fee to claim and never sign a claim on a page a stranger sent you', cost: 'no fee to check, and never pay to claim', time: '5 minutes a week' },
    { text: 'When the hold ends or a token launches, withdraw in one transaction, record the wallet, dates and every transaction hash in a farm log, and re-run this radar before deciding to farm the next protocol', cost: 'about $' + ASSUMPTIONS.exit_gas_usd + ' of gas to exit', time: '15 minutes' },
  ];
  return steps.map(stepText);
}

/** The names the dashboard's copy of this file exposes on window.RadarModel. */
export const RadarModel = {
  MODEL_VERSION, ASSUMPTIONS, ageDays, isPreToken, setAsideReason, laneOf, curveFeatures,
  curveValueOf, oddsFeatures, oddsOf, depositFor, holdDaysFor, farmEconomics, farmSteps, stepText,
};
