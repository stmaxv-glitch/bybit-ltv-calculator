import test from 'node:test';
import assert from 'node:assert/strict';
import { adjustedValue, aggregateCollateral, computePortfolio, solveJointDropThreshold, solvePriceThreshold, validateTiers } from '../src/math.js';

const flat = [{ min: 0, max: Infinity, ratio: 1 }];
const collateral = (coin, quantity, price, tiers = flat) => ({ coin, quantity, price, tiers });
const anchoredPortfolio = (coin, quantity, price, ltv, tiers = flat) => {
  const adjusted = adjustedValue(quantity * price, tiers);
  return { collateral: [collateral(coin, quantity, price, tiers)], debtValue: adjusted * ltv / 100 };
};

test('single BTC collateral at 70% LTV reproduces all Crypto Loans threshold prices', () => {
  const portfolio = anchoredPortfolio('BTC', 1, 100000, 70);
  const prices = { BTC: 100000 };
  const expected = [[85, 82352.9411764706], [93, 75268.8172043011], [95, 73684.2105263158]];
  assert.equal(computePortfolio(portfolio, prices).ltv, 70);
  for (const [ltv, price] of expected) {
    const result = solvePriceThreshold(portfolio, 'BTC', ltv, 'down', prices);
    assert.equal(result.status, 'ok');
    assert.ok(Math.abs(result.nearest - price) < 1e-7);
    assert.equal(result.residuals[0].validResidual, true);
  }
});

test('very small positive market prices still produce a finite threshold root with a checked residual', () => {
  const portfolio = anchoredPortfolio('BTC', 1, 1e-8, 70, [{ min: 0, max: Infinity, ratio: 0.95 }]);
  const result = solvePriceThreshold(portfolio, 'BTC', 95, 'down', { BTC: 1e-8 });
  assert.equal(result.status, 'ok');
  assert.ok(result.nearest > 0);
  assert.ok(Math.abs(result.nearest - 1e-8 * 70 / 95) < 1e-22);
  assert.equal(result.residuals[0].validResidual, true);
});

test('multiple collateral assets share a fixed USD debt and each conditional root holds other prices fixed', () => {
  const portfolio = {
    collateral: [collateral('BTC', 0.5, 100000), collateral('ETH', 10, 2000, [{ min: 0, max: Infinity, ratio: 0.9 }])],
    debtValue: 34000
  };
  const prices = { BTC: 100000, ETH: 2000 };
  assert.equal(computePortfolio(portfolio, prices).ltv, 50);
  const btc = solvePriceThreshold(portfolio, 'BTC', 95, 'down', prices);
  assert.equal(btc.status, 'ok');
  assert.ok(Math.abs(btc.nearest - ((34000 / 0.95 - 18000) / 0.5)) < 1e-7);
  assert.equal(solvePriceThreshold(portfolio, 'ETH', 95, 'down', prices).status, 'threshold-not-reached-at-zero');
});

test('duplicate collateral rows are aggregated before applying the tier schedule', () => {
  const tiers = [{ min: 0, max: 1000, ratio: 1 }, { min: 1000, max: 2000, ratio: 0.5 }, { min: 2000, max: Infinity, ratio: 0 }];
  const rows = aggregateCollateral([collateral('XAUT', 0.5, 1500, tiers), collateral('XAUT', 0.5, 1500, tiers)]);
  assert.equal(rows[0].quantity, 1);
  assert.equal(adjustedValue(rows[0].quantity * 1500, rows[0].tiers), 1250);
  const result = computePortfolio({ collateral: rows, debtValue: 1000 }, { XAUT: 1500 });
  assert.equal(result.collateralAdjusted, 1250);
});

test('tier ratios apply to their USD value portions and handle a tier transition', () => {
  const tiers = [{ min: 0, max: 1000, ratio: 1 }, { min: 1000, max: 2000, ratio: 0.5 }, { min: 2000, max: Infinity, ratio: 0 }];
  assert.equal(adjustedValue(1500, tiers), 1250);
  assert.equal(adjustedValue(2500, tiers), 1500);
});

test('the official Crypto Loans MYRO example produces USD 225,000 adjusted value', () => {
  const tiers = [
    { min: 0, max: 100000, ratio: 1 }, { min: 100000, max: 200000, ratio: 0.75 },
    { min: 200000, max: 300000, ratio: 0.5 }, { min: 300000, max: Infinity, ratio: 0 }
  ];
  assert.equal(adjustedValue(6000000 * 0.06, tiers), 225000);
});

