import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchMarketData, normalizeCollateralResponse, normalizePrices } from '../src/market.js';
import { API_ENDPOINTS, FLEXIBLE_PROFILE } from '../src/products.js';
import { createEmptyStore, loadPortfolioStore, portfolioSignature, referenceMatchesInputs, safeRead, safeWrite, savePortfolioStore, STORAGE_KEYS, validatePortfolio, validatePortfolioStore, MAX_ROWS, MAX_PORTFOLIOS } from '../src/storage.js';
import { MESSAGES, translate } from '../src/i18n.js';

const memory = new Map();
let failSet = false;
let mismatchReadback = false;
globalThis.localStorage = {
  getItem(key) { const value = memory.has(key) ? memory.get(key) : null; return mismatchReadback && key === STORAGE_KEYS.current && value ? `${value} ` : value; },
  setItem(key, value) { if (failSet) throw new Error('quota'); memory.set(key, String(value)); },
  removeItem(key) { memory.delete(key); }
};

test('collateral API list is dynamic, includes XAUT, and maps its USD tier schedule', () => {
  const parsed = normalizeCollateralResponse({ result: {
    currencyLiquidationList: [{ currency: 'BTC', liquidationOrder: 2 }, { currency: 'XAUT', liquidationOrder: 24 }, { currency: 'NEWCOIN', liquidationOrder: 25 }],
    collateralRatioConfigList: [
      { currencies: 'BTC,NEWCOIN', collateralRatioList: [{ minValue: '0', maxValue: '99999999999', collateralRatio: '0.98' }] },
      { currencies: 'XAUT', collateralRatioList: [{ minValue: '0', maxValue: '200000', collateralRatio: '0.9' }, { minValue: '200000', maxValue: '99999999999', collateralRatio: '0' }] },
      { currencies: 'ORPHAN', collateralRatioList: [{ minValue: '0', maxValue: '99999999999', collateralRatio: '1' }] }
    ]
  } });
  assert.deepEqual(parsed.allowedCoins.sort(), ['BTC', 'NEWCOIN', 'XAUT']);
  assert.equal(parsed.map.XAUT[0].min, '0');
  assert.equal(parsed.map.XAUT[0].max, '200000');
  assert.equal(parsed.map.XAUT[0].ratio, '0.9');
  assert.equal(parsed.map.NEWCOIN.length, 1);
  assert.equal(parsed.map.ORPHAN.length, 1);
  assert.equal(parsed.allowedCoins.includes('ORPHAN'), false);
});

test('linear price choice is deterministic and converts actual stablecoin quotes into USD', () => {
  const result = normalizePrices(
    { time: 10, result: { list: [
      { symbol: 'BTCUSDC', indexPrice: '101' }, { symbol: 'BTCUSDT', indexPrice: '100' },
      { symbol: 'ETHUSDT', indexPrice: '20' }, { symbol: 'XAUTUSDC', indexPrice: '30' }
    ] } },
    { time: 11, result: { list: [{ symbol: 'USDCUSDT', lastPrice: '1.25', usdIndexPrice: '0.8' }] } },
    1000
  );
  assert.equal(result.BTC.price, 64);
  assert.equal(result.BTC.symbol, 'BTCUSDT');
  assert.equal(result.ETH.price, 12.8);
  assert.equal(result.XAUT.price, 24);
  assert.equal(result.USDC.price, 0.8);
  assert.equal(result.USDT.price, 0.64);
  assert.equal(result.USDT.sourceKey, 'marketSourceStableDerived');
  assert.equal(result.BTC.quoteCurrency, 'USDT');
});

test('price normalization does not assume USDC or USDT equals USD when conversion data is missing', () => {
  const result = normalizePrices(
    { result: { list: [{ symbol: 'BTCUSDC', indexPrice: '100' }, { symbol: 'ETHUSDT', indexPrice: '20' }] } },
    { result: { list: [] } }, 500
  );
  assert.equal(result.BTC, undefined);
  assert.equal(result.ETH, undefined);
  assert.equal(result.USDC, undefined);
  assert.equal(result.USDT, undefined);
});

test('Spot USD index fallback is labelled and stablecoin depeg is preserved', () => {
  const result = normalizePrices(null, { time: 1, result: { list: [
    { symbol: 'XAUTUSDT', lastPrice: '4000', usdIndexPrice: '3980' },
    { symbol: 'USDCUSDT', lastPrice: '1.1', usdIndexPrice: '0.9' }
  ] } }, 500);
  assert.equal(result.XAUT.price, 3980);
  assert.equal(result.XAUT.sourceKey, 'marketSourceSpotUsdIndex');
  assert.ok(Math.abs(result.USDT.price - (0.9 / 1.1)) < 1e-12);
  assert.equal(result.USDT.sourceKey, 'marketSourceStableDerived');
  assert.equal(normalizePrices(null, { result: { list: [] } }, 500).USDT, undefined);
});

