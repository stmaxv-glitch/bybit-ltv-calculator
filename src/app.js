import { FLEXIBLE_PROFILE } from './products.js';
import { fetchMarketData } from './market.js';
import { adjustedValue, aggregateCollateral, computePortfolio, solvePriceThreshold, validateTiers } from './math.js';
import { applyLanguage, translate } from './i18n.js';
import { loadCurrent, safeRead, safeWrite, saveCurrent, STORAGE_KEYS } from './storage.js';

const $ = (id) => document.getElementById(id);
const NAMES = {
  BTC:'Bitcoin', ETH:'Ethereum', XAUT:'Tether Gold', USDT:'Tether', USDC:'USD Coin', SOL:'Solana', XRP:'XRP',
  BNB:'BNB', DOGE:'Dogecoin', ADA:'Cardano', TRX:'TRON', LINK:'Chainlink', LTC:'Litecoin', HYPE:'Hyperliquid',
  DOT:'Polkadot', AVAX:'Avalanche', SHIB:'Shiba Inu', BCH:'Bitcoin Cash', TON:'Toncoin', XLM:'Stellar',
  METH:'Mantle Staked Ether', WBTC:'Wrapped Bitcoin', PAXG:'Pax Gold'
};
const THRESHOLDS = [
  ['marginCall', 'thresholdMargin'], ['delayed', 'thresholdDelayed'], ['liquidation', 'thresholdLiquidation']
];
const MAX_PRICE_AGE_MS = 60_000;
const PRICE_SIGNIFICANT_DIGITS = 8;
const restored = loadCurrent();
const preferenceValue = safeRead(STORAGE_KEYS.preferences, {});
const savedPreferences = preferenceValue && typeof preferenceValue === 'object' && !Array.isArray(preferenceValue) ? preferenceValue : {};
const state = {
  locale: ['ru', 'en', 'uk', 'pl'].includes(savedPreferences.locale) ? savedPreferences.locale : 'ru',
  theme: savedPreferences.theme === 'light' ? 'light' : 'dark',
  portfolio: restored.portfolio,
  ltvInput: restored.ltvInput,
  reference: restored.reference,
  market: { prices: {}, collateral: {}, collateralCoins: [], problems: [], fetchedAt: 0, feeds: { prices: { ok: false }, collateral: { ok: false } } },
  refreshing: false,
  toastTimer: null,
  freshnessTimer: null,
  wasHidden: false,
  refreshGeneration: 0,
  refreshAgain: false
};