test('XAUT public USD tiers affect the value curve and root solver at their boundary', () => {
  const tiers = [
    { min: 0, max: 200000, ratio: 0.9 }, { min: 200000, max: 750000, ratio: 0.85 },
    { min: 750000, max: 1500000, ratio: 0.8 }, { min: 1500000, max: 2250000, ratio: 0.7 },
    { min: 2250000, max: 3000000, ratio: 0.6 }, { min: 3000000, max: 4500000, ratio: 0.5 },
    { min: 4500000, max: 6000000, ratio: 0.3 }, { min: 6000000, max: 7500000, ratio: 0.1 },
    { min: 7500000, max: 99999999999, ratio: 0 }
  ];
  assert.equal(adjustedValue(200000, tiers), 180000);
  assert.equal(adjustedValue(300000, tiers), 265000);
  const portfolio = anchoredPortfolio('XAUT', 100, 1000, 50, tiers);
  const result = solvePriceThreshold(portfolio, 'XAUT', 95, 'down', { XAUT: 1000 });
  assert.equal(result.status, 'ok');
  assert.ok(Math.abs(result.nearest - 1000 * 50 / 95) < 1e-7);
});

test('the solver reports a residual check for every accepted root', () => {
  const portfolio = anchoredPortfolio('BTC', 1, 100000, 50);
  const result = solvePriceThreshold(portfolio, 'BTC', 95, 'down', { BTC: 100000 });
  assert.equal(result.status, 'ok');
  assert.equal(result.residuals.length, result.roots.length);
  assert.ok(result.residuals.every((item) => item.validResidual && Math.abs(item.residual) <= item.tolerance));
});

test('an LTV threshold at the current market point reports already reached', () => {
  const portfolio = anchoredPortfolio('BTC', 1, 100000, 95);
  assert.equal(solvePriceThreshold(portfolio, 'BTC', 95, 'down', { BTC: 100000 }).status, 'already-reached');
});

test('the confirmed USD debt stays fixed when collateral prices change', () => {
  const portfolio = { collateral: [collateral('BTC', 1, 100000)], debtValue: 50000 };
  const shocked = computePortfolio(portfolio, { BTC: 110000 });
  assert.equal(shocked.debtValue, 50000);
  assert.equal(shocked.collateralGross, 110000);
  assert.ok(Math.abs(shocked.ltv - 50000 / 110000 * 100) < 1e-12);
});

test('finite published tier bounds are not extrapolated', () => {
  const portfolio = { collateral: [collateral('XAUT', 1, 100, [{ min: 0, max: 100, ratio: 1 }])], debtValue: 90 };
  assert.equal(solvePriceThreshold(portfolio, 'XAUT', 95, 'up', { XAUT: 100 }).status, 'tier-range');
  assert.throws(() => adjustedValue(101, [{ min: 0, max: 100, ratio: 1 }]), (error) => error.code === 'tier-range');
});

test('zero debt is explicit and blank USD debt remains missing', () => {
  assert.equal(computePortfolio({ collateral: [collateral('BTC', 1, 100)], debtValue: 0 }).ltv, 0);
  assert.throws(() => computePortfolio({ collateral: [collateral('BTC', 1, 100)], debtValue: '' }), (error) => error.code === 'missing-debt');
  assert.throws(() => computePortfolio({ collateral: [collateral('BTC', 1, 100)], debtValue: -1 }), (error) => error.code === 'invalid-debt');
});

test('positive debt with zero adjusted collateral is critical, not a finite LTV', () => {
  const result = computePortfolio({ collateral: [collateral('BTC', 0, 100)], debtValue: 1 });
  assert.equal(result.ltv, Infinity);
});

test('missing coefficients and invalid tiers are rejected instead of assuming 100 percent', () => {
  assert.throws(() => computePortfolio({ collateral: [{ coin: 'BTC', quantity: 1, price: 100 }], debtValue: 10 }), (error) => error.code === 'missing-tiers');
  assert.throws(() => validateTiers([{ min: 0, max: 100, ratio: 1 }, { min: 99, max: Infinity, ratio: 1 }]), (error) => error.code === 'invalid-tiers');
  assert.throws(() => validateTiers([{ min: 0, max: Infinity, ratio: 1.1 }]), (error) => error.code === 'invalid-tiers');
});

test('solver distinguishes missing information and assets with no finite collateral price', () => {
  const missing = { collateral: [collateral('BTC', 1, 100000)], debtValue: '' };
  assert.equal(solvePriceThreshold(missing, 'BTC', 95, 'down', { BTC: 100000 }).status, 'insufficient-data');
  const noExposure = { collateral: [collateral('ETH', 1, 2000)], debtValue: 1000 };
  assert.equal(solvePriceThreshold(noExposure, 'BTC', 95, 'down', { BTC: 100000, ETH: 2000 }).status, 'no-finite-price');
});

