import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchMarketData, normalizeCollateralResponse, normalizePrices } from '../src/market.js';
import { API_ENDPOINTS, FLEXIBLE_PROFILE } from '../src/products.js';
import { loadCurrent, safeRead, safeWrite, saveCurrent, STORAGE_KEYS, validatePortfolio } from '../src/storage.js';
import { MESSAGES, translate } from '../src/i18n.js';

const memory = new Map();
globalThis.localStorage = {
  getItem(key) { return memory.has(key) ? memory.get(key) : null; },
  setItem(key, value) { memory.set(key, String(value)); },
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

test('local current portfolio storage validates values and round-trips an open-ended tier', () => {
  memory.clear();
  const portfolio = { collateral: [{ id: 'a', coin: 'XAUT', quantity: 0.5, tiers: [{ min: 0, max: Infinity, ratio: 0.9 }], tierSource: 'api', tierFetchedAt: 123, allowlistStatus: 'allowed' }] };
  const reference = { ltv: 0, collateralValue: 100, debtValue: 0, prices: { XAUT: 200 }, signature: 'sig', at: 123 };
  assert.equal(saveCurrent(portfolio, '0', reference), true);
  const stored = loadCurrent();
  assert.equal(stored.portfolio.collateral[0].coin, 'XAUT');
  assert.equal(stored.portfolio.collateral[0].tiers[0].max, Infinity);
  assert.equal(stored.reference.ltv, 0);
  assert.equal(stored.reference.debtValue, 0);
  assert.equal(stored.ltvInput, '0');
});

test('malformed or oversized local data is rejected safely', () => {
  assert.throws(() => validatePortfolio({ collateral: [{ coin: 'BTC', quantity: -1, tiers: [] }] }), /Invalid collateral quantity/);
  assert.throws(() => validatePortfolio({ collateral: new Array(1001).fill({ coin: '', quantity: '', tiers: [] }) }), /Invalid collateral portfolio/);
  memory.set(STORAGE_KEYS.current, '{bad json');
  assert.deepEqual(loadCurrent(), { portfolio: { collateral: [] }, ltvInput: '', reference: null });
  assert.deepEqual(safeRead('missing', { fallback: true }), { fallback: true });
  memory.set('null', 'null');
  assert.equal(safeRead('null', {}), null);
  assert.equal(safeWrite('safe', { data: 1 }), true);
});

test('Flexible thresholds are centrally fixed and translations cover all visible dynamic labels', () => {
  assert.deepEqual([FLEXIBLE_PROFILE.initial, FLEXIBLE_PROFILE.marginCall, FLEXIBLE_PROFILE.delayed, FLEXIBLE_PROFILE.liquidation, FLEXIBLE_PROFILE.graceHours], [80, 85, 93, 95, 24]);
  const locales = Object.keys(MESSAGES);
  assert.deepEqual(locales.sort(), ['en', 'pl', 'ru', 'uk']);
  const keySets = locales.map((locale) => Object.keys(MESSAGES[locale]).sort().join('|'));
  assert.ok(keySets.every((keys) => keys === keySets[0]));
  for (const locale of locales) {
    for (const key of ['title', 'priceStale', 'stalePrice', 'staleTiers', 'marketStale', 'confirmAssetSelection', 'thresholdNotReachedAtZero', 'zeroCollateral', 'nonUnique', 'thresholdLiquidation', 'constantDebtAssumption']) {
      assert.ok(translate(locale, key).length > 5, `${locale}.${key} is localized`);
    }
    assert.ok(translate(locale, 'emptyAssetsUnavailable').length > 5);
  }
});
