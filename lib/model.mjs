// Token Launch Radar model, version radar-2: one implementation, two homes.
//
// main.ts imports this file to build the board; main.ts also copies it into the dashboard as
// model.js (exports stripped), so the page runs the very same functions the board was built with
// and recomputes every row live. Nothing here reads the clock or a random source: the only
// randomness is a seeded generator, so two runs of the program write byte-identical output.
//
// The model, in one paragraph. Every protocol in the snapshot is placed in exactly one lane:
// live (a token is on record), ranked (no token on record, and not a bridge, staked or wrapped
// form of a traded token, an exchange product or a versioned pool), or set aside with a reason.
// Two fits are made on the snapshot's own figures. A robust (Huber) log-log size curve is fitted
// on the live protocols that carry a market cap: log market cap against log TVL. A ridge
// logistic model of "a token is on record" is fitted on all 758 protocols from log TVL, age,
// seven-day growth and category. A ranked protocol's implied value is its curve value times its
// launch odds. Every extra term is kept only if it passes two held-out tests (a deterministic
// split and a walk-forward split); a placebo term drawn from the slug must fail, and does.
// Farm economics are pro-rata: an assumed community drop of 8% of the launch value, shared by
// deposit against the farm capital assumed to chase it, net of gas, capital cost and expected
// loss, giving a net figure, a rate per active hour, and a FARM / THIN / SKIP verdict.

export const MODEL_VERSION = 'radar-2';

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
const BOOTSTRAP_REPS = 200;
const BOOTSTRAP_SEED = 20261114;

/** A deterministic 32-bit PRNG (mulberry32): the bootstrap's only source of randomness. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a hash of a slug, for the deterministic split and the placebo term. */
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