test('solver reports when lowering one collateral asset all the way to zero cannot reach the threshold', () => {
  const portfolio = {
    collateral: [collateral('BTC', 1, 1000, [{ min: 0, max: Infinity, ratio: 0 }]), collateral('ETH', 1, 1000)],
    debtValue: 500
  };
  const result = solvePriceThreshold(portfolio, 'BTC', 95, 'down', { BTC: 1000, ETH: 1000 });
  assert.equal(result.status, 'threshold-not-reached-at-zero');
  assert.equal(result.atZero.ltv, 50);
});

test('a stablecoin collateral depeg changes its USD value and portfolio LTV', () => {
  const portfolio = { collateral: [collateral('USDC', 1000, 0.9)], debtValue: 450 };
  const result = computePortfolio(portfolio, { USDC: 0.9 });
  assert.equal(result.collateralGross, 900);
  assert.equal(result.ltv, 50);
  const depegged = computePortfolio(portfolio, { USDC: 0.8 });
  assert.equal(depegged.collateralGross, 800);
  assert.equal(depegged.ltv, 56.25);
});

test('joint proportional solver matches the three control drops at 70 percent LTV', () => {
  const portfolio = { collateral: [collateral('BTC', 1, 100000)], debtValue: 70000 };
  const expected = [[85, 17.647058823529413], [93, 24.731182795698928], [95, 26.315789473684212]];
  for (const [target, drop] of expected) {
    const solved = solveJointDropThreshold(portfolio, target, { BTC: 100000 });
    assert.equal(solved.status, 'ok');
    assert.ok(Math.abs(solved.drop - drop) < 1e-10);
    assert.ok(solved.validResidual);
  }
});

test('joint solver handles five assets, unequal shares, and validates all threshold substitutions', () => {
  const assets = [
    collateral('BTC', 0.5, 100000, [{ min: 0, max: Infinity, ratio: 0.95 }]),
    collateral('ETH', 10, 3000, [{ min: 0, max: Infinity, ratio: 0.9 }]),
    collateral('SOL', 100, 150, [{ min: 0, max: Infinity, ratio: 0.85 }]),
    collateral('XRP', 5000, 2, [{ min: 0, max: Infinity, ratio: 0.8 }]),
    collateral('XAUT', 2, 3500, [{ min: 0, max: Infinity, ratio: 0.75 }])
  ];
  const prices = Object.fromEntries(assets.map((row) => [row.coin, row.price]));
  const starting = computePortfolio({ collateral: assets, debtValue: 100000 }, prices);
  const portfolio = { collateral: assets, debtValue: starting.collateralAdjusted * 0.7 };
  const atStart = computePortfolio(portfolio, prices);
  assert.ok(Math.abs(atStart.ltv - 70) < 1e-12);
  for (const target of [85, 93, 95]) {
    const solved = solveJointDropThreshold(portfolio, target, prices);
    assert.equal(solved.status, 'ok');
    const shockedPrices = Object.fromEntries(Object.entries(prices).map(([coin, price]) => [coin, price * solved.k]));
    const atRoot = computePortfolio(portfolio, shockedPrices);
    assert.ok(Math.abs(atRoot.ltv - target) < 1e-8, `${target} threshold substitution`);
    assert.ok(Math.abs(solved.residual) <= solved.tolerance);
  }
});

test('market value, adjusted value, and portfolio shares use one current USD price per asset', () => {
  const portfolio = { collateral: [
    collateral('BTC', 0.5, 100, [{ min: 0, max: Infinity, ratio: 0.9 }]),
    collateral('ETH', 2, 25, [{ min: 0, max: Infinity, ratio: 0.8 }])
  ], debtValue: 45 };
  const result = computePortfolio(portfolio, { BTC: 100, ETH: 25 });
  assert.equal(result.collateralGross, 100);
  assert.equal(result.collateralAdjusted, 85);
  assert.deepEqual(result.collateralRows.map((row) => row.share), [50, 50]);
  assert.deepEqual(result.collateralRows.map((row) => row.gross), [50, 50]);
});

