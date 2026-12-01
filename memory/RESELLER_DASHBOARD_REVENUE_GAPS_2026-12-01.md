# Reseller (white-label) Sales dashboard — revenue gaps audit 2026-12-01 (REPORT ONLY, nothing changed)
Dashboard API = WL-only `js/routes/sales.js` (same file on smadav/voodoo/proshop, md5 e5dde897; kept by sync as a BRAND file).
Revenue = `transactions` rows whose type is in SALE_TYPES + walletLedger debits in CALL/SMS/MARKETPLACE lists (+ hostingTransactions and CloudPhone `payments` merges). Payout = revenue × SALES_FLAT_MARGIN_PCT (30%). Refunds are shown but never subtracted.

## Missing today (live data, all-time)
| Brand | Not counted | Amount |
|---|---|---|
| Voodoo | `bulksms-payment` (type not in SALE_TYPES) | $947.27 paid, $310.85 refunded (`bulksms-refund` IS shown under refunds) |
| Voodoo | Phone Leads (only a `payments` row, no transaction) | $72.50 (3) |
| Voodoo | Plan subscription "Daily" (payments only) | $47.50 |
| Voodoo | Validate Leads (payments only) | $0.15 |
| Smadav | `bulksms-payment` | $121.00 |
| Smadav | `esim-purchase` (list has 'esim', bot writes 'esim-purchase') | $50.00 |
| Smadav | Digital product IONOS SMTP (payments only) | $150.00 |
| Smadav | Bit.ly short links (payments only) | $29.00 (3) |
| Smadav | Phone Leads (payments only) | $23.75 |
| ProShop | Validate Leads | $0.33 |
Dashboard now: Voodoo revenue $739.88 / profit $221.96; Smadav $3,748.55 / $1,071.37; ProShop $30 / $9.
Missing profit at 30%: Voodoo ≈ +$227 (bulk SMS net of refunds), Smadav ≈ +$112, ProShop ≈ +$0.10.

## Would be missed when used (shared bot code writes these, dashboard ignores them)
transactions: esim-renewal, esim-sms, esim-number-replace, mobile-number-purchase, number-replace, hosted-sms-setup / -renewal / -text / -inbound, fax-number, fax-number-renewal, lead-check, bulksms-*.
walletLedger debits: ai_agent_call (AI agent calls), text_relay_call (relay calls), twilio_per_minute_overage.
VPS auto-renewals (vps-expiry-scheduler) charge the wallet but write NO transaction → never counted (also true on main).
Bot purchases that only write `payments` (no transaction): Phone Leads, Validate Leads, DigitalProduct, Bit.ly Link, some Plan buys.
Refund types for the above (bulksms-refund, esim-refund, hosted-sms-refund, mobile-number-refund, esim-number-refund, lead-check-refund…) must be netted against those sales once counted.

## FIXED + LIVE 2026-12-01 ~15:41-15:55Z (on top of CI deploy main 29fb3a4 / WL f2ec721)
- js/routes/sales.js (now in main workspace too; sync_whitelabel.py no longer treats it or frontend/src/pages/SalesDashboard.js as brand files → Save to GitHub carries them to WhiteLabel):
  new sale types (bulk SMS, eSIM*, texting numbers, fax, lead-check, short-link, email-blast, bundle, vps-renewal/upgrade), AI/relay/overage call usage,
  NETTED_REFUNDS (bulksms/esim/esim-number/mobile-number/travel-esim/hosted-sms/lead-check refunds = negative sales), legacy `payments`-only purchases merged with dedupe.
  Live result: Smadav $3,748.55→$4,122.30 (eligible $425.07→$537.19); Voodoo $739.88→$1,496.45 (eligible $26.14→$253.12); ProShop $30→$30.33.
- SalesDashboard.js colours for new categories; 3 WL frontends rebuilt (build.prev-sales kept).
- VPS: vps-expiry-scheduler logs `vps-renewal` txn on auto-renew; _index.js logs vps-renewal / vps-upgrade after manual renew/upgrade. Live on all 4.
- Tests: vps autorenew/manual suites pass; sales discount/loyalty suites pass; test_purchase_txn_records 37/39 (same 2 failures with the old sales.js).
- ⚠️ INCIDENT: my `pm2 reload app-main-b` at 15:41:34Z killed a live Cloud Phone purchase (chat 1303863581 @onelifeblood, $120 debited 15:41:32, number +18254358741 never ordered, no transaction). LESSON: before any reload, check for in-flight purchases (recent "Achat/Buying" / state actions), not only active calls.