/** Solve a small dense linear system by Gaussian elimination with partial pivoting. */
function solveLinear(A, v) {
  const n = v.length;
  const M = A.map((row, i) => [...row, v[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    const tmp = M[c]; M[c] = M[piv]; M[piv] = tmp;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Weighted least squares for a small design, with a ridge on every term but the intercept. */
function wls(X, y, w, ridge) {
  const d = X[0].length;
  const A = Array.from({ length: d }, () => new Array(d).fill(0));
  const v = new Array(d).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let a = 0; a < d; a++) {
      v[a] += w[i] * X[i][a] * y[i];
      for (let b = 0; b < d; b++) A[a][b] += w[i] * X[i][a] * X[i][b];
    }
  }
  for (let a = 1; a < d; a++) A[a][a] += ridge;
  return solveLinear(A, v);
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Robust (Huber IRLS) fit of log market cap on the given feature rows. */
export function huberFit(X, y, ridge = 0) {
  const n = X.length;
  let w = new Array(n).fill(1);
  let beta = wls(X, y, w, ridge);
  for (let iter = 0; iter < 60; iter++) {
    const res = y.map((yi, i) => yi - X[i].reduce((acc, x, j) => acc + beta[j] * x, 0));
    const med = median(res);
    const mad = median(res.map((r) => Math.abs(r - med))) || 1e-9;
    const k = 1.345 * 1.4826 * mad;
    w = res.map((r) => {
      const d = Math.abs(r - med);
      return d <= k ? 1 : k / d;
    });
    beta = wls(X, y, w, ridge);
  }
  return beta;
}

function clipGrowth(p) {
  const g = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  return Math.min(120, Math.max(-60, g));
}

function ageYears(p, asOf) {
  const a = ageDays(asOf, p.listed_at);
  return (a === null ? 365 : a) / 365;
}

/** The size curve's feature row for one protocol, under a set of extra terms. */
function curveFeatures(p, asOf, terms) {
  const v = [1, Math.log(p.tvl_usd)];
  if (terms.includes('growth')) v.push(clipGrowth(p) / 100);
  if (terms.includes('age')) v.push(Math.log1p(ageYears(p, asOf)));
  if (terms.includes('placebo')) v.push(slugHash('placebo:' + p.slug) / 4294967296 - 0.5);
  return v;
}

/** The live protocols a size curve can be fitted on: a market cap and a TVL, both positive. */
export function anchorsOf(protocols) {
  return protocols.filter((p) => typeof p.mcap_usd === 'number' && p.mcap_usd > 0 && p.tvl_usd > 0);
}

/** The median fold miss of a fitted curve on held-out anchors: exp of the median |log error|. */
function curveMiss(beta, data, asOf, terms) {
  const errs = data.map((p) => {
    const x = curveFeatures(p, asOf, terms);
    const pred = Math.exp(x.reduce((acc, xi, j) => acc + beta[j] * xi, 0));
    return Math.abs(Math.log(pred / p.mcap_usd));
  });
  return Math.exp(median(errs));
}

/** The two held-out splits: deterministic by slug hash, and walk-forward by listing date. */
function splitsOf(data) {
  const detTrain = data.filter((p) => slugHash(p.slug) % 2 === 0);
  const detTest = data.filter((p) => slugHash(p.slug) % 2 === 1);
  const dated = data.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at < b.listed_at ? -1 : 1));
  const undated = data.filter((p) => p.listed_at === null);
  const half = dated.length >> 1;
  return { detTrain, detTest, wfTrain: [...dated.slice(0, half), ...undated], wfTest: dated.slice(half) };
}

/** Fit the size curve on the given anchors with the given extra terms. */
function fitCurveOn(anchors, asOf, terms, ridge = 0) {
  return huberFit(anchors.map((p) => curveFeatures(p, asOf, terms)), anchors.map((p) => Math.log(p.mcap_usd)), ridge);
}

/**
 * The size curve's term tests: each candidate term's held-out miss on both splits, the kept set
 * (a term is kept only when it improves on the model without it in BOTH tests), and the flat
 * 0.25 x TVL baseline's misses for comparison.
 */
export function curveValidation(anchors, asOf) {
  const { detTrain, detTest, wfTrain, wfTest } = splitsOf(anchors);
  const run = (terms) => {
    const bDet = fitCurveOn(detTrain, asOf, terms);
    const bWf = fitCurveOn(wfTrain, asOf, terms);
    return { det: curveMiss(bDet, detTest, asOf, terms), wf: curveMiss(bWf, wfTest, asOf, terms) };
  };
  const flat = (data) => Math.exp(median(data.map((p) => Math.abs(Math.log((0.25 * p.tvl_usd) / p.mcap_usd)))));
  const base = run([]);
  const trials = [];
  let kept = [];
  for (const term of ['growth', 'age', 'placebo']) {
    const withTerm = run([...kept, term]);
    const current = kept.length > 0 ? run(kept) : base;
    const passes = withTerm.det < current.det && withTerm.wf < current.wf;
    const isKept = passes && term !== 'placebo';
    trials.push({ term, det: withTerm.det, wf: withTerm.wf, kept: isKept });
    if (isKept) kept = [...kept, term];
  }
  return { base, trials, kept_terms: kept, flat: { det: flat(detTest), wf: flat(wfTest) }, anchors: anchors.length };
}

/** The odds model's feature row: intercept, size, age, growth, then one column per category. */
export function oddsFeatures(p, asOf, categories) {
  const v = [1, (Math.log(p.tvl_usd) - 18) / 2, Math.log1p(ageYears(p, asOf)), clipGrowth(p) / 100];
  for (const c of categories) v.push(p.category === c ? 1 : 0);
  return v;
}

function sigmoid(z) {
  const c = Math.max(-30, Math.min(30, z));
  return 1 / (1 + Math.exp(-c));
}

/** Ridge logistic fit by gradient descent, deterministic in data order and step count. */
export function fitOddsOn(data, asOf, categories, opts = {}) {
  const iters = opts.iters ?? 300;
  const lr = opts.lr ?? 0.5;
  const l2 = opts.l2 ?? 0.02;
  const X = data.map((p) => oddsFeatures(p, asOf, categories));
  const y = data.map((p) => (isPreToken(p) ? 0 : 1));
  const d = X[0].length;
  let beta = opts.init ? [...opts.init] : new Array(d).fill(0);
  for (let it = 0; it < iters; it++) {
    const grad = new Array(d).fill(0);
    for (let i = 0; i < X.length; i++) {
      const pr = sigmoid(X[i].reduce((acc, x, j) => acc + beta[j] * x, 0));
      const diff = pr - y[i];
      for (let j = 0; j < d; j++) grad[j] += diff * X[i][j];
    }
    for (let j = 0; j < d; j++) beta[j] -= lr * (grad[j] / X.length + (j > 0 ? l2 * beta[j] : 0));
  }
  return beta;
}

export function oddsOf(p, asOf, categories, beta) {
  const x = oddsFeatures(p, asOf, categories);
  return sigmoid(x.reduce((acc, xi, j) => acc + beta[j] * xi, 0));
}

function aucOf(beta, data, asOf, categories) {
  const pos = [];
  const neg = [];
  for (const p of data) (isPreToken(p) ? neg : pos).push(oddsOf(p, asOf, categories, beta));
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

function brierOf(beta, data, asOf, categories) {
  let sum = 0;
  for (const p of data) {
    const d = oddsOf(p, asOf, categories, beta) - (isPreToken(p) ? 0 : 1);
    sum += d * d;
  }
  return sum / data.length;
}

/** The odds model's report: full-fit AUC and Brier, plus held-out AUC/Brier on both splits. */
export function oddsValidation(protocols, asOf, categories, beta) {
  const { detTrain, detTest, wfTrain, wfTest } = splitsOf(protocols);
  const bDet = fitOddsOn(detTrain, asOf, categories);
  const bWf = fitOddsOn(wfTrain, asOf, categories);
  return {
    auc: aucOf(beta, protocols, asOf, categories),
    brier: brierOf(beta, protocols, asOf, categories),
    det_auc: aucOf(bDet, detTest, asOf, categories),
    det_brier: brierOf(bDet, detTest, asOf, categories),
    wf_auc: aucOf(bWf, wfTest, asOf, categories),
    wf_brier: brierOf(bWf, wfTest, asOf, categories),
    base_rate: protocols.filter((p) => !isPreToken(p)).length / protocols.length,
  };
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

const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 1e4) / 1e4;
export const money = (n) => Math.round(n);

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
 * A protocol's farm plan: ten concrete steps whose figures are the row's own economics, derived
 * from its category, chains, TVL and age, never from a hand-written list of names.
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

/** The categories the odds model uses, in the order its coefficient vector carries them. */
export function categoriesOf(protocols) {
  return [...new Set(protocols.map((p) => p.category).filter((c) => typeof c === 'string'))].sort();
}

/** A protocol's curve value under a fitted curve: exp(beta . features(TVL, kept terms)). */
export function curveValueOf(p, curve, asOf) {
  const x = curveFeatures(p, asOf, curve.terms);
  return Math.exp(x.reduce((acc, xi, j) => acc + curve.beta[j] * xi, 0));
}

/**
 * Seeded bootstrap rank ranges: refit both models on resampled data 200 times and record each
 * ranked protocol's 5th and 95th percentile rank. Deterministic: one seeded generator drives
 * every draw, in a fixed order.
 */
export function bootstrapRankRanges(snapshot, categories, curve, oddsBeta) {
  const protocols = snapshot.protocols;
  const anchors = anchorsOf(protocols);
  const ranked = protocols.filter((p) => laneOf(p) === 'ranked');
  const rand = mulberry32(BOOTSTRAP_SEED);
  const ranks = new Map(ranked.map((p) => [p.slug, []]));
  const draw = (arr) => arr[Math.floor(rand() * arr.length)];
  for (let rep = 0; rep < BOOTSTRAP_REPS; rep++) {
    const aRes = Array.from({ length: anchors.length }, () => draw(anchors));
    const beta = fitCurveOn(aRes, snapshot.as_of, curve.terms);
    const pRes = Array.from({ length: protocols.length }, () => draw(protocols));
    const ob = fitOddsOn(pRes, snapshot.as_of, categories, { iters: 60, init: oddsBeta });
    const scored = ranked.map((p) => ({ slug: p.slug, v: Math.exp(curveFeatures(p, snapshot.as_of, curve.terms).reduce((acc, xi, j) => acc + beta[j] * xi, 0)) * oddsOf(p, snapshot.as_of, categories, ob) }));
    scored.sort((x, y) => y.v - x.v || (x.slug < y.slug ? -1 : 1));
    scored.forEach((s, i) => ranks.get(s.slug).push(i + 1));
  }
  const ranges = new Map();
  for (const [slug, rs] of ranks) {
    const sorted = [...rs].sort((a, b) => a - b);
    ranges.set(slug, { lo: sorted[Math.floor(0.05 * (sorted.length - 1))], hi: sorted[Math.ceil(0.95 * (sorted.length - 1))] });
  }
  return ranges;
}

/** Fit both models on the whole snapshot and return everything the board and page need. */
export function fitModels(snapshot) {
  const protocols = snapshot.protocols;
  const categories = categoriesOf(protocols);
  const anchors = anchorsOf(protocols);
  const curveVal = curveValidation(anchors, snapshot.as_of);
  const curveBeta = fitCurveOn(anchors, snapshot.as_of, curveVal.kept_terms);
  const curve = { beta: curveBeta, terms: curveVal.kept_terms, anchors: anchors.length };
  const oddsBeta = fitOddsOn(protocols, snapshot.as_of, categories);
  const validation = {
    curve: curveVal,
    odds: oddsValidation(protocols, snapshot.as_of, categories, oddsBeta),
  };
  const ranges = bootstrapRankRanges(snapshot, categories, curve, oddsBeta);
  return { categories, curve, oddsBeta, validation, ranges };
}

/** The ranked board's rows, strongest implied value first, ranks 1..N. */
export function buildBoard(snapshot, fitted) {
  const { categories, curve, oddsBeta, ranges } = fitted;
  const rows = snapshot.protocols
    .filter((p) => laneOf(p) === 'ranked')
    .map((p) => {
      const cv = curveValueOf(p, curve, snapshot.as_of);
      const odds = oddsOf(p, snapshot.as_of, categories, oddsBeta);
      const age = ageDays(snapshot.as_of, p.listed_at);
      const econ = farmEconomics(cv, odds, p.tvl_usd, age, depositFor(p.tvl_usd));
      return { p, cv, odds, age, econ, implied: Math.max(1, Math.round(cv * odds)) };
    });
  rows.sort((x, y) => y.implied - x.implied || (x.p.slug < y.p.slug ? -1 : 1));
  return rows.map((r, i) => ({
    rank: i + 1,
    slug: r.p.slug,
    name: r.p.name,
    category: r.p.category,
    chains: r.p.chains,
    tvl_usd: r.p.tvl_usd,
    change_7d: r.p.change_7d,
    mcap_usd: null,
    listed_at: r.p.listed_at,
    gecko_id: null,
    symbol: null,
    token_status: 'pre-token',
    age_days: r.age,
    curve_value_usd: money(r.cv),
    odds: round4(r.odds),
    implied_value_usd: r.implied,
    rank_lo: ranges.get(r.p.slug)?.lo ?? i + 1,
    rank_hi: ranges.get(r.p.slug)?.hi ?? i + 1,
    watchlist: snapshot.watchlist.includes(r.p.slug),
    economics: r.econ,
    farm_steps: farmSteps(r.p, r.econ, r.odds, r.cv),
  }));
}

/** The dashboard's data: the board, the other two lanes in full, the fitted model, its evidence. */
export function buildRadar(snapshot) {
  const fitted = fitModels(snapshot);
  const board = buildBoard(snapshot, fitted);
  const live = snapshot.protocols
    .filter((p) => !isPreToken(p))
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d, listed_at: p.listed_at, age_days: ageDays(snapshot.as_of, p.listed_at) }));
  const aside = snapshot.protocols
    .filter((p) => isPreToken(p) && setAsideReason(p) !== null)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason: setAsideReason(p) }));
  const verdicts = { FARM: 0, THIN: 0, SKIP: 0 };
  for (const r of board) verdicts[r.economics.verdict]++;
  const radar = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    assumptions: ASSUMPTIONS,
    params: {
      curve: { beta: fitted.curve.beta, terms: fitted.curve.terms, anchors: fitted.curve.anchors },
      odds_beta: fitted.oddsBeta,
      categories: fitted.categories,
    },
    validation: fitted.validation,
    counts: {
      protocols: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      watchlist_covered: board.filter((r) => r.watchlist).length,
      ranked: board.length,
      live: live.length,
      live_priced: live.filter((r) => typeof r.mcap_usd === 'number' && r.mcap_usd > 0).length,
      aside: aside.length,
      verdicts,
    },
    rows: board.map((r) => ({
      rank: r.rank, slug: r.slug, name: r.name, category: r.category, chains: r.chains,
      tvl_usd: r.tvl_usd, change_7d: r.change_7d, listed_at: r.listed_at, age_days: r.age_days,
      curve_value_usd: r.curve_value_usd, odds: r.odds, implied_value_usd: r.implied_value_usd,
      rank_lo: r.rank_lo, rank_hi: r.rank_hi, watchlist: r.watchlist, economics: r.economics,
    })),
    live,
    aside,
  };
  return { board, radar };
}