test('joint solver uses USD prices for a depegged stablecoin and tier transitions', () => {
  const tiers = [{ min: 0, max: 500, ratio: 1 }, { min: 500, max: 1500, ratio: 0.8 }, { min: 1500, max: 5000, ratio: 0.5 }, { min: 5000, max: Infinity, ratio: 0.1 }];
  const portfolio = { collateral: [collateral('BTC', 1, 4000, tiers), collateral('USDC', 1000, 0.9, [{ min: 0, max: Infinity, ratio: 0.98 }])], debtValue: 1600 };
  const prices = { BTC: 4000, USDC: 0.9 };
  const solved = solveJointDropThreshold(portfolio, 85, prices);
  assert.equal(solved.status, 'ok');
  assert.ok(solved.breakpoints.length > 2);
  assert.ok(solved.k < 1 && solved.k > 0);
  const atRoot = computePortfolio(portfolio, { BTC: prices.BTC * solved.k, USDC: prices.USDC * solved.k });
  assert.ok(Math.abs(atRoot.ltv - 85) < 1e-8);
});

test('joint solver returns the largest k at the first plateau contact', () => {
  const tiers = [
    { min: 0, max: 100, ratio: 1 }, { min: 100, max: 200, ratio: 0 },
    { min: 200, max: 300, ratio: 1 }, { min: 300, max: 400, ratio: 0 },
    { min: 400, max: Infinity, ratio: 1 }
  ];
  const portfolio = { collateral: [collateral('BTC', 1, 500, tiers)], debtValue: 160 };
  const solved = solveJointDropThreshold(portfolio, 80, { BTC: 500 });
  assert.equal(solved.status, 'ok');
  assert.ok(Math.abs(solved.k - 0.8) < 1e-12);
  assert.ok(solved.validResidual);
});

test('joint solver distinguishes zero debt, reached thresholds, zero adjusted value, and missing data', () => {
  const row = collateral('BTC', 1, 100, flat);
  assert.equal(solveJointDropThreshold({ collateral: [row], debtValue: 0 }, 95, { BTC: 100 }).status, 'no-risk');
  assert.equal(solveJointDropThreshold({ collateral: [row], debtValue: 95 }, 95, { BTC: 100 }).status, 'already-reached');
  assert.equal(solveJointDropThreshold({ collateral: [collateral('BTC', 1, 100, [{ min: 0, max: Infinity, ratio: 0 }])], debtValue: 1 }, 95, { BTC: 100 }).status, 'zero-collateral');
  assert.equal(solveJointDropThreshold({ collateral: [{ ...row, price: undefined }], debtValue: 50 }, 95, {}).status, 'insufficient-data');
  assert.equal(solveJointDropThreshold({ collateral: [row], debtValue: 50 }, 0, { BTC: 100 }).status, 'invalid');
});

test('joint solver preserves positive debt and collateral below the legacy absolute epsilon', () => {
  const tiny = collateral('BTC', 1e-12, 1e-12, [{ min: 0, max: Infinity, ratio: 0.95 }]);
  const adjusted = tiny.quantity * tiny.price * 0.95;
  const portfolio = { collateral: [tiny], debtValue: adjusted * 0.5 };
  const current = computePortfolio(portfolio, { BTC: tiny.price });
  assert.ok(current.debtValue > 0);
  assert.ok(current.collateralAdjusted > 0);
  assert.equal(current.ltv, 50);
  const solved = solveJointDropThreshold(portfolio, 95, { BTC: tiny.price });
  assert.equal(solved.status, 'ok');
  assert.ok(solved.k > 0 && solved.k < 1);
  assert.ok(solved.validResidual);
  assert.equal(solveJointDropThreshold({ collateral: [tiny], debtValue: 0 }, 95, { BTC: tiny.price }).status, 'no-risk');
  const empty = collateral('BTC', 0, tiny.price, tiny.tiers);
  assert.equal(computePortfolio({ collateral: [empty], debtValue: 1e-20 }).ltv, Infinity);
  assert.equal(solveJointDropThreshold({ collateral: [empty], debtValue: 1e-20 }, 95, { BTC: tiny.price }).status, 'zero-collateral');
});

test('joint solver rejects tier ranges and verifies numerical residuals before returning a root', () => {
  const finiteTiers = [{ min: 0, max: 100, ratio: 1 }];
  const portfolio = { collateral: [collateral('XAUT', 1, 100, finiteTiers)], debtValue: 50 };
  const solved = solveJointDropThreshold(portfolio, 95, { XAUT: 100 });
  assert.equal(solved.status, 'ok');
  assert.equal(solved.validResidual, true);
  assert.ok(Math.abs(solved.residual) <= solved.tolerance);
  const outside = solveJointDropThreshold({ collateral: [collateral('XAUT', 1, 101, finiteTiers)], debtValue: 50 }, 95, { XAUT: 101 });
  assert.equal(outside.status, 'tier-range');
});
