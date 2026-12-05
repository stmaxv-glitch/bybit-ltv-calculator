import { validateTiers } from './math.js';

export const STORAGE_KEYS = {
  current: 'bybit-ltv-calculator.current.v3',
  preferences: 'bybit-ltv-calculator.preferences.v3'
};

const MAX_ROWS = 1000;
const MAX_TICKER = /^[A-Z0-9._-]{1,24}$/;

export function safeRead(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}

export function safeWrite(key, value) {
  try {
    const raw = JSON.stringify(value, (_name, item) => item === Infinity ? 'Infinity' : item === -Infinity ? '-Infinity' : item);
    localStorage.setItem(key, raw);
    return true;
  }
  catch { return false; }
}

function record(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

function safeCoin(value) {
  const ticker = String(value || '').trim().toUpperCase();
  if (!MAX_TICKER.test(ticker)) throw new Error('Invalid asset ticker.');
  return ticker;
}

function finite(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1e35) throw new Error(`Invalid ${name}.`);
  return number;
}

export function validatePortfolio(value) {
  if (!record(value) || !Array.isArray(value.collateral) || value.collateral.length > MAX_ROWS) throw new Error('Invalid collateral portfolio.');
  const collateral = value.collateral.map((row) => {
    if (!record(row)) throw new Error('Invalid collateral row.');
    const quantity = row.quantity === '' || row.quantity === null || row.quantity === undefined ? '' : finite(row.quantity, 'collateral quantity');
    if (!Array.isArray(row.tiers) || row.tiers.length > 50) throw new Error('Invalid collateral tiers.');
    const tiers = row.tiers.length ? validateTiers(row.tiers) : [];
    return {
      id: String(row.id || crypto.randomUUID()), coin: row.coin === '' || row.coin === null || row.coin === undefined ? '' : safeCoin(row.coin), quantity, tiers,
      tierSource: row.tierSource === 'api' ? 'api' : 'auto',
      tierFetchedAt: Number.isFinite(Number(row.tierFetchedAt)) ? Math.max(0, Number(row.tierFetchedAt)) : 0,
      allowlistStatus: ['allowed', 'removed', 'unknown'].includes(row.allowlistStatus) ? row.allowlistStatus : 'unknown'
    };
  });
  return { collateral };
}

function validateReference(value) {
  if (!record(value)) return null;
  try {
    const ltv = finite(value.ltv, 'reference LTV');
    if (ltv < 0 || ltv > 1000) return null;
    const collateralValue = finite(value.collateralValue, 'reference collateral value');
    const debtValue = finite(value.debtValue, 'reference debt value');
    if (collateralValue <= 0 || debtValue < 0 || !record(value.prices)) return null;
    const prices = {};
    for (const [ticker, raw] of Object.entries(value.prices)) {
      const price = finite(raw, 'reference price');
      if (price <= 0) return null;
      prices[safeCoin(ticker)] = price;
    }
    return { ltv, collateralValue, debtValue, prices, signature: String(value.signature || ''), at: finite(value.at, 'reference time') };
  } catch { return null; }
}

export function loadCurrent() {
  const stored = safeRead(STORAGE_KEYS.current, null);
  if (!record(stored) || stored.schemaVersion !== 3) return { portfolio: { collateral: [] }, ltvInput: '', reference: null };
  try {
    return {
      portfolio: validatePortfolio(stored.portfolio),
      ltvInput: String(stored.ltvInput ?? '').slice(0, 40),
      reference: validateReference(stored.reference)
    };
  } catch { return { portfolio: { collateral: [] }, ltvInput: '', reference: null }; }
}

export function saveCurrent(portfolio, ltvInput, reference) {
  return safeWrite(STORAGE_KEYS.current, {
    schemaVersion: 3,
    portfolio: validatePortfolio(portfolio),
    ltvInput: String(ltvInput ?? '').slice(0, 40),
    reference: reference ? validateReference(reference) : null
  });
}
