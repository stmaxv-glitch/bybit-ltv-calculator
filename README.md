# Bybit Flexible Loan Risk Calculator

[Open the published calculator](https://stmaxv-glitch.github.io/bybit-ltv-calculator/)

This independent browser tool estimates portfolio LTV and conditional risk threshold prices for Bybit Crypto Loans Flexible Rate Loan. The responsive interface supports English, Russian, Ukrainian, and Polish, with light and dark themes.

## How to use

1. Enter the current LTV shown in the Bybit app.
2. Select each collateral asset from Bybit's current approved list and enter its quantity.
3. Wait for fresh prices and collateral ratios, then confirm the LTV and prices to set the reference point.
4. Review the calculated LTV and the margin-call, delayed-liquidation, and liquidation prices shown for each asset.

Prices refresh automatically every 15 seconds. Each asset's threshold price assumes the prices of all other collateral assets remain unchanged. Results are withheld when required market data or collateral ratios are missing or stale.

## LTV thresholds

| Flexible Rate Loan threshold | LTV |
| --- | ---: |
| Initial | 80% |
| Margin call | 85% |
| Delayed liquidation | 93% |
| Liquidation | 95% |

The delayed-liquidation threshold has a 24-hour grace period under Bybit's Crypto Loans rules. These thresholds are fixed in the calculator and cannot be changed in the interface.

## Assumptions and limitations

- The calculator infers one USD debt amount from the entered LTV and the adjusted collateral value when you confirm the reference point. It keeps that USD debt fixed as market prices and collateral ratios change.
- Collateral is valued using Crypto Loans tiered collateral ratios applied to portions of USD market value. UTA and derivatives risk rules are not used.
- Threshold prices are conditional estimates: the selected asset's price changes while the other collateral prices stay fixed. Bybit's actual valuation and liquidation actions can differ.
- Bybit's displayed account LTV can include Fixed Rate debt. The calculator cannot separate that debt; the inferred amount represents the account LTV you entered. It does not model changing loan-asset prices, interest accrual, liquidation ordering, or fees.
- A confirmed reference must be refreshed after changing the LTV, collateral quantities, or selected assets. Missing or invalid inputs, unavailable API data, and stale prices or ratios do not produce current results.

## Privacy

The calculator has no backend, account login, API keys, analytics, ads, or trackers. Your portfolio inputs and display preferences are saved in local browser storage. The app makes public, read-only Bybit requests for market prices and collateral data; it does not send your portfolio to a server or perform financial operations.

## Official Bybit sources

- [Introduction to Crypto Loans](https://www.bybit.com/en/help-center/article/Introduction-to-Crypto-Loans)
- [Loan-to-Value Ratio and Liquidation (Crypto Loans)](https://www.bybit.com/en/help-center/article/Loan-to-Value-Ratio-and-Liquidation-Crypto-Loans)
- [Get Collateral Coins API](https://bybit-exchange.github.io/docs/v5/new-crypto-loan/collateral-coin)
- [Get Tickers API](https://bybit-exchange.github.io/docs/v5/market/tickers)
- [XAUT Crypto Loan collateral-ratio update](https://announcements.bybit-global.com/en/article/xaut--blt78575565aa95be85/)

See [SOURCES.md](SOURCES.md) for API details and notes on the collateral-tier units.