function t(key) { return translate(state.locale, key); }
function clone(value) { return structuredClone(value); }
function ticker(value) { return String(value || '').trim().toUpperCase(); }
function id() { return crypto.randomUUID(); }
function make(tag, className = '', content = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== '') element.textContent = String(content);
  return element;
}
function formatter(options = {}) { return new Intl.NumberFormat(state.locale, options); }
function number(value, digits = 2) {
  if (!Number.isFinite(Number(value))) return '—';
  return formatter({ maximumFractionDigits: digits }).format(Number(value));
}
function priceNumber(value) {
  if (value === null || value === undefined || value === '') return '—';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  return formatter({ maximumSignificantDigits: PRICE_SIGNIFICANT_DIGITS }).format(numeric);
}
function priceUsd(value) {
  return `${priceNumber(value)} ${t('usdUnit')}`;
}
function usd(value, digits = 2) {
  if (value === Infinity) return '∞';
  if (!Number.isFinite(Number(value))) return '—';
  return `${number(value, digits)} ${t('usdUnit')}`;
}
function percentage(value, digits = 2) {
  if (value === Infinity) return '∞%';
  if (!Number.isFinite(Number(value))) return '—';
  return `${number(value, digits)}%`;
}
function timeLabel(value) {
  const time = Number(value);
  if (!Number.isFinite(time) || time <= 0) return '';
  return new Date(time).toLocaleTimeString(state.locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
function persistPreferences() {
  safeWrite(STORAGE_KEYS.preferences, { locale: state.locale, theme: state.theme });
}
function persistCurrent() {
  try {
    if (!saveCurrent(state.portfolio, state.ltvInput, state.reference)) toast(t('saveFailed'));
  } catch { toast(t('saveFailed')); }
}
function toast(message) {
  const target = $('toast');
  target.textContent = message;
  target.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => target.classList.remove('show'), 2200);
}

function sourceText(info) {
  if (!info) return t('priceUnavailable');
  const source = t(info.sourceKey || 'marketSourceIndex');
  const symbol = info.symbol ? ` · ${info.symbol}` : '';
  const quote = info.quoteCurrency && info.quoteCurrency !== 'USD' ? ` · ${info.quoteCurrency}/USD ${priceNumber(info.quoteUsd)}` : '';
  const ageMs = Number.isFinite(info.fetchedAt) && info.fetchedAt > 0 ? Math.max(0, Date.now() - info.fetchedAt) : Infinity;
  const feedFresh = state.market.feeds.prices?.ok === true;
  const age = Number.isFinite(ageMs) ? ` · ${t('marketAge')}: ${number(ageMs / 1000, 0)}s · ${t(!feedFresh || ageMs > MAX_PRICE_AGE_MS ? 'priceStale' : 'priceFresh')}` : '';
  return `${source}${symbol}${quote}${age}`;
}
function priceFor(coin) {
  return state.market.prices[ticker(coin)] || null;
}
function currentPrices() {
  const prices = {};
  for (const row of state.portfolio.collateral) {
    const coin = ticker(row.coin);
    const item = priceFor(coin);
    if (coin && item && Number(item.price) > 0) prices[coin] = Number(item.price);
  }
  return prices;
}
function materializeCollateral() {
  return state.portfolio.collateral.map((row) => ({
    id: row.id, coin: ticker(row.coin), quantity: row.quantity,
    tiers: clone(row.tiers || []), price: priceFor(row.coin)?.price
  }));
}
function portfolioSignature() {
  return JSON.stringify(state.portfolio.collateral.map((row) => ({
    id: row.id, coin: ticker(row.coin), quantity: row.quantity
  })));
}
function signatureInputs(signature) {
  try {
    const rows = JSON.parse(signature);
    if (!Array.isArray(rows)) return null;
    return JSON.stringify(rows.map((row) => ({ id: row.id, coin: ticker(row.coin), quantity: row.quantity })));
  } catch { return null; }
}
function validLtvInput() {
  if (String(state.ltvInput).trim() === '') return null;
  const value = Number(state.ltvInput);
  return Number.isFinite(value) && value >= 0 && value <= 1000 ? value : null;
}
function referenceIsDirty() {
  return Boolean(state.reference) && (
    validLtvInput() === null
    || Number(state.reference.ltv) !== validLtvInput()
    || signatureInputs(state.reference.signature) !== portfolioSignature()
  );
}

function applyLanguageAndTheme() {
  applyLanguage(state.locale);
  document.title = t('documentTitle');
  document.documentElement.dataset.theme = state.theme;
  $('language').value = state.locale;
  $('theme').value = state.theme;
}

function renderMarketStatus() {
  const status = $('market-status');
  const text = $('market-status-text');
  const feeds = state.market.feeds || {};
  const successCount = [feeds.prices?.ok, feeds.collateral?.ok].filter(Boolean).length;
  if (!state.market.fetchedAt) {
    status.className = 'market-status';
    text.textContent = t('marketLoading');
  } else if (successCount === 0) {
    status.className = 'market-status warn';
    text.textContent = t('marketUnavailable');
  } else if (successCount < 2) {
    status.className = 'market-status warn';
    text.textContent = t('marketPartial');
  } else if ([feeds.prices, feeds.collateral].some((feed) => !feed.fetchedAt || Date.now() - feed.fetchedAt > MAX_PRICE_AGE_MS)) {
    status.className = 'market-status warn';
    text.textContent = t('marketStale');
  } else {
    status.className = 'market-status ok';
    text.textContent = `${t('marketFresh')} · ${state.market.collateralCoins.length} ${t('collateralTitle').toLocaleLowerCase(state.locale)} · XAUT ${state.market.collateralCoins.includes('XAUT') ? '✓' : '—'}`;
  }
  const successfulTimes = [feeds.prices, feeds.collateral].filter((feed) => feed?.ok && feed.fetchedAt).map((feed) => feed.fetchedAt);
  const displayedAt = successfulTimes.length ? Math.min(...successfulTimes) : state.market.fetchedAt;
  $('market-updated').textContent = displayedAt ? `${t('marketUpdated')}: ${timeLabel(displayedAt)}` : '';
}

function renderCoinOptions() {
  const list = $('collateral-options');
  const coins = new Set([...state.market.collateralCoins, ...state.portfolio.collateral.map((row) => ticker(row.coin)).filter(Boolean)]);
  const sortedCoins = [...coins].sort();
  if ([...list.options].map((option) => option.value).join('|') === sortedCoins.join('|')) return;
  list.replaceChildren();
  for (const coin of sortedCoins) {
    const option = make('option');
    option.value = coin;
    if (NAMES[coin]) option.label = `${NAMES[coin]} (${coin})`;
    list.append(option);
  }
}

function tierAgeLabel(row) {
  const age = row.tierFetchedAt ? Math.max(0, Date.now() - row.tierFetchedAt) : Infinity;
  return !state.market.feeds.collateral?.ok || age > MAX_PRICE_AGE_MS ? t('tierStale') : t('tierCurrent');
}

function renderTierDetails(row, card) {
  if (!row.tiers?.length) {
    const warning = make('p', 'entry-note warning', t('tierUnavailable'));
    warning.dataset.dynamicWarning = '';
    card.append(warning);
    return;
  }
  const details = make('details', 'tier-details');
  const summary = make('summary', '', `${t('tierTitle')} · ${t('tierSourceApi')} · ${tierAgeLabel(row)}`);
  const list = make('ul', 'tier-list');
  for (const tier of row.tiers) {
    const max = Number.isFinite(Number(tier.max)) ? usd(Number(tier.max), 0) : '∞';
    const line = make('li', '', `${t('tierFrom')} ${usd(Number(tier.min), 0)} ${t('tierTo')} ${max} · ${t('ratio')} ${percentage(Number(tier.ratio) * 100, 2)}`);
    list.append(line);
  }
  details.append(summary, list);
  card.append(details);
}

function rowAdjustedValue(row) {
  const price = Number(priceFor(row.coin)?.price);
  if (!row.coin || row.quantity === '' || !Number.isFinite(Number(row.quantity)) || !Number.isFinite(price) || !row.tiers?.length) return '—';
  try { return usd(adjustedValue(Number(row.quantity) * price, row.tiers)); }
  catch { return '—'; }
}

function createAssetCard(index) {
  const card = make('article', 'entry-card');
  card.dataset.index = String(index);
  const top = make('div', 'entry-top');
  const coinLabel = make('label', 'field');
  coinLabel.append(make('span'));
  const coinInput = make('input');
  coinInput.type = 'text'; coinInput.autocomplete = 'off'; coinInput.setAttribute('list', 'collateral-options');
  coinInput.dataset.field = 'coin'; coinInput.placeholder = t('chooseAsset');
  coinLabel.append(coinInput);
  const quantityLabel = make('label', 'field');
  quantityLabel.append(make('span'));
  const quantity = make('input');
  quantity.type = 'number'; quantity.min = '0'; quantity.step = 'any'; quantity.placeholder = '0'; quantity.dataset.field = 'quantity';
  quantityLabel.append(quantity);
  const priceLabel = make('label', 'field');
  priceLabel.append(make('span'));
  const price = make('div', 'value-box');
  price.dataset.currentPrice = '';
  priceLabel.append(price);
  const valueLabel = make('div', 'field');
  valueLabel.append(make('span'));
  valueLabel.append(make('div', 'value-box adjusted-value'));
  const remove = make('button', 'remove-button', '×');
  remove.type = 'button'; remove.dataset.action = 'remove'; remove.dataset.i18nAriaLabel = 'remove';
  top.append(coinLabel, quantityLabel, priceLabel, valueLabel, remove);
  card.append(top);
  return card;
}

function syncAssetCard(card, row, index) {
  card.dataset.index = String(index);
  card.dataset.rowId = row.id;
  const [coinText, quantityText, priceText, adjustedText] = card.querySelectorAll('.field > span');
  coinText.textContent = t('asset');
  quantityText.textContent = t('quantity');
  priceText.textContent = `${t('currentPrice')}, USD`;
  adjustedText.textContent = t('adjustedValue');
  const coinInput = card.querySelector('[data-field="coin"]');
  if (document.activeElement !== coinInput && coinInput.value !== ticker(row.coin)) coinInput.value = ticker(row.coin);
  coinInput.placeholder = t('chooseAsset');
  const quantity = card.querySelector('[data-field="quantity"]');
  if (document.activeElement !== quantity) {
    const savedQuantity = row.quantity === '' ? '' : String(row.quantity);
    if (quantity.value !== savedQuantity) quantity.value = savedQuantity;
  }
  const currentPrice = priceFor(row.coin)?.price;
  card.querySelector('[data-current-price]').textContent = currentPrice ? priceUsd(Number(currentPrice)) : '—';
  card.querySelector('.adjusted-value').textContent = rowAdjustedValue(row);
  const remove = card.querySelector('[data-action="remove"]');
  remove.setAttribute('aria-label', t('remove'));
  card.querySelectorAll('.price-source,.tier-details,[data-dynamic-warning]').forEach((element) => element.remove());
  if (row.coin) {
    card.append(make('small', 'entry-note price-source', sourceText(priceFor(row.coin))));
    if (row.allowlistStatus === 'removed') {
      const warning = make('p', 'entry-note warning', t('collateralRemoved'));
      warning.dataset.dynamicWarning = '';
      card.append(warning);
    }
    renderTierDetails(row, card);
  }
}

function renderAssets() {
  const root = $('asset-list');
  const rows = state.portfolio.collateral;
  const desiredIds = new Set(rows.map((row) => row.id));
  for (const card of [...root.children]) if (!desiredIds.has(card.dataset.rowId)) card.remove();
  rows.forEach((row, index) => {
    let card = [...root.children].find((item) => item.dataset.rowId === row.id);
    if (!card) card = createAssetCard(index);
    syncAssetCard(card, row, index);
    const current = root.children[index];
    if (current !== card) root.insertBefore(card, current || null);
  });
  const empty = $('empty-assets');
  empty.hidden = rows.length > 0;
  empty.textContent = state.market.fetchedAt && !state.market.collateralCoins.length ? t('emptyAssetsUnavailable') : t('emptyAssets');
}

function updateAdjustedValue(card) {
  const index = Number(card.dataset.index);
  const row = state.portfolio.collateral[index];
  const value = card.querySelector('.adjusted-value');
  if (row && value) value.textContent = rowAdjustedValue(row);
}

function scheduleFreshnessExpiry() {
  clearTimeout(state.freshnessTimer);
  const feeds = state.market.feeds || {};
  const timestamps = [feeds.prices?.fetchedAt, feeds.collateral?.fetchedAt];
  for (const row of state.portfolio.collateral) timestamps.push(priceFor(row.coin)?.fetchedAt, row.tierFetchedAt);
  const validTimes = timestamps.filter((value) => Number.isFinite(value) && value > 0);
  if (!validTimes.length) return;
  const deadline = Math.min(...validTimes) + MAX_PRICE_AGE_MS + 1;
  const delay = deadline - Date.now();
  if (delay <= 0) return;
  state.freshnessTimer = window.setTimeout(() => {
    renderMarketStatus();
    renderAssets();
    renderResults();
  }, delay);
}

function assetPrices() {
  if (state.portfolio.collateral.some((row) => row.coinEditPending)) throw Object.assign(new Error(), { code: 'asset-selection-pending' });
  const prices = currentPrices();
  for (const row of state.portfolio.collateral) {
    if (!ticker(row.coin)) throw Object.assign(new Error(), { code: 'missing-coin' });
    if (row.allowlistStatus === 'removed') throw Object.assign(new Error(), { code: 'unavailable-asset' });
    if (!Number.isFinite(Number(row.quantity)) || row.quantity === '') throw Object.assign(new Error(), { code: 'missing-quantity' });
    if (!row.tiers?.length) throw Object.assign(new Error(), { code: 'missing-tiers' });
    const info = priceFor(row.coin);
    if (!info || !Number.isFinite(prices[ticker(row.coin)]) || prices[ticker(row.coin)] <= 0) throw Object.assign(new Error(), { code: 'missing-price' });
    if (!Number.isFinite(info.fetchedAt) || info.fetchedAt <= 0 || Date.now() - info.fetchedAt > MAX_PRICE_AGE_MS) throw Object.assign(new Error(), { code: 'stale-price' });
    if (!Number.isFinite(row.tierFetchedAt) || row.tierFetchedAt <= 0 || Date.now() - row.tierFetchedAt > MAX_PRICE_AGE_MS) throw Object.assign(new Error(), { code: 'stale-tiers' });
  }
  if (!state.market.feeds.prices?.ok || !state.market.feeds.collateral?.ok) throw Object.assign(new Error(), { code: 'api-unavailable' });
  return prices;
}

function referenceCollateralValue(prices) {
  const groups = aggregateCollateral(materializeCollateral());
  return groups.reduce((sum, row) => {
    const price = Number(prices[row.coin]);
    if (!Number.isFinite(price) || price <= 0) throw Object.assign(new Error(), { code: 'missing-price' });
    return sum + adjustedValue(row.quantity * price, row.tiers);
  }, 0);
}

function setMessage(key, type = 'info') {
  const element = $('calculation-message');
  element.hidden = false;
  element.className = `notice notice-${type}`;
  element.textContent = t(key);
}
function clearResults() {
  $('portfolio-summary').replaceChildren();
  $('liquidation-prices').replaceChildren();
}

function metricTile(label, value, primary = false) {
  const tile = make('div', `metric-tile${primary ? ' primary' : ''}`);
  tile.append(make('div', 'metric-label', label), make('div', 'metric-value', value));
  return tile;
}

function solverLabel(result) {
  switch (result.status) {
    case 'already-reached': return t('alreadyReached');
    case 'no-solution': return t('noSolution');
    case 'insufficient-data': return t('insufficientData');
    case 'tier-range': return t('tierRange');
    case 'no-finite-price': return t('noFinitePrice');
    case 'threshold-not-reached-at-zero': return t('thresholdNotReachedAtZero');
    case 'numerical-error': return t('rootError');
    case 'non-unique': return t('nonUnique');
    default: return t('noSolution');
  }
}

function renderThresholdCard(labelKey, level, result, price) {
  const primary = labelKey === 'thresholdLiquidation';
  const card = make('div', `threshold-card${primary ? ' primary' : ''}`);
  card.append(make('div', 'threshold-label', `${t(labelKey)} · ${percentage(level, 0)}`));
  if (result.status !== 'ok') {
    card.append(make('div', 'threshold-price', solverLabel(result)));
    return card;
  }
  const thresholdPrice = result.nearest;
  const distance = Math.abs((thresholdPrice / price - 1) * 100);
  const direction = thresholdPrice < price ? 'decrease' : 'increase';
  card.append(
    make('div', 'threshold-price', priceUsd(thresholdPrice)),
    make('div', 'threshold-distance', `${t('distance')}: ${number(distance, 2)}% ${t(direction)}`)
  );
  return card;
}

function renderRiskPrices(portfolio, prices, currentResult) {
  const root = $('liquidation-prices');
  root.replaceChildren();
  if (currentResult.debtValue <= 0) {
    setMessage('zeroDebt', 'info');
    return;
  }
  if (currentResult.collateralAdjusted <= 0) {
    setMessage('zeroCollateralCritical', 'critical');
  }
  const debtPortfolio = { collateral: portfolio.collateral, debtValue: state.reference.debtValue };
  const coins = [...new Set(portfolio.collateral.map((row) => ticker(row.coin)))];
  for (const coin of coins) {
    const info = priceFor(coin);
    const price = Number(prices[coin]);
    const card = make('article', 'asset-risk-card');
    const heading = make('div', 'asset-risk-head');
    const title = make('strong', '', `${NAMES[coin] ? `${NAMES[coin]} · ` : ''}${coin}`);
    const detail = make('small', '', `${t('currentPrice')}: ${priceUsd(price)} · ${sourceText(info)}`);
    heading.append(title, detail);
    card.append(heading);
    const grid = make('div', 'threshold-grid');
    for (const [key, labelKey] of THRESHOLDS) {
      const target = FLEXIBLE_PROFILE[key];
      const result = currentResult.ltv >= target
        ? { status: 'already-reached' }
        : solvePriceThreshold(debtPortfolio, coin, target, 'down', prices);
      grid.append(renderThresholdCard(labelKey, target, result, price));
    }
    card.append(grid);
    root.append(card);
  }
}

function portfolioAtDebt(debtValue) {
  return { collateral: materializeCollateral(), debtValue };
}

function renderResults() {
  clearResults();
  if (state.portfolio.collateral.some((row) => row.coinEditPending)) {
    setMessage('confirmAssetSelection', 'warning');
    return;
  }
  if (!state.reference) {
    setMessage(validLtvInput() !== null ? 'needReferenceData' : 'needInputs', 'info');
    return;
  }
  if (referenceIsDirty()) {
    $('reference-label').textContent = `${t('referenceNeedsRefresh')} · ${percentage(state.reference.ltv, 2)} @ ${timeLabel(state.reference.at)}`;
    setMessage('referenceNeedsRefresh', 'warning');
    return;
  }
  try {
    const prices = assetPrices();
    const raw = portfolioAtDebt(state.reference.debtValue);
    const result = computePortfolio(raw, prices);
    $('calculation-message').hidden = true;
    const summary = $('portfolio-summary');
    summary.append(
      metricTile(t('currentLtv'), percentage(result.ltv), true),
      metricTile(t('totalCollateral'), usd(result.collateralGross)),
      metricTile(t('adjustedCollateral'), usd(result.collateralAdjusted)),
      metricTile(t('impliedDebt'), usd(state.reference.debtValue))
    );
    $('reference-label').textContent = `${t('referenceSet')}: ${t('referenceLtv')} ${percentage(state.reference.ltv)} · ${t('impliedDebt')} ${usd(state.reference.debtValue)} · ${timeLabel(state.reference.at)}`;
    renderRiskPrices(raw, prices, result);
  } catch (error) {
    clearResults();
    const code = error?.code === 'unavailable-asset' ? 'unavailableAsset' : ({
      'missing-coin': 'missingCoin', 'missing-quantity': 'missingQuantity', 'missing-price': 'missingPrice', 'missing-tiers': 'missingTiers', 'asset-selection-pending': 'confirmAssetSelection',
      'stale-price': 'stalePrice', 'stale-tiers': 'staleTiers', 'zero-collateral': 'zeroCollateral', 'api-unavailable': 'marketUnavailable'
    }[error?.code] || 'invalidInput');
    setMessage(code, ['missingPrice', 'missingTiers', 'stalePrice', 'staleTiers', 'zeroCollateral', 'marketUnavailable'].includes(code) ? 'warning' : 'info');
  }
}

function renderReferenceStatus() {
  const label = $('reference-label');
  if (!state.reference) label.textContent = t('referenceUnset');
  else if (!referenceIsDirty()) label.textContent = `${t('referenceSet')}: ${t('referenceLtv')} ${percentage(state.reference.ltv)} · ${timeLabel(state.reference.at)}`;
}

function renderAll() {
  applyLanguageAndTheme();
  renderMarketStatus();
  renderCoinOptions();
  renderAssets();
  renderReferenceStatus();
  renderResults();
}

function applyMarketToRows(result) {
  if (!result.feeds.collateral.ok) return;
  const allowed = new Set(result.collateralCoins);
  for (const row of state.portfolio.collateral) {
    const coin = ticker(row.coin);
    if (!coin) continue;
    if (!allowed.has(coin)) {
      row.allowlistStatus = 'removed';
      row.tiers = [];
      row.tierSource = 'auto';
      row.tierFetchedAt = result.feeds.collateral.fetchedAt || Date.now();
      continue;
    }
    row.allowlistStatus = 'allowed';
    const tiers = result.collateral[coin];
    if (Array.isArray(tiers) && tiers.length) {
      try {
        row.tiers = validateTiers(tiers);
        row.tierSource = 'api';
        row.tierFetchedAt = result.feeds.collateral.fetchedAt || Date.now();
      } catch {
        row.tiers = [];
        row.tierSource = 'auto';
      }
    } else {
      row.tiers = [];
      row.tierSource = 'auto';
    }
  }
  if (!state.portfolio.collateral.length && result.collateralCoins.length) {
    state.portfolio.collateral.push({
      id: id(), coin: '', quantity: '', tiers: [],
      tierSource: 'auto', tierFetchedAt: 0, allowlistStatus: 'unknown'
    });
  }
}

async function refreshMarket() {
  if (state.refreshing) { state.refreshAgain = true; return; }
  state.refreshing = true;
  const generation = state.refreshGeneration;
  $('refresh-market').disabled = true;
  try {
    const result = await fetchMarketData();
    if (generation !== state.refreshGeneration) { state.refreshAgain = true; return; }
    const previous = state.market;
    if (!result.feeds.prices.ok) {
      result.prices = previous.prices;
      result.feeds.prices = { ...result.feeds.prices, fetchedAt: previous.feeds?.prices?.fetchedAt || 0 };
    }
    if (!result.feeds.collateral.ok) {
      result.collateral = previous.collateral;
      result.collateralCoins = previous.collateralCoins;
      result.feeds.collateral = { ...result.feeds.collateral, fetchedAt: previous.feeds?.collateral?.fetchedAt || 0 };
    }
    state.market = result;
    applyMarketToRows(result);
    renderAll();
    persistCurrent();
    scheduleFreshnessExpiry();
  } catch {
    if (generation !== state.refreshGeneration) { state.refreshAgain = true; return; }
    state.market.feeds = {
      prices: { ...state.market.feeds?.prices, ok: false },
      collateral: { ...state.market.feeds?.collateral, ok: false }
    };
    state.market.problems.push(t('refreshFailed'));
    renderMarketStatus(); renderAssets(); renderResults();
    toast(t('refreshFailed'));
  } finally {
    state.refreshing = false;
    $('refresh-market').disabled = false;
    if (state.refreshAgain) {
      state.refreshAgain = false;
      void refreshMarket();
    }
  }
}

function addAsset() {
  const options = state.market.collateralCoins;
  if (!options.length || !state.market.feeds.collateral?.ok) {
    toast(t('marketUnavailable'));
    return;
  }
  state.portfolio.collateral.push({ id: id(), coin: '', quantity: '', tiers: [], tierSource: 'auto', tierFetchedAt: 0, allowlistStatus: 'unknown' });
  persistCurrent(); renderAll();
}

function removeAsset(index) {
  state.portfolio.collateral.splice(index, 1);
  persistCurrent(); renderAll();
}

function handleAssetInput(event) {
  const input = event.target;
  const card = input.closest('.entry-card');
  const row = state.portfolio.collateral[Number(card?.dataset.index)];
  if (!row) return;
  if (input.dataset.field === 'coin') {
    row.coinEditPending = ticker(input.value) !== ticker(row.coin);
    renderResults();
    return;
  }
  if (input.dataset.field !== 'quantity') return;
  row.quantity = input.value === '' ? '' : Number(input.value);
  updateAdjustedValue(card);
  persistCurrent(); renderReferenceStatus(); renderResults();
}

function handleAssetChange(event) {
  const input = event.target;
  if (input.dataset.field !== 'coin') return;
  const card = input.closest('.entry-card');
  const index = Number(card?.dataset.index);
  const row = state.portfolio.collateral[index];
  if (!row) return;
  const coin = ticker(input.value);
  const validFormat = /^[A-Z0-9._-]{1,24}$/.test(coin);
  const allowed = state.market.collateralCoins.includes(coin);
  const duplicate = state.portfolio.collateral.some((other, otherIndex) => otherIndex !== index && ticker(other.coin) === coin);
  if (coin && (!validFormat || !allowed || duplicate)) {
    row.coin = '';
    row.coinEditPending = false;
    row.allowlistStatus = 'unknown';
    row.tiers = [];
    row.tierSource = 'auto';
    row.tierFetchedAt = 0;
    persistCurrent();
    toast(duplicate ? t('duplicateAsset') : allowed ? t('invalidInput') : t('unavailableAsset'));
    renderAll();
    return;
  }
  row.coin = coin;
  row.coinEditPending = false;
  row.allowlistStatus = coin ? 'allowed' : 'unknown';
  try { row.tiers = coin ? validateTiers(state.market.collateral[coin] || []) : []; } catch { row.tiers = []; }
  row.tierSource = row.tiers.length ? 'api' : 'auto';
  row.tierFetchedAt = state.market.feeds.collateral?.fetchedAt || 0;
  persistCurrent(); renderAll();
}

function confirmReference() {
  const ltv = validLtvInput();
  if (ltv === null) { setMessage('invalidLtv', 'warning'); return; }
  try {
    const prices = assetPrices();
    const collateralValue = referenceCollateralValue(prices);
    if (!Number.isFinite(collateralValue) || collateralValue <= 0) throw Object.assign(new Error(), { code: 'zero-collateral' });
    const reference = {
      ltv, collateralValue, debtValue: collateralValue * ltv / 100,
      prices: { ...prices }, signature: portfolioSignature(), at: Date.now()
    };
    if (!Number.isFinite(reference.debtValue) || reference.debtValue < 0) throw Object.assign(new Error(), { code: 'invalid-debt' });
    state.reference = reference;
    persistCurrent();
    renderReferenceStatus(); renderResults();
  } catch (error) {
    const key = error?.code === 'missing-coin' ? 'missingCoin'
      : error?.code === 'missing-quantity' ? 'missingQuantity'
        : error?.code === 'missing-price' ? 'missingPrice'
          : error?.code === 'missing-tiers' ? 'missingTiers'
            : error?.code === 'asset-selection-pending' ? 'confirmAssetSelection'
              : error?.code === 'stale-price' ? 'stalePrice'
                : error?.code === 'stale-tiers' ? 'staleTiers'
                  : error?.code === 'zero-collateral' ? 'zeroCollateral'
                : error?.code === 'unavailable-asset' ? 'unavailableAsset' : 'needReferenceData';
    setMessage(key, 'warning');
  }
}

function bindEvents() {
  $('language').addEventListener('change', () => { state.locale = $('language').value; persistPreferences(); renderAll(); });
  $('theme').addEventListener('change', () => { state.theme = $('theme').value === 'light' ? 'light' : 'dark'; persistPreferences(); applyLanguageAndTheme(); });
  $('refresh-market').addEventListener('click', refreshMarket);
  $('add-asset').addEventListener('click', addAsset);
  $('confirm-reference').addEventListener('click', confirmReference);
  $('current-ltv').value = state.ltvInput;
  $('current-ltv').addEventListener('input', () => {
    state.ltvInput = $('current-ltv').value;
    persistCurrent(); renderReferenceStatus(); renderResults();
    if (state.ltvInput && !validLtvInput()) setMessage('invalidLtv', 'warning');
  });
  $('asset-list').addEventListener('input', handleAssetInput);
  $('asset-list').addEventListener('change', handleAssetChange);
  $('asset-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="remove"]');
    if (button) removeAsset(Number(button.closest('.entry-card')?.dataset.index));
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { state.wasHidden = true; return; }
    if (!state.wasHidden) return;
    state.wasHidden = false;
    state.refreshGeneration++;
    state.market.feeds = {
      prices: { ...state.market.feeds?.prices, ok: false },
      collateral: { ...state.market.feeds?.collateral, ok: false }
    };
    renderMarketStatus(); renderAssets(); renderResults();
    void refreshMarket();
  });
}

function initialize() {
  bindEvents();
  renderAll();
  refreshMarket();
  window.setInterval(() => { if (!document.hidden) refreshMarket(); }, 15000);
}

initialize();
