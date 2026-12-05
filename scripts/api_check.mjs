import { fetchMarketData } from '../src/market.js';
import { validateTiers } from '../src/math.js';

const data = await fetchMarketData();
const failures = [];
if (!data.feeds.collateral.ok) failures.push('Bybit Crypto Loans collateral API request failed.');
if (!data.feeds.prices.ok) failures.push('Bybit linear/Spot ticker requests returned no usable prices.');
if (!data.collateralCoins.length) failures.push('The current collateral allowlist was empty.');
if (!data.collateralCoins.includes('XAUT')) failures.push('XAUT was not present in the current collateral allowlist.');
if (!data.collateral.XAUT?.length) failures.push('XAUT Crypto Loans collateral tiers were missing.');
for (const coin of ['BTC', 'ETH', 'XAUT', 'USDT', 'USDC']) {
  if (!data.prices[coin]?.price || !Number.isFinite(data.prices[coin].price)) failures.push(`${coin} had no usable observed USD price.`);
}
const eligibleWithoutTiers = data.collateralCoins.filter((coin) => !data.collateral[coin]?.length);
if (eligibleWithoutTiers.length) failures.push(`${eligibleWithoutTiers.length} allowlisted collateral assets had no tier configuration.`);
for (const [coin, tiers] of Object.entries(data.collateral)) {
  try { validateTiers(tiers); }
  catch (error) { failures.push(`${coin} tier table: ${error.message}`); }
}
console.log(JSON.stringify({
  requestedAt: new Date(data.startedAt).toISOString(), completedAt: new Date(data.fetchedAt).toISOString(),
  approvedCollateralCount: data.collateralCoins.length,
  missingTierCount: eligibleWithoutTiers.length,
  xautApproved: data.collateralCoins.includes('XAUT'),
  xautTiers: data.collateral.XAUT,
  requiredPrices: Object.fromEntries(['BTC', 'ETH', 'XAUT', 'USDT', 'USDC'].map((coin) => [coin, data.prices[coin] || null])),
  feeds: data.feeds, problems: data.problems, failures
}, null, 2));
if (failures.length) process.exitCode = 1;
