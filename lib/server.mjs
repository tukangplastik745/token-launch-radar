// The fitting half of radar-2: everything that runs only inside main.ts, never in the page.
// It fits the size curve and the launch-odds model on the snapshot, runs the held-out term
// tests, draws the bootstrap rank ranges, and assembles the board and the dashboard's data.
// The scoring functions themselves live in lib/model.mjs, the file the dashboard also runs.

import {
  ASSUMPTIONS, MODEL_VERSION, ageDays, curveFeatures, curveValueOf, depositFor, farmEconomics,
  farmSteps, isPreToken, laneOf, money, oddsFeatures, oddsOf, setAsideReason, sigmoid, slugHash,
} from './model.mjs';

const BOOTSTRAP_REPS = 200;
const BOOTSTRAP_SEED = 20261114;
const round4 = (n) => Math.round(n * 1e4) / 1e4;

/** A deterministic 32-bit PRNG (mulberry32): the bootstrap's only source of randomness. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
function huberFit(X, y, ridge = 0) {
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

/** The live protocols a size curve can be fitted on: a market cap and a TVL, both positive. */
export function anchorsOf(protocols) {
  return protocols.filter((p) => typeof p.mcap_usd === 'number' && p.mcap_usd > 0 && p.tvl_usd > 0);
}

/** Fit the size curve on the given anchors with the given extra terms. */
function fitCurveOn(anchors, asOf, terms) {
  return huberFit(anchors.map((p) => curveFeatures(p, asOf, terms)), anchors.map((p) => Math.log(p.mcap_usd)));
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

/**
 * The size curve's term tests: each candidate term is tried on top of the terms kept so far
 * and kept only when it lowers the held-out median fold miss on BOTH splits. The placebo
 * term, pure slug noise, is held to the same rule and is never kept.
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
  let current = base;
  for (const term of ['growth', 'age', 'placebo']) {
    const withTerm = run([...kept, term]);
    const passes = withTerm.det < current.det && withTerm.wf < current.wf;
    const isKept = passes && term !== 'placebo';
    trials.push({ term, det: withTerm.det, wf: withTerm.wf, kept: isKept });
    if (isKept) {
      kept = [...kept, term];
      current = withTerm;
    }
  }
  return { base, trials, kept_terms: kept, flat: { det: flat(detTest), wf: flat(wfTest) }, anchors: anchors.length };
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

/** The categories the odds model uses, in the order its coefficient vector carries them. */
export function categoriesOf(protocols) {
  return [...new Set(protocols.map((p) => p.category).filter((c) => typeof c === 'string'))].sort();
}

/**
 * Seeded bootstrap rank ranges: refit both models on resampled data 200 times and record
 * each ranked protocol's 5th and 95th percentile rank. One seeded generator drives every
 * draw, in a fixed order, so the ranges are the same on every run.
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
  const validation = { curve: curveVal, odds: oddsValidation(protocols, snapshot.as_of, categories, oddsBeta) };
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
