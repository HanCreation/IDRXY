const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(overrides = {}) {
  const code = fs.readFileSync('supabase/functions/fetch/index.ts', 'utf8')
    .replace(/^import .*createClient.*;\r?\n/, '') + '\n globalThis.api = { parsePheiCurve, parseTreasuryCurves, parseCnbcCountryQuotes, parseTradingViewCountryQuotes, fetchBondCurvesWithFallback, validateBondDate, fetchTextWithTimeout, saveBondYieldsIfNeeded };';
  const context = { Response, Request, AbortController, URL, setTimeout, clearTimeout, exports: {},
    Deno: { serve: handler => { context.handler = handler; }, env: { get: name => ({ CRON_SECRET: 'test-secret', SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'test-service' })[name] } },
    fetch: async () => { throw new Error('unexpected network request'); }, ...overrides };
  vm.createContext(context);
  vm.runInContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context);
  return context;
}

const phei = `<div id="dnn_ctr1421_GovernmentBondBenchmark_idIGSYC_tdTgl">per 5-November-2026</div>
<table id="dnn_ctr1421_GovernmentBondBenchmark_gvTenor1">
<tr><th>Tenor Year</th><th>Today</th><th>Yesterday</th></tr>
<tr><td>1.0</td><td>6.8466</td><td>6.9168</td></tr>
<tr><td>3.0</td><td>7.2747</td><td>7.3254</td></tr>
<tr><td>5.0</td><td>7.5135</td><td>7.5879</td></tr>
<tr><td>10.0</td><td>7.7040</td><td>7.7243</td></tr></table>`;
const treasury = `<feed><entry><content><m:properties>
<d:NEW_DATE m:type="Edm.DateTime">2026-11-05T00:00:00</d:NEW_DATE>
<d:BC_1YEAR m:type="Edm.Double">4.28</d:BC_1YEAR><d:BC_3YEAR m:type="Edm.Double">4.53</d:BC_3YEAR>
<d:BC_5YEAR m:type="Edm.Double">4.59</d:BC_5YEAR><d:BC_10YEAR m:type="Edm.Double">4.84</d:BC_10YEAR>
</m:properties></content></entry></feed>`;

test('PHEI reads government curve today column and keeps provider observation date', () => {
  const row = load().api.parsePheiCurve(phei, new Date('2026-11-06T04:00:00Z'));
  assert.equal(row.observation_date, '2026-11-05');
  assert.equal(row.source, 'PHEI_IGSYC');
  assert.deepEqual(JSON.parse(JSON.stringify(row.yields)), { '1Y': 6.8466, '3Y': 7.2747, '5Y': 7.5135, '10Y': 7.704 });
});

test('Treasury extracts all four par yields from namespaced XML', () => {
  const row = load().api.parseTreasuryCurves(treasury)[0];
  assert.equal(row.observation_date, '2026-11-05');
  assert.deepEqual(JSON.parse(JSON.stringify(row.yields)), { '1Y': 4.28, '3Y': 4.53, '5Y': 4.59, '10Y': 4.84 });
});

test('incomplete curves, unrelated tables and stale dates are rejected', () => {
  const api = load().api;
  const now = new Date('2026-11-06T04:00:00Z');
  assert.throws(() => api.parsePheiCurve(phei.replace('<td>7.7040</td>', '<td>N/A</td>'), now), /10Y/);
  assert.throws(() => api.parsePheiCurve(phei.replace('_gvTenor1', '_corporate'), now), /table not found/);
  assert.throws(() => api.validateBondDate('2026-10-24', now), /stale/);
  assert.throws(() => api.validateBondDate('2026-11-07', now), /stale/);
  assert.throws(() => api.parseTreasuryCurves(treasury.replace('<d:BC_3YEAR m:type="Edm.Double">4.53</d:BC_3YEAR>', '')), /3Y/);
});

test('HTTP 202 bot checks are rejected even though Response.ok is true', async () => {
  const { api } = load({ fetch: async () => new Response('<script>window.gokuProps={}</script>', { status: 202 }) });
  await assert.rejects(api.fetchTextWithTimeout('https://example.test'), /HTTP 202.*bot challenge/);
});