test('only the official public tickers and Crypto Loans collateral endpoints are requested', async () => {
  const urls = [];
  const originalFetch = global.fetch;
  global.fetch = async (input) => {
    const url = String(input); urls.push(url);
    const result = url === API_ENDPOINTS.collateral
      ? { currencyLiquidationList: [{ currency: 'BTC', liquidationOrder: 1 }], collateralRatioConfigList: [
        { currencies: 'BTC', collateralRatioList: [{ minValue: '0', maxValue: '1000000', collateralRatio: '1' }] },
        { currencies: 'ORPHAN', collateralRatioList: [{ minValue: '0', maxValue: '1000000', collateralRatio: '1' }] }
      ] }
      : { category: url.includes('category=linear') ? 'linear' : 'spot', list: url.includes('category=linear') ? [{ symbol: 'BTCUSDT', indexPrice: '100' }] : [{ symbol: 'USDCUSDT', lastPrice: '1', usdIndexPrice: '1' }] };
    return { ok: true, json: async () => ({ retCode: 0, retMsg: 'OK', time: 1, result }) };
  };
  try {
    const result = await fetchMarketData();
    assert.equal(result.feeds.prices.ok, true);
    assert.equal(result.feeds.collateral.ok, true);
    assert.deepEqual(result.collateralCoins, ['BTC']);
    assert.ok(result.collateral.ORPHAN);
    assert.equal(urls.length, 3);
    assert.ok(urls.includes(API_ENDPOINTS.collateral));
    assert.ok(urls.some((url) => url.endsWith('category=linear')));
    assert.ok(urls.some((url) => url.endsWith('category=spot')));
    assert.ok(urls.every((url) => !url.includes('loanable-data')));
  } finally { global.fetch = originalFetch; }
});

test('API failure is represented as unavailable data, with no synthetic prices or tiers', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => { throw new Error('offline'); };
  try {
    const result = await fetchMarketData();
    assert.equal(result.feeds.prices.ok, false);
    assert.equal(result.feeds.collateral.ok, false);
    assert.equal(result.collateralCoins.length, 0);
    assert.equal(result.problems.length, 3);
    assert.deepEqual(result.prices, {});
    assert.deepEqual(result.collateral, {});
  } finally { global.fetch = originalFetch; }
});

function v3Record({ ltvInput = '70', coin = 'BTC', quantity = 1 } = {}) {
  const portfolio = { collateral: [{ id: 'legacy-row-1', coin, quantity, tiers: [{ min: 0, max: Infinity, ratio: 0.95 }], tierSource: 'api', tierFetchedAt: 1700000000000, allowlistStatus: 'allowed' }] };
  const signature = JSON.stringify([{ id: 'legacy-row-1', coin, quantity }]);
  return {
    schemaVersion: 3, portfolio, ltvInput,
    reference: { ltv: 70, collateralValue: 95000, debtValue: 66500, prices: { [coin]: 100000 }, signature, at: 1700000000123 }
  };
}
function v3Bytes(value) { return JSON.stringify(value, (_name, item) => item === Infinity ? 'Infinity' : item === -Infinity ? '-Infinity' : item); }

test('v4 round-trips portfolio ids and preserves open-ended tier values', () => {
  memory.clear(); failSet = false; mismatchReadback = false;
  const row = { id: 'xaut-row', coin: 'XAUT', quantity: 0.5, tiers: [{ min: 0, max: Infinity, ratio: 0.9 }], tierSource: 'api', tierFetchedAt: 123, allowlistStatus: 'allowed' };
  const item = { id: 'portfolio-x', name: 'Gold', portfolio: { collateral: [row] }, ltvInput: '0', reference: { ltv: 0, collateralValue: 100, debtValue: 0, prices: { XAUT: 200 }, signature: portfolioSignature({ collateral: [row] }), at: 123 } };
  const store = { schemaVersion: 4, activePortfolioId: item.id, portfolios: [item] };
  assert.equal(savePortfolioStore(store), true);
  const loaded = loadPortfolioStore('Main');
  assert.equal(loaded.error, null);
  assert.equal(loaded.store.portfolios[0].portfolio.collateral[0].tiers[0].max, Infinity);
  assert.equal(loaded.store.portfolios[0].reference.debtValue, 0);
  assert.equal(loaded.store.activePortfolioId, item.id);
});

