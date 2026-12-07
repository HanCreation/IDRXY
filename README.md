# IDRXY

Next.js app for an Indonesian Rupiah strength index.

## Vercel

Deploy this repository with these settings:

- Framework Preset: `Next.js`
- Root Directory: repository root
- Install Command: `npm install`
- Build Command: `npm run build`
- Output Directory: `.next`
- Optional Environment Variable: `NEXT_PUBLIC_SITE_URL=https://your-domain.example`

The homepage route is `app/page.tsx`, so `/` should resolve after a successful Next build.

## Bond collection

`supabase/functions/fetch/index.ts` is the source for the existing Supabase `fetch` Edge Function, invoked by the database's five-minute cron. Vercel reads the saved snapshots; it does not collect the bond curves. Deploy the function separately from the Next.js site, preserving its existing CRON_SECRET bearer authentication and project secrets.

The targeted migration in `supabase/migrations/20261106000000_bond_fetch_timeout.sql` raises the cron HTTP timeout from its 5-second default to 150 seconds, allowing bounded feed retries to finish without changing the schedule or authentication.

Bond curves are refreshed on every 5-minute cron tick (deduped within 4 minutes unless `force_bonds: true` is passed) using a per-country 3-tier waterfall for 1Y/3Y/5Y/10Y:

1. **Primary realtime:** CNBC live market quotes (`CNBC_REALTIME`) — Tradeweb for US (`US1Y/US3Y/US5Y/US10Y`) and Refinitiv for Indonesia (`ID1YT=RR/ID3YT=RR/ID5YT=RR/ID10YT=RR`), capturing exact quote timestamps (`raw.observed_at`) and previous-day closes (`raw.previous_yields`).
2. **Secondary realtime fallback:** TradingView global scanner (`TRADINGVIEW_REALTIME`) — `TVC:US01Y/03Y/05Y/10Y` and `TVC:ID01Y/03Y/05Y/10Y`.
3. **Official daily close fallback:** US Daily Treasury Par Yield Curve XML (`US_TREASURY_PAR_YIELD`) and PHEI Indonesia Government Securities Yield Curve (`PHEI_IGSYC`).

Each provider's observation date and quote timestamp are stored separately from `fetched_at`. The function rejects incomplete curves, bot-check pages, future observations, and observations older than seven calendar days. Failed bond writes are excluded from `rows_saved`, and any required feed failure produces a non-success HTTP response and a partial/failed `fetch_runs` record.

The site labels each provider, flags delayed collection (20 minutes for live feeds, 2.5 hours for daily fallback), compares realtime yields against each provider's previous close (and daily fallback rows only against earlier same-provider observations), and computes the ID-US spread when observation dates match or both live quotes are within 24 hours of each other. Existing snapshots remain historical records.

Validate with `node --test tests/bond-fetch.test.cjs`, `npx tsc --noEmit`, and `npm run build`.