function mockDatabase(failCountry) {
  const saves = [];
  const db = { from: table => {
    if (table === 'bond_yield_snapshots') return {
      upsert: async row => { saves.push(row); return { error: row.country_code === failCountry ? { message: 'write rejected' } : null }; },
    };
    if (table === 'fetch_runs') return {
      insert: () => ({ select: () => ({ single: async () => ({ data: { id: 1 }, error: null }) }) }),
      update: row => ({ eq: async () => { db.run = row; } }),
    };
    if (table === 'idrxy_snapshots') return { upsert: async () => ({ error: null }) };
    throw new Error(`Unexpected table ${table}`);
  }};
  return { db, saves };
}

test('only successful database writes appear in rows_saved', async () => {
  const { db } = mockDatabase('ID');
  const ctx = load();
  vm.runInContext(`fetchBondCurvesWithFallback = async () => ({
    resolved: new Map([
      ["US", { country_code: "US", country_name: "United States", observation_date: "2026-11-05", source: "CNBC_REALTIME", yields: {"1Y":4,"3Y":4,"5Y":4,"10Y":4}, raw: {} }],
      ["ID", { country_code: "ID", country_name: "Indonesia", observation_date: "2026-11-05", source: "CNBC_REALTIME", yields: {"1Y":7,"3Y":7,"5Y":7,"10Y":7}, raw: {} }],
    ]),
    fallbackNotes: { US: [], ID: [] },
    fatalErrors: [],
  });`, ctx);
  const result = await ctx.api.saveBondYieldsIfNeeded(db, { force: true });
  assert.equal(result.status, 'partial_success');
  assert.deepEqual(Array.from(result.rows_saved), ['US']);
  assert.match(result.errors[0], /ID upsert failed/);
});

test('CNBC realtime parser extracts yields, UTC observation date, observed_at, and previous close', () => {
  const now = new Date('2026-12-07T08:05:00Z');
  const payload = {
    FormattedQuoteResult: {
      FormattedQuote: [
        { symbol: 'US1Y', code: 0, last: '4.684%', previous_day_closing: '4.671%', last_time: '2026-12-07T02:51:42.000-0500', exchange: 'Tradeweb' },
        { symbol: 'US3Y', code: 0, last: '4.824%', previous_day_closing: '4.826%', last_time: '2026-12-07T03:03:20.000-0500', exchange: 'Tradeweb' },
        { symbol: 'US5Y', code: 0, last: '4.857%', previous_day_closing: '4.859%', last_time: '2026-12-07T03:03:02.000-0500', exchange: 'Tradeweb' },
        { symbol: 'US10Y', code: 0, last: '5.024%', previous_day_closing: '5.022%', last_time: '2026-12-07T03:02:02.000-0500', exchange: 'Tradeweb' },
        { symbol: 'ID1YT=RR', code: 0, last: '7.292%', previous_day_closing: '7.298%', last_time: '2026-12-06T20:40:48.000-0500', exchange: 'Exchange' },
        { symbol: 'ID3YT=RR', code: 0, last: '7.199%', previous_day_closing: '7.20%', last_time: '2026-12-06T20:41:33.000-0500', exchange: 'Exchange' },
        { symbol: 'ID5YT=RR', code: 0, last: '7.848%', previous_day_closing: '7.73%', last_time: '2026-12-06T22:48:14.000-0500', exchange: 'Exchange' },
        { symbol: 'ID10YT=RR', code: 0, last: '7.917%', previous_day_closing: '7.917%', last_time: '2026-12-06T20:40:23.000-0500', exchange: 'Exchange' },
      ],
    },
  };
  const us = load().api.parseCnbcCountryQuotes(payload, 'US', now);
  const id = load().api.parseCnbcCountryQuotes(payload, 'ID', now);
  assert.equal(us.source, 'CNBC_REALTIME');
  assert.equal(us.observation_date, '2026-12-07');
  assert.equal(id.observation_date, '2026-12-07');
  assert.deepEqual(JSON.parse(JSON.stringify(us.yields)), { '1Y': 4.684, '3Y': 4.824, '5Y': 4.857, '10Y': 5.024 });
  assert.deepEqual(JSON.parse(JSON.stringify(id.yields)), { '1Y': 7.292, '3Y': 7.199, '5Y': 7.848, '10Y': 7.917 });
  assert.deepEqual(JSON.parse(JSON.stringify(id.raw.previous_yields)), { '1Y': 7.298, '3Y': 7.2, '5Y': 7.73, '10Y': 7.917 });
  assert.equal(id.raw.observed_at, '2026-12-07T03:48:14.000Z');
});