test('real v3 shape migrates once to v4 while preserving the original v3 bytes and financial reference', () => {
  memory.clear(); failSet = false; mismatchReadback = false;
  const legacy = v3Record({ coin: 'XAUT', quantity: 0.5 });
  const originalBytes = v3Bytes(legacy);
  memory.set(STORAGE_KEYS.legacyCurrent, originalBytes);
  const migrated = loadPortfolioStore('Основной');
  assert.equal(migrated.error, null);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.store.schemaVersion, 4);
  assert.equal(migrated.store.portfolios[0].name, 'Основной');
  assert.equal(migrated.store.portfolios[0].portfolio.collateral[0].id, 'legacy-row-1');
  assert.equal(migrated.store.portfolios[0].portfolio.collateral[0].coin, 'XAUT');
  assert.equal(migrated.store.portfolios[0].portfolio.collateral[0].quantity, 0.5);
  assert.deepEqual(migrated.store.portfolios[0].reference, legacy.reference);
  assert.equal(referenceMatchesInputs(migrated.store.portfolios[0]), true);
  assert.equal(memory.get(STORAGE_KEYS.legacyCurrent), originalBytes);
  assert.ok(memory.has(STORAGE_KEYS.current));
  const second = loadPortfolioStore('Main');
  assert.equal(second.source, 'v4');
  assert.equal(second.migrated, false);
  assert.equal(second.store.portfolios[0].id, migrated.store.portfolios[0].id);
});

test('migration preserves unconfirmed input without falsely treating it as a confirmed reference', () => {
  memory.clear(); failSet = false; mismatchReadback = false;
  const legacy = v3Record({ ltvInput: '71' });
  memory.set(STORAGE_KEYS.legacyCurrent, v3Bytes(legacy));
  const loaded = loadPortfolioStore('Main');
  const item = loaded.store.portfolios[0];
  assert.equal(item.ltvInput, '71');
  assert.equal(item.reference.debtValue, 66500);
  assert.equal(referenceMatchesInputs(item), false);
});

test('a valid empty v4 prevents deleted v3 data from being imported again', () => {
  memory.clear(); failSet = false; mismatchReadback = false;
  memory.set(STORAGE_KEYS.legacyCurrent, v3Bytes(v3Record()));
  const migrated = loadPortfolioStore('Main');
  assert.equal(migrated.store.portfolios.length, 1);
  const empty = createEmptyStore();
  assert.equal(savePortfolioStore(empty), true);
  const restored = loadPortfolioStore('Main');
  assert.equal(restored.source, 'v4');
  assert.equal(restored.store.portfolios.length, 0);
  assert.equal(memory.has(STORAGE_KEYS.legacyCurrent), true);
});

test('corrupt v4 does not silently fall back to a valid legacy v3 portfolio', () => {
  memory.clear(); failSet = false; mismatchReadback = false;
  memory.set(STORAGE_KEYS.current, '{broken');
  memory.set(STORAGE_KEYS.legacyCurrent, v3Bytes(v3Record()));
  const result = loadPortfolioStore('Main');
  assert.equal(result.error, 'corrupt-v4');
  assert.equal(result.store.portfolios.length, 0);
  assert.equal(memory.get(STORAGE_KEYS.current), '{broken');
});

test('migration write and readback failures preserve the v3 source and report failure', () => {
  memory.clear(); mismatchReadback = false;
  const original = v3Bytes(v3Record());
  memory.set(STORAGE_KEYS.legacyCurrent, original);
  failSet = true;
  const failedWrite = loadPortfolioStore('Main');
  assert.equal(failedWrite.error, 'migration');
  assert.equal(memory.get(STORAGE_KEYS.legacyCurrent), original);
  failSet = false;
  mismatchReadback = true;
  const failedReadback = loadPortfolioStore('Main');
  assert.equal(failedReadback.error, 'migration');
  assert.equal(memory.get(STORAGE_KEYS.legacyCurrent), original);
  mismatchReadback = false;
});

