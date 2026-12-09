// Token Launch Radar dashboard. Reads window.RADAR (data.js, written by main.ts) and
// window.RadarModel (model.js, the same file main.ts built the board with). On load the page
// refits nothing but re-evaluates everything: it recomputes every row's curve value, launch
// odds, implied value and farm verdict from the fitted coefficients and reports the count it
// reproduced in the integrity strip. No network: every byte it shows arrived in data.js.
(function () {
  'use strict';

  var DATA = window.RADAR;
  var M = window.RadarModel;
  if (!DATA || !M) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', verdict: 'all', tab: 'ranked', sort: 'rank', dir: 1, wl: false, selected: null, compare: [] };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtMoney(n) { return (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString('en-US'); }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtX(n) { return 'x' + n.toFixed(2); }

  // The page's own run of the shared model: the same functions main.ts ran, on the same inputs.
  function recompute(row) {
    var cv = M.curveValueOf(row, DATA.params.curve, DATA.as_of);
    var od = M.oddsOf(row, DATA.as_of, DATA.params.categories, DATA.params.odds_beta);
    var econ = M.farmEconomics(cv, od, row.tvl_usd, row.age_days, M.depositFor(row.tvl_usd));
    return { cv: cv, od: od, implied: Math.max(1, Math.round(cv * od)), econ: econ };
  }
  var check = { implied: 0, econ: 0, rows: DATA.rows.length };
  DATA.rows.forEach(function (r) {
    var re = recompute(r);
    if (re.implied === r.implied_value_usd) check.implied++;
    if (re.econ.verdict === r.economics.verdict && Math.abs(re.econ.net_usd - r.economics.net_usd) < 0.011) check.econ++;
  });

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function readHash() {
    var params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('verdict')) state.verdict = params.get('verdict');
    if (params.get('tab')) state.tab = params.get('tab');
    if (params.get('wl')) state.wl = params.get('wl') === '1';
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.verdict !== 'all') params.set('verdict', state.verdict);
    if (state.tab !== 'ranked') params.set('tab', state.tab);
    if (state.wl) params.set('wl', '1');
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    window.history.replaceState(null, '', next ? '#' + next : window.location.pathname + window.location.search);
  }

  function header() {
    return el('header', null,
      el('div', { class: 'top' },
        el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Launch Radar' })),
        el('div', { class: 'top-meta' },
          el('span', { text: 'Snapshot ' + DATA.as_of }),
          el('span', { text: 'DefiLlama protocol index, sealed' }),
          el('span', { text: 'Model ' + DATA.model_version })
        )
      ),
      el('div', { class: 'integrity', role: 'status' },
        'Self-check: this page re-ran the fitted model (model.js, the file the board was built with) on all ',
        el('b', { text: String(check.rows) }),
        ' ranked rows and reproduced ',
        el('b', { text: check.implied + ' implied values' }),
        ' and ',
        el('b', { text: check.econ + ' farm verdicts' }),
        ' exactly. What you read below is the model, not a picture of it.'
      )
    );
  }

  function lede() {
    var c = DATA.counts;
    var v = DATA.validation;
    var kpi = function (label, value, note) {
      return el('div', { class: 'kpi' }, el('span', { text: label }), el('b', { text: value }), el('i', { text: note }));
    };
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: 'Which pre-token protocols are worth a token, and which are worth your time' }),
        el('p', { text: 'Every one of the ' + c.protocols + ' protocols in the snapshot is accounted for: ' + c.ranked + ' ranked by implied value, ' + c.live + ' already trade and are set aside with the market\u2019s own figures, ' + c.aside + ' are set aside with a reason each. Implied value is a fitted model\u2019s claim, never a price.' })
      ),
      el('div', { class: 'kpis' },
        kpi('Watchlist covered', c.watchlist_covered + ' / ' + c.watchlist, 'the floor, fully ranked'),
        kpi('Curve held-out miss', fmtX((v.curve.base.det + v.curve.base.wf) / 2), 'vs ' + fmtX((v.curve.flat.det + v.curve.flat.wf) / 2) + ' for a flat 0.25 x TVL'),
        kpi('Odds AUC, held out', v.odds.oof_auc.toFixed(2), 'Brier ' + v.odds.oof_brier.toFixed(2) + ', 5-fold out-of-fold on ' + v.odds.n + ' peers'),
        kpi('Verdicts', c.verdicts.FARM + ' FARM', c.verdicts.THIN + ' thin, ' + c.verdicts.SKIP + ' skip, costed per protocol'),
        kpi('Bootstrap', '200 refits', 'rank ranges from refitting both models'),
        kpi('Top implied value', fmtUsd(DATA.rows[0].implied_value_usd), DATA.rows[0].name + ', rank 1')
      )
    );
  }

  function tabs() {
    var defs = [['ranked', 'Ranked board'], ['live', 'Live tokens'], ['aside', 'Set aside'], ['lab', 'Model lab']];
    return el('div', { class: 'bar' },
      el('div', { class: 'tabs' }, defs.map(function (d) {
        return el('button', { type: 'button', 'aria-pressed': state.tab === d[0] ? 'true' : 'false', text: d[1], onclick: function () { state.tab = d[0]; writeHash(); render(); } });
      })),
      el('span', { class: 'sub', text: 'Select any ranked row for its model, economics and farm plan. Tick up to three to compare.' })
    );
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.wl && !r.watchlist) return false;
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (state.verdict !== 'all' && r.economics.verdict !== state.verdict) return false;
      if (!q) return true;
      return [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'odds') { av = a.odds; bv = b.odds; }
      else if (key === 'curve') { av = a.curve_value_usd; bv = b.curve_value_usd; }
      else if (key === 'net') { av = a.economics.net_usd; bv = b.economics.net_usd; }
      else if (key === 'rank') { av = a.rank; bv = b.rank; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : 1;
    });
  }

  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var search = el('input', { type: 'search', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var catSel = el('select', { 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    catSel.addEventListener('change', function () { state.category = catSel.value; writeHash(); render(); });
    var verSel = el('select', { 'aria-label': 'Filter by verdict' },
      ['all', 'FARM', 'THIN', 'SKIP'].map(function (v) { return el('option', { value: v, text: v === 'all' ? 'All verdicts' : v, selected: v === state.verdict ? 'selected' : null }); })
    );
    verSel.addEventListener('change', function () { state.verdict = verSel.value; writeHash(); render(); });
    var wlBox = el('input', { type: 'checkbox', 'aria-label': 'Watchlist only' });
    if (state.wl) wlBox.setAttribute('checked', '');
    wlBox.addEventListener('change', function () { state.wl = wlBox.checked; writeHash(); render(); });
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { text: 'Category' }), catSel),
      el('div', { class: 'field' }, el('label', { text: 'Verdict' }), verSel),
      el('label', { class: 'check' }, wlBox, ' Watchlist only'),
      el('span', { class: 'count', text: filteredRows().length + ' of ' + DATA.rows.length + ' ranked rows shown' })
    );
  }

  function sortHeader(key, label, numeric) {
    return el('th', { scope: 'col', class: numeric ? 'num' : '' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = key === 'rank' || key === 'name' ? 1 : -1; } render(); } },
        label, state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' \u25BC' : ' \u25B2' }) : null)
    );
  }
  function badge(verdict) { return el('span', { class: 'badge ' + verdict.toLowerCase(), text: verdict }); }

  function compareStrip() {
    if (state.compare.length === 0) return null;
    var rows = state.compare.map(function (slug) { return DATA.rows.filter(function (r) { return r.slug === slug; })[0]; }).filter(Boolean);
    var head = el('tr', null, el('th', { text: '' }), rows.map(function (r) { return el('th', { text: r.name }); }));
    var line = function (label, f) { return el('tr', null, el('td', { class: 'sub', text: label }), rows.map(function (r) { return el('td', { class: 'num', text: f(r) }); })); };
    return el('section', { class: 'compare' },
      el('h2', { text: 'Side by side' }),
      el('div', { class: 'table-wrap' }, el('table', null, head,
        line('Rank (range)', function (r) { return '#' + r.rank + ' (' + r.rank_lo + '\u2013' + r.rank_hi + ')'; }),
        line('Implied value', function (r) { return fmtUsd(r.implied_value_usd); }),
        line('Curve value', function (r) { return fmtUsd(r.curve_value_usd); }),
        line('Launch odds', function (r) { return Math.round(r.odds * 100) + '%'; }),
        line('Expected net', function (r) { return fmtMoney(r.economics.net_usd); }),
        line('Per active hour', function (r) { return fmtMoney(r.economics.usd_per_hour); }),
        line('Verdict', function (r) { return r.economics.verdict; })
      ))
    );
  }

  function boardTable() {
    var list = sortedRows(filteredRows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { class: 'sub', text: 'Clear the search or pick another category or verdict to see the board again.' }),
        el('button', { class: 'button', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.verdict = 'all'; state.wl = false; writeHash(); render(); } })
      ));
    }
    var max = DATA.rows[0].implied_value_usd || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var e = r.economics;
      var cmp = el('input', { type: 'checkbox', 'aria-label': 'Compare ' + r.name });
      if (state.compare.indexOf(r.slug) >= 0) cmp.setAttribute('checked', '');
      cmp.addEventListener('click', function (ev) { ev.stopPropagation(); });
      cmp.addEventListener('change', function () {
        if (cmp.checked) { if (state.compare.length < 3) state.compare.push(r.slug); else cmp.checked = false; }
        else state.compare = state.compare.filter(function (s) { return s !== r.slug; });
        render();
      });
      var tr = el('tr', {
        'data-slug': r.slug, 'data-selected': state.selected === r.slug ? 'true' : 'false', tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'cmp-cell' }, cmp),
        el('td', { class: 'num' }, String(r.rank), el('div', { class: 'range', text: r.rank_lo + '\u2013' + r.rank_hi })),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }), r.watchlist ? el('span', { class: 'badge wl', text: 'watchlist' }) : null,
          el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: Math.round(r.odds * 100) + '%' }),
        el('td', { class: 'num', text: fmtUsd(r.curve_value_usd) }),
        el('td', null, el('div', { class: 'bar-wrap' },
          el('span', { class: 'bar-track', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', { class: 'num ' + (e.net_usd >= 0 ? 'pos' : 'neg'), text: fmtMoney(e.net_usd) }),
        el('td', null, badge(e.verdict))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { text: 'Pre-token protocols ranked by implied value: the fitted curve value times the fitted launch odds. Rank ranges are the 5th to 95th percentile over 200 bootstrap refits.' }),
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: 'Vs' }),
          sortHeader('rank', 'Rank', true), sortHeader('name', 'Protocol'), sortHeader('tvl', 'TVL', true),
          sortHeader('growth', '7d', true), sortHeader('age', 'Age', true), sortHeader('odds', 'Odds', true),
          sortHeader('curve', 'Curve value', true), sortHeader('implied', 'Implied value', true),
          sortHeader('net', 'Exp. net', true), el('th', { scope: 'col', text: 'Verdict' })
        )),
        tbody
      )
    ));
  }

  function liveTable() {
    var q = state.q.trim().toLowerCase();
    var list = DATA.live.filter(function (r) {
      if (!q) return true;
      return [r.name, r.slug, r.category].join(' ').toLowerCase().indexOf(q) >= 0;
    });
    var tbody = el('tbody');
    list.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: r.mcap_usd ? fmtUsd(r.mcap_usd) : 'on record, unpriced' }),
        el('td', { class: 'num', text: r.mcap_usd ? (r.mcap_usd / r.tvl_usd).toFixed(2) + 'x' : 'n/a' }),
        el('td', { class: 'num ' + (r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', null, el('span', { class: 'badge thin', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { text: 'Live tokens: these ' + DATA.live.length + ' protocols already have a token on record, so the board shows the market\u2019s own market cap, never a model\u2019s. The ' + DATA.counts.live_priced + ' priced ones are the anchors the size curve is fitted on.' }),
        el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', class: 'num', text: 'TVL' }), el('th', { scope: 'col', class: 'num', text: 'Market cap' }), el('th', { scope: 'col', class: 'num', text: 'MC / TVL' }), el('th', { scope: 'col', class: 'num', text: '7d' }), el('th', { scope: 'col', text: 'Token' }))),
        tbody
      )
    ));
  }

  function asideTable() {
    var byReason = {};
    DATA.aside.forEach(function (r) { byReason[r.reason] = (byReason[r.reason] || 0) + 1; });
    var tbody = el('tbody');
    DATA.aside.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: r.category || 'Other' }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'sub', text: r.reason })
      ));
    });
    return el('div', null,
      el('div', { class: 'panel' }, el('div', { class: 'body' },
        el('h2', { text: 'Set aside, with reasons' }),
        el('p', { text: 'These ' + DATA.aside.length + ' protocols record no token but are not launch candidates of their own: each is a bridge, a staked or wrapped form of a token that already trades, an exchange product, or a versioned pool. Ranking one would price another protocol\u2019s token twice.' }),
        Object.keys(byReason).sort().map(function (k) { return el('p', { text: byReason[k] + ' \u2014 ' + k }); })
      )),
      el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
        el('table', null,
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', class: 'num', text: 'TVL' }), el('th', { scope: 'col', text: 'Reason' }))),
          tbody
        )
      ))
    );
  }

  function labPanel() {
    var v = DATA.validation;
    var beta = DATA.params.curve.beta;
    var terms = DATA.params.curve.terms;
    var curveFormula = 'curve value = exp( ' + beta[0].toFixed(3) + ' + ' + beta[1].toFixed(3) + ' x log TVL' +
      (terms.indexOf('growth') >= 0 ? ' + ' + beta[2].toFixed(3) + ' x growth' : '') +
      (terms.indexOf('age') >= 0 ? ' ' + (beta[beta.length - 1] >= 0 ? '+' : '-') + ' ' + Math.abs(beta[beta.length - 1]).toFixed(3) + ' x log(1 + age in years)' : '') + ' )';
    var trialRow = function (t) {
      return el('tr', null,
        el('td', { text: t.term === 'placebo' ? 'placebo (slug noise)' : '+ ' + t.term + ' term' }),
        el('td', { class: 'num', text: fmtX(t.det) }), el('td', { class: 'num', text: fmtX(t.wf) }),
        el('td', { text: t.kept ? 'kept' : 'rejected' }));
    };
    var designRow = function (t) {
      return el('tr', null,
        el('td', { text: t.name }),
        el('td', { class: 'num', text: t.det_auc.toFixed(2) }), el('td', { class: 'num', text: t.wf_auc.toFixed(2) }),
        el('td', { class: 'num', text: t.oof_auc.toFixed(2) + ' / ' + t.oof_brier.toFixed(2) }),
        el('td', { text: t.kept ? 'kept' : 'rejected' }));
    };
    var ob = DATA.params.odds_beta;
    var catIdx = DATA.params.categories.map(function (c, i) { return { c: c, b: ob[4 + i] }; }).sort(function (a, b) { return b.b - a.b; });
    var a = DATA.assumptions;
    return el('div', null,
      el('div', { class: 'lab-grid' },
        el('section', { class: 'panel' },
          el('h2', { text: 'The value model' }),
          el('div', { class: 'formula', text: curveFormula }),
          el('div', { class: 'formula', text: 'implied value = curve value x launch odds' }),
          el('div', { class: 'body' },
            el('p', { text: 'The curve is a robust (Huber) fit of log market cap on log TVL over the ' + DATA.params.curve.anchors + ' live protocols that carry both. It replaces any flat multiple: at $10M of TVL it implies a multiple near 0.5x, at $1B near 0.08x, because the fitted slope is ' + beta[1].toFixed(2) + ', not 1.' }),
            el('p', { text: 'The odds are a ridge logistic fit (IRLS) on the ' + v.odds.n + ' launch-eligible peers \u2014 the live and ranked lanes \u2014 of whether a token is on record, from log TVL, age with no token, seven-day growth, category, and whether the record carries a listing date at all \u2014 a protocol with none is a block of its own, almost always already carrying a token, that the age term alone prices as exactly one year old. The ' + DATA.counts.aside + ' set-aside protocols are excluded by rule: each is a form of a token that already trades, so none is a launch the odds could mean. Strongest category effects: ' + catIdx.slice(0, 3).map(function (x) { return x.c + ' (+' + x.b.toFixed(2) + ')'; }).join(', ') + '; weakest: ' + catIdx.slice(-3).map(function (x) { return x.c + ' (' + x.b.toFixed(2) + ')'; }).join(', ') + '. No protocol name is an input anywhere.' })
          )
        ),
        el('section', { class: 'panel' },
          el('h2', { text: 'Held-out evidence' }),
          el('div', { class: 'body' },
            el('p', { text: 'Every extra curve term had to lower the median fold miss on two held-out splits of the anchors: a deterministic split by slug and a walk-forward split (fit on the older half, scored on the newer).' }),
            el('table', { class: 'mini' },
              el('thead', null, el('tr', null, el('th', { text: 'Curve candidate' }), el('th', { class: 'num', text: 'Split' }), el('th', { class: 'num', text: 'Walk-fwd' }), el('th', { text: 'Verdict' }))),
              el('tbody', null,
                el('tr', null, el('td', { text: 'log TVL only' }), el('td', { class: 'num', text: fmtX(v.curve.base.det) }), el('td', { class: 'num', text: fmtX(v.curve.base.wf) }), el('td', { text: 'base' })),
                v.curve.trials.map(trialRow),
                el('tr', null, el('td', { text: 'flat 0.25 x TVL (old rule)' }), el('td', { class: 'num', text: fmtX(v.curve.flat.det) }), el('td', { class: 'num', text: fmtX(v.curve.flat.wf) }), el('td', { text: 'beaten' }))
              )
            ),
            el('p', { text: 'The odds model was held to the same discipline: every design choice was scored on held-out peers (a deterministic split, a walk-forward split, and 5-fold out-of-fold, where every peer is scored by a fit that never saw it), and a choice was kept only when it improved the held-out splits together.' }),
            el('table', { class: 'mini' },
              el('thead', null, el('tr', null, el('th', { text: 'Odds design' }), el('th', { class: 'num', text: 'Split AUC' }), el('th', { class: 'num', text: 'Walk-fwd AUC' }), el('th', { class: 'num', text: 'Out-of-fold AUC / Brier' }), el('th', { text: 'Verdict' }))),
              el('tbody', null, v.odds.design.map(designRow))
            ),
            el('p', { text: 'The headline numbers are the out-of-fold ones: AUC ' + v.odds.oof_auc.toFixed(3) + ', Brier ' + v.odds.oof_brier.toFixed(3) + '. On its own training peers the shipped fit reads AUC ' + v.odds.fit_auc.toFixed(3) + ' \u2014 the kind of number radar-2 headlined; this radar headlines the held-out ones instead. The walk-forward split is the stress test: its training half carries a token rate of ' + v.odds.wf_train_base.toFixed(2) + ' and its test half ' + v.odds.wf_test_base.toFixed(2) + ', because older protocols have simply had more time to launch, so any fit on the older half over-predicts the newer one and the walk-forward Brier (' + v.odds.wf_brier.toFixed(3) + ') shows it. Its AUC is printed either way.' })
          )
        )
      ),
      el('div', { class: 'lab-grid' },
        el('section', { class: 'panel' },
          el('h2', { text: 'Farm economics, stated' }),
          el('div', { class: 'body' },
            el('p', { text: 'A launch is assumed to place ' + Math.round(a.drop_share * 100) + '% of the curve value with the community. Farm capital chasing a protocol is assumed to be ' + Math.round(a.farmer_share * 100) + '% of its TVL; a position earns pro-rata to its deposit. Costs: $' + a.setup_gas_usd + ' to set up, $' + a.weekly_gas_usd + ' of gas per weekly action, $' + a.exit_gas_usd + ' to exit, capital at ' + Math.round(a.capital_apr * 100) + '% a year, and an expected-loss allowance of ' + Math.round(a.risk_rate * 100) + '% of the deposit a year. FARM needs at least $' + a.farm_net_min_usd + ' of expected net and $' + a.farm_usd_per_hour_min + ' per active hour; THIN is any smaller positive net; the rest is SKIP. Open any protocol and move the capital slider to re-derive its verdict at your own deposit.' }),
            el('p', { text: 'Rank ranges come from 200 bootstrap refits of both models on resampled snapshot data, drawn from one seeded generator: the same ranges on every run.' })
          )
        ),
        el('section', { class: 'panel' },
          el('h2', { text: 'Take the board with you' }),
          el('div', { class: 'body' },
            el('p', { text: 'The ranked board as a spreadsheet: rank, protocol, TVL, growth, age, odds, curve value, implied value, rank range, expected net and verdict for all ' + DATA.rows.length + ' rows.' }),
            el('button', { class: 'button', type: 'button', text: 'Download the ranked board as CSV', onclick: downloadCsv }),
            el('p', { text: 'Generated in this page from the same data the table shows; nothing leaves the browser.' })
          )
        )
      )
    );
  }

  function downloadCsv() {
    var head = 'rank,slug,name,category,tvl_usd,change_7d,age_days,odds,curve_value_usd,implied_value_usd,rank_lo,rank_hi,expected_net_usd,usd_per_hour,verdict\n';
    var body = DATA.rows.map(function (r) {
      return [r.rank, r.slug, '"' + r.name.replace(/"/g, '""') + '"', '"' + (r.category || '') + '"', r.tvl_usd, r.change_7d === null ? '' : r.change_7d, r.age_days === null ? '' : r.age_days, r.odds, r.curve_value_usd, r.implied_value_usd, r.rank_lo, r.rank_hi, r.economics.net_usd, r.economics.usd_per_hour, r.economics.verdict].join(',');
    }).join('\n');
    var blob = new Blob([head + body + '\n'], { type: 'text/csv' });
    var a = el('a', { href: URL.createObjectURL(blob), download: 'token-launch-radar-board.csv' });
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  var dialog = el('dialog', { class: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); render(); });

  function contribRows(row) {
    var x = M.oddsFeatures(row, DATA.as_of, DATA.params.categories);
    var beta = DATA.params.odds_beta;
    var names = ['Size (log TVL)', 'Age with no token', 'Growth, 7 days'];
    var items = names.map(function (n, i) { return { name: n, v: beta[i + 1] * x[i + 1] }; });
    var ci = DATA.params.categories.indexOf(row.category);
    items.push({ name: 'Category: ' + (row.category || 'uncategorised'), v: ci >= 0 ? beta[4 + ci] * 1 : 0 });
    var ui = 4 + DATA.params.categories.length;
    items.push({ name: 'No listing date on record', v: beta[ui] * x[ui] });
    var max = Math.max.apply(null, items.map(function (i) { return Math.abs(i.v); }).concat([0.01]));
    return el('div', { class: 'contrib' }, items.map(function (i) {
      var pct = Math.round((Math.abs(i.v) / max) * 100);
      return el('div', { class: 'row' },
        el('span', { text: i.name }),
        el('span', { class: 'track' }, el('span', { class: 'fill' + (i.v < 0 ? ' neg' : ''), style: 'width:' + pct + '%' })),
        el('span', { class: 'num', text: (i.v >= 0 ? '+' : '') + i.v.toFixed(2) })
      );
    }));
  }

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    var re = recompute(row);
    var deposit = row.economics.deposit_usd;
    dialog.textContent = '';
    var inner = el('div', { class: 'detail-in' });
    inner.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.rows.length }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') + (row.watchlist ? ' \u00B7 on the snapshot watchlist' : ' \u00B7 below the watchlist floor, added by the radar') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));

    var n = DATA.rows.length;
    var band = el('div', { class: 'ranktrack' },
      el('span', { class: 'band', style: 'left:' + ((row.rank_lo - 1) / n * 100) + '%;width:' + Math.max(2, ((row.rank_hi - row.rank_lo + 1) / n * 100)) + '%' }),
      el('span', { class: 'dot', style: 'left:' + ((row.rank - 0.5) / n * 100) + '%' })
    );
    inner.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value: curve x odds' }),
      el('div', { class: 'eq' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Curve value' }), el('b', { text: fmtUsd(row.curve_value_usd) })),
        el('div', null, el('span', { text: 'Launch odds' }), el('b', { text: Math.round(row.odds * 100) + '%' })),
        el('div', null, el('span', { text: '7d growth' }), el('b', { text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { text: fmtAge(row.age_days) })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { text: fmtUsd(row.implied_value_usd) }))
      ),
      el('p', { class: 'sub', text: 'This page recomputes the row as ' + fmtUsd(re.implied) + (re.implied === row.implied_value_usd ? ', the number board.json carries.' : ', which differs from the board: the data would be stale.') + ' Bootstrap rank range ' + row.rank_lo + '\u2013' + row.rank_hi + ' of ' + n + ' over 200 refits:' }),
      band
    ));
    inner.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'What moves the odds' }),
      contribRows(row),
      el('p', { class: 'sub', text: 'Each bar is one term\u2019s push on the log-odds, from the fitted logistic model: size, age, growth and this protocol\u2019s category against the field\u2019s record of who already has a token.' })
    ));

    var waterBox = el('div');
    var stepsBox = el('div');
    var sliderLabel = el('p', { class: 'sub' });
    function paintEcon() {
      var econ = M.farmEconomics(re.cv, re.od, row.tvl_usd, row.age_days, deposit);
      sliderLabel.textContent = 'Your capital: ' + fmtMoney(deposit) + ' for ' + econ.hold_days + ' days (the board\u2019s own sizing is ' + fmtMoney(row.economics.deposit_usd) + '). Verdict at this deposit: ' + econ.verdict + '.';
      waterBox.textContent = '';
      waterBox.appendChild(el('div', { class: 'water' },
        el('div', { class: 'row' }, el('span', { text: 'Expected reward (odds x curve x drop share x your share)' }), el('span', { class: 'num', text: fmtMoney(econ.expected_gross_usd) })),
        el('div', { class: 'row' }, el('span', { text: 'Cash costs (setup, weekly actions, exit)' }), el('span', { class: 'num', text: '-' + fmtMoney(econ.cash_costs_usd) })),
        el('div', { class: 'row' }, el('span', { text: 'Capital cost at 5% a year' }), el('span', { class: 'num', text: '-' + fmtMoney(econ.capital_cost_usd) })),
        el('div', { class: 'row' }, el('span', { text: 'Expected-loss allowance' }), el('span', { class: 'num', text: '-' + fmtMoney(econ.expected_loss_usd) })),
        el('div', { class: 'row total' }, el('span', { text: 'Expected net (' + fmtMoney(econ.usd_per_hour) + ' per active hour, ' + econ.hours + 'h of work)' }), el('span', { class: 'num' }, fmtMoney(econ.net_usd), ' ', badge(econ.verdict)))
      ));
      var steps = M.farmSteps(row, econ, re.od, re.cv);
      stepsBox.textContent = '';
      stepsBox.appendChild(el('ol', { class: 'steps' }, steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        return el('li', null, el('b', { text: at >= 0 ? s.slice(0, at) : s }), el('span', { class: 'cost', text: at >= 0 ? s.slice(at + 1) : '' }));
      })));
    }
    var slider = el('input', { type: 'range', min: '100', max: '10000', step: '50', value: String(deposit), 'aria-label': 'Your farm capital in dollars' });
    slider.addEventListener('input', function () { deposit = Number(slider.value); paintEcon(); });
    inner.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm economics' }), sliderLabel, slider, waterBox
    ));
    inner.appendChild(el('section', { class: 'detail-section' }, el('h3', { text: 'Farm plan' }), stepsBox));
    paintEcon();
    dialog.appendChild(inner);
    if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); }
    else dialog.setAttribute('open', '');
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(tabs());
    if (state.tab === 'ranked') {
      shell.appendChild(controls());
      var strip = compareStrip();
      if (strip) shell.appendChild(strip);
      shell.appendChild(boardTable());
    } else if (state.tab === 'live') {
      shell.appendChild(liveTable());
    } else if (state.tab === 'aside') {
      shell.appendChild(asideTable());
    } else {
      shell.appendChild(labPanel());
    }
    shell.appendChild(el('footer', { text: 'Implied values and odds are this entry\u2019s model, fitted on the sealed snapshot dated ' + DATA.as_of + '; they are claims to argue with, not prices or promises. Farm plans are research, not financial advice.' }));
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