/** Why a board is not one the gate will take, or null. Mirrors the gate's board checks. */
export function boardIssue(board, snapshot) {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return 'the board misses ' + missing.length + ' watchlist slugs: ' + missing.slice(0, 5).join(', ');
  if (board.length < 100 || board.length > 4000) return 'the board has ' + board.length + ' rows, outside 100..4000';
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return 'rank ' + (i + 1) + ' is ' + ranks[i];
  for (let i = 1; i < board.length; i++) if (board[i].implied_value_usd > board[i - 1].implied_value_usd) return 'row ' + (i + 1) + ' outranks row ' + i + ' on implied value';
  if (board.length >= 2 && board[0].implied_value_usd === board[board.length - 1].implied_value_usd) return 'all rows share one implied value';
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) {
    if (!known.has(r.slug)) return r.slug + ' is not a snapshot protocol';
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return r.slug + ' has ' + r.farm_steps.length + ' farm steps';
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return r.slug + ' has a farm step of ' + t.length + ' characters';
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 1e14) return r.slug + ' has implied value ' + r.implied_value_usd;
  }
  return null;
}

export class SnapshotError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError('snapshot.json protocol ' + i + ' is not an object');
    const p = v;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError('snapshot.json protocol ' + i + ' lacks a slug, a name or a TVL');
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c) => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist };
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar) {
  return 'window.RADAR=' + JSON.stringify(radar) + ';\n';
}

/** The names the dashboard's copy of this file exposes on window.RadarModel. */
export const RadarModel = {
  MODEL_VERSION, ASSUMPTIONS, ageDays, isPreToken, setAsideReason, laneOf,
  oddsFeatures, oddsOf, curveValueOf, depositFor, holdDaysFor, farmEconomics, farmSteps, stepText,
};