test('TradingView realtime parser extracts yields and derives previous close', () => {
  const now = new Date('2026-12-07T08:05:00Z');
  const payload = {
    data: [
      { s: 'TVC:ID01Y', d: ['ID01Y', 7.292, -0.006, 'streaming', 1796594400] },
      { s: 'TVC:ID03Y', d: ['ID03Y', 7.199, -0.001, 'streaming', 1796594400] },
      { s: 'TVC:ID05Y', d: ['ID05Y', 7.848, 0.118, 'streaming', 1796594400] },
      { s: 'TVC:ID10Y', d: ['ID10Y', 7.917, 0, 'streaming', 1796594400] },
    ],
  };
  const id = load().api.parseTradingViewCountryQuotes(payload, 'ID', now);
  assert.equal(id.source, 'TRADINGVIEW_REALTIME');
  assert.equal(id.observation_date, '2026-12-07');
  assert.deepEqual(JSON.parse(JSON.stringify(id.raw.previous_yields)), { '1Y': 7.298, '3Y': 7.2, '5Y': 7.73, '10Y': 7.917 });
});

test('fallback waterfall uses CNBC -> TradingView -> official daily curves per country', async () => {
  const now = new Date('2026-11-06T04:00:00Z');
  const ctx = load();
  vm.runInContext(`
    fetchCnbcBatch = async () => ({
      FormattedQuoteResult: {
        FormattedQuote: [
          { symbol: 'US1Y', code: 0, last: '4.28%', previous_day_closing: '4.25%', last_time: '2026-11-05T15:00:00.000-0500', exchange: 'Tradeweb' },
          { symbol: 'US3Y', code: 0, last: '4.53%', previous_day_closing: '4.50%', last_time: '2026-11-05T15:00:00.000-0500', exchange: 'Tradeweb' },
          { symbol: 'US5Y', code: 0, last: '4.59%', previous_day_closing: '4.55%', last_time: '2026-11-05T15:00:00.000-0500', exchange: 'Tradeweb' },
          { symbol: 'US10Y', code: 0, last: '4.84%', previous_day_closing: '4.80%', last_time: '2026-11-05T15:00:00.000-0500', exchange: 'Tradeweb' },
          { symbol: 'ID10YT=RR', code: 1 },
        ],
      },
    });
    fetchTradingViewBatch = async () => { throw new Error('TV temporarily down'); };
    fetchOfficialBondYields = async code => {
      if (code === 'ID') return parsePheiCurve(${JSON.stringify(phei)}, new Date('2026-11-06T04:00:00Z'));
      throw new Error('unexpected US official call');
    };
  `, ctx);
  const { resolved, fatalErrors } = await ctx.api.fetchBondCurvesWithFallback(['US', 'ID'], now);
  assert.deepEqual(Array.from(fatalErrors), []);
  assert.equal(resolved.get('US').source, 'CNBC_REALTIME');
  assert.equal(resolved.get('ID').source, 'PHEI_IGSYC');
});

test('bond-only failure is exposed in overall status, log metadata and HTTP response', async () => {
  const { db } = mockDatabase();
  const ctx = load({ createClient: () => db });
  vm.runInContext(`fetchCoinbaseIdrRates = async () => ({data:{currency:'IDR',rates:{}}});
    computeIdrRatesFromCoinbase = () => ({}); fetchAssets = async () => ({assets:[],assetErrors:[]});
    saveBondYieldsIfNeeded = async () => ({status:'failed',rows_saved:[],errors:['US blocked','ID blocked']});`, ctx);
  const response = await ctx.handler(new Request('https://example.test', { headers: { Authorization: 'Bearer test-secret' } }));
  const body = await response.json();
  assert.equal(response.status, 502);
  assert.equal(body.status, 'partial_success');
  assert.deepEqual(body.errors, ['US blocked', 'ID blocked']);
  assert.equal(db.run.status, 'partial_success');
  assert.equal(db.run.metadata.bond_market.status, 'failed');
});