test('multiple portfolios have independent references and active tab restoration', () => {
  memory.clear(); failSet = false; mismatchReadback = false;
  const first = loadPortfolioStore('Main').store;
  const a = first.portfolios[0] || { id: 'a', name: 'A', portfolio: { collateral: [] }, ltvInput: '', reference: null };
  const b = { id: 'b', name: 'B', portfolio: { collateral: [] }, ltvInput: '', reference: null };
  const result = { schemaVersion: 4, activePortfolioId: 'b', portfolios: [a, b] };
  assert.equal(savePortfolioStore(result), true);
  const loaded = loadPortfolioStore('Main');
  assert.deepEqual(loaded.store.portfolios.map((item) => item.id), ['a', 'b']);
  assert.equal(loaded.store.activePortfolioId, 'b');
  assert.throws(() => validatePortfolioStore({ schemaVersion: 4, activePortfolioId: 'a', portfolios: [a, a] }), /Duplicate/);
});

test('invalid inputs, oversized stores, and failed local writes are rejected', () => {
  assert.throws(() => validatePortfolio({ collateral: [{ coin: 'BTC', quantity: -1, tiers: [] }] }), /Invalid collateral quantity/);
  assert.throws(() => validatePortfolio({ collateral: new Array(1001).fill({ coin: '', quantity: '', tiers: [] }) }), /Invalid collateral portfolio/);
  assert.throws(() => validatePortfolioStore({ schemaVersion: 4, activePortfolioId: null, portfolios: new Array(101).fill({ id: 'x', name: 'X', portfolio: { collateral: [] } }) }), /Invalid portfolio store/);
  assert.deepEqual(safeRead('missing', { fallback: true }), { fallback: true });
  memory.set('null', 'null');
  assert.equal(safeRead('null', {}), null);
  assert.equal(safeWrite('safe', { data: 1 }), true);
  failSet = true;
  assert.equal(savePortfolioStore(createEmptyStore()), false);
  failSet = false;
});

test('storage limits accept the exact row and portfolio caps and reject overflow', () => {
  const row = { id: 'r', coin: '', quantity: '', tiers: [] };
  assert.equal(validatePortfolio({ collateral: new Array(MAX_ROWS).fill(row) }).collateral.length, MAX_ROWS);
  assert.throws(() => validatePortfolio({ collateral: new Array(MAX_ROWS + 1).fill(row) }), /Invalid collateral portfolio/);
  const portfolios = Array.from({ length: MAX_PORTFOLIOS }, (_, index) => ({ id: `p-${index}`, name: `Portfolio ${index}`, portfolio: { collateral: [] }, ltvInput: '', reference: null }));
  assert.equal(validatePortfolioStore({ schemaVersion: 4, activePortfolioId: 'p-0', portfolios }).portfolios.length, MAX_PORTFOLIOS);
  assert.throws(() => validatePortfolioStore({ schemaVersion: 4, activePortfolioId: 'p-0', portfolios: [...portfolios, { ...portfolios[0], id: 'p-overflow' }] }), /Invalid portfolio store/);
});

test('failed portfolio writes leave the previous confirmed bytes unchanged', () => {
  memory.clear(); failSet = false; mismatchReadback = false;
  assert.equal(savePortfolioStore(createEmptyStore()), true);
  const previous = memory.get(STORAGE_KEYS.current);
  failSet = true;
  assert.equal(savePortfolioStore({ schemaVersion: 4, activePortfolioId: null, portfolios: [] }), false);
  failSet = false;
  assert.equal(memory.get(STORAGE_KEYS.current), previous);
});

test('Flexible thresholds are centrally fixed and translations cover all visible dynamic labels', () => {
  assert.deepEqual([FLEXIBLE_PROFILE.initial, FLEXIBLE_PROFILE.marginCall, FLEXIBLE_PROFILE.delayed, FLEXIBLE_PROFILE.liquidation, FLEXIBLE_PROFILE.graceHours], [80, 85, 93, 95, 24]);
  const locales = Object.keys(MESSAGES);
  assert.deepEqual(locales.sort(), ['en', 'pl', 'ru', 'uk']);
  const keySets = locales.map((locale) => Object.keys(MESSAGES[locale]).sort().join('|'));
  assert.ok(keySets.every((keys) => keys === keySets[0]));
  for (const locale of locales) {
    for (const key of ['appName', 'priceStale', 'marketStale', 'thresholdNotReachedAtZero', 'criticalZeroCollateral', 'nonUnique', 'thresholdLiquidation', 'constantDebt', 'independentPositions', 'sharedDropTitle', 'deletePrompt', 'migrationFailed']) {
      assert.ok(translate(locale, key).length > 3, `${locale}.${key} is localized`);
    }
    assert.ok(translate(locale, 'emptyAssets').length > 5);
  }
});
