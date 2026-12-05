import { API_ENDPOINTS } from './products.js';

const timeoutMs = 10000;

async function getJson(url, signal) {
  const response = await fetch(url, { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store', signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json();
  if (!json || json.retCode !== 0 || !json.result) throw new Error(json?.retMsg || 'Некорректный ответ API');
  return json;
}

function parseTiers(config) {
  return (config?.collateralRatioList || []).map((tier) => ({
    min: tier.minValue,
    max: tier.maxValue,
    ratio: tier.collateralRatio
  }));
}

export function normalizeCollateralResponse(json) {
  const map = {};
  for (const config of json.result.collateralRatioConfigList || []) {
    const tiers = parseTiers(config);
    for (const coin of String(config.currencies || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean)) {
      map[coin] = tiers;
    }
  }
  const allowedCoins = (json.result.currencyLiquidationList || []).map((row) => String(row.currency).trim().toUpperCase()).filter(Boolean);
  return { map, allowedCoins };
}

function quotePair(symbol) {
  const pair = String(symbol || '').toUpperCase();
  for (const quote of ['USDT', 'USDC', 'USD']) {
    if (pair.endsWith(quote) && pair.length > quote.length) return { coin: pair.slice(0, -quote.length), quote };
  }
  return null;
}

function positive(value) {
  const number = finiteOrNull(value);
  return number !== null && number > 0 ? number : null;
}

export function normalizePrices(linearJson, spotJson, fetchedAt = Date.now()) {
  const linear = linearJson?.result?.list || [];
  const spot = spotJson?.result?.list || [];
  const spotBySymbol = new Map(spot.map((row) => [String(row.symbol || '').toUpperCase(), row]));
  const usdIndexFor = (coin) => {
    const direct = spotBySymbol.get(`${coin}USD`);
    if (positive(direct?.usdIndexPrice)) return positive(direct.usdIndexPrice);
    if (positive(direct?.lastPrice)) return positive(direct.lastPrice);
    const stablePair = spotBySymbol.get(`${coin}USDT`);
    return positive(stablePair?.usdIndexPrice);
  };
  const usdcUsd = usdIndexFor('USDC');
  const stableQuoteUsd = { USD: 1 };
  if (usdcUsd) stableQuoteUsd.USDC = usdcUsd;
  const usdcUsdt = spotBySymbol.get('USDCUSDT');
  const usdcUsdtLast = positive(usdcUsdt?.lastPrice);
  if (positive(usdIndexFor('USDT'))) stableQuoteUsd.USDT = positive(usdIndexFor('USDT'));
  else if (usdcUsd && usdcUsdtLast) stableQuoteUsd.USDT = usdcUsd / usdcUsdtLast;

  const choose = (candidates) => candidates.sort((a, b) => {
    const rank = (quote) => quote === 'USDT' ? 0 : quote === 'USDC' ? 1 : 2;
    return rank(a.quoteCurrency) - rank(b.quoteCurrency) || a.symbol.localeCompare(b.symbol);
  })[0];
  const linearByCoin = new Map();
  for (const ticker of linear) {
    const pair = quotePair(ticker.symbol);
    if (!pair || !stableQuoteUsd[pair.quote]) continue;
    const quotePrice = positive(ticker.indexPrice);
    if (!quotePrice) continue;
    const item = { price: quotePrice * stableQuoteUsd[pair.quote], sourceKey: 'marketSourceIndex', source: 'Bybit linear index', symbol: ticker.symbol, quoteCurrency: pair.quote, quoteUsd: stableQuoteUsd[pair.quote], fetchedAt, apiTime: Number(linearJson?.time || 0) };
    const candidates = linearByCoin.get(pair.coin) || [];
    candidates.push(item); linearByCoin.set(pair.coin, candidates);
  }

  const spotByCoin = new Map();
  for (const ticker of spot) {
    const pair = quotePair(ticker.symbol);
    if (!pair) continue;
    const usdIndex = positive(ticker.usdIndexPrice);
    const lastPrice = positive(ticker.lastPrice);
    const price = usdIndex || (lastPrice && stableQuoteUsd[pair.quote] ? lastPrice * stableQuoteUsd[pair.quote] : null);
    if (!price) continue;
    const item = { price, sourceKey: usdIndex ? 'marketSourceSpotUsdIndex' : 'marketSourceSpotConverted', source: usdIndex ? 'Bybit Spot USD index price' : 'Bybit Spot last price converted', symbol: ticker.symbol, quoteCurrency: pair.quote, quoteUsd: stableQuoteUsd[pair.quote] ?? null, fetchedAt, apiTime: Number(spotJson?.time || 0) };
    const candidates = spotByCoin.get(pair.coin) || [];
    candidates.push(item); spotByCoin.set(pair.coin, candidates);
  }
  const prices = {};
  const coins = new Set([...linearByCoin.keys(), ...spotByCoin.keys()]);
  for (const coin of coins) {
    const linearItem = choose(linearByCoin.get(coin) || []);
    const spotItem = choose(spotByCoin.get(coin) || []);
    if (linearItem) prices[coin] = linearItem;
    else if (spotItem) prices[coin] = spotItem;
  }
  if (stableQuoteUsd.USDC && !prices.USDC) prices.USDC = { price: stableQuoteUsd.USDC, sourceKey: 'marketSourceSpotUsdIndex', source: 'Bybit Spot USD index price', symbol: usdcUsdt ? 'USDCUSDT usdIndexPrice' : 'USDCUSD', quoteCurrency: 'USD', quoteUsd: 1, fetchedAt, apiTime: Number(spotJson?.time || 0) };
  if (stableQuoteUsd.USDT && !prices.USDT) {
    const derived = !(positive(usdIndexFor('USDT')));
    prices.USDT = { price: stableQuoteUsd.USDT, sourceKey: derived ? 'marketSourceStableDerived' : 'marketSourceSpotUsdIndex', source: derived ? 'derived from Bybit stablecoin USD index and spot conversion' : 'Bybit Spot USD index price', symbol: derived ? 'USDCUSDT conversion' : 'USDTUSD', quoteCurrency: 'USD', quoteUsd: 1, fetchedAt, apiTime: Number(spotJson?.time || 0) };
  }
  return prices;
}

function finiteOrNull(value) {
  if (value === '' || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function task(fn) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fn(controller.signal); }
  finally { clearTimeout(timer); }
}

export async function fetchMarketData() {
  const startedAt = Date.now();
  const requests = [
    task((signal) => getJson(API_ENDPOINTS.linearTickers, signal)),
    task((signal) => getJson(API_ENDPOINTS.spotTickers, signal)),
    task((signal) => getJson(API_ENDPOINTS.collateral, signal))
  ];
  const results = await Promise.allSettled(requests);
  const completedAt = Date.now();
  const problems = [];
  const [linearResult, spotResult, collateralResult] = results;
  if (linearResult.status !== 'fulfilled') problems.push(`linear index: ${linearResult.reason?.message || 'network error'}`);
  if (spotResult.status !== 'fulfilled') problems.push(`spot fallback: ${spotResult.reason?.message || 'network error'}`);
  const prices = normalizePrices(linearResult.status === 'fulfilled' ? linearResult.value : null, spotResult.status === 'fulfilled' ? spotResult.value : null, completedAt);
  let collateral = { map: {}, allowedCoins: [] };
  if (collateralResult.status === 'fulfilled') collateral = normalizeCollateralResponse(collateralResult.value);
  else problems.push(`collateral data: ${collateralResult.reason?.message || 'network error'}`);
  const collateralCoins = [...new Set(collateral.allowedCoins)].sort();
  const feeds = {
    prices: { ok: Object.keys(prices).length > 0, fetchedAt: Object.keys(prices).length ? completedAt : 0, apiTime: linearResult.status === 'fulfilled' ? Number(linearResult.value.time || 0) : spotResult.status === 'fulfilled' ? Number(spotResult.value.time || 0) : null },
    collateral: { ok: collateralResult.status === 'fulfilled', fetchedAt: collateralResult.status === 'fulfilled' ? completedAt : 0, apiTime: collateralResult.status === 'fulfilled' ? Number(collateralResult.value.time || 0) : null }
  };
  return {
    prices, collateral: collateral.map,
    collateralCoins, problems,
    fetchedAt: completedAt, startedAt, feeds
  };
}
