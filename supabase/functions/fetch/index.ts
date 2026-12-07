import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

type Pair = {
  code: string;
  weight?: number;
};

type Rates = Record<string, number>;

type AssetPrice = {
  asset: "USDT" | "XAU" | "XAUT";
  name: string;
  idrRate: number;
  idrPerTroyOunce?: number;
  idrPerGram?: number;
  apiDate: string;
  provider: string;
};

type CoinbaseExchangeRatesResponse = {
  data?: {
    currency?: unknown;
    rates?: Record<string, unknown>;
  };
};

type FawazCurrencyResponse = {
  date?: unknown;
  [currency: string]: unknown;
};

type YieldMap = Record<string, number>;

type BondYieldRow = {
  country_code: "US" | "ID";
  country_name: string;
  observation_date: string;
  source: string;
  yields: YieldMap;
  raw: unknown;
};

const PAIRS: Pair[] = [
  { code: "USD", weight: 0.25 },
  { code: "SGD", weight: 0.18 },
  { code: "EUR", weight: 0.15 },
  { code: "JPY", weight: 0.12 },
  { code: "GBP", weight: 0.08 },
  { code: "AUD", weight: 0.07 },
  { code: "CNY", weight: 0.08 },
  { code: "KRW", weight: 0.04 },
  { code: "MYR", weight: 0.03 },
];

const ADDITIONAL_PAIRS: Pair[] = [
  { code: "THB" },
  { code: "PHP" },
  { code: "VND" },
  { code: "INR" },
  { code: "HKD" },
  { code: "TWD" },
  { code: "NZD" },
  { code: "CAD" },
  { code: "CHF" },
  { code: "SAR" },
  { code: "AED" },
  { code: "TRY" },
];

const ALL_PAIRS = [...PAIRS, ...ADDITIONAL_PAIRS];

// IDR per 1 foreign-currency unit, effective 03-01-2000 to 09-01-2000.
// Note: JPY source is per 100 JPY, so it is divided by 100 here.
const BASELINE_RATES_2000: Rates = {
  AUD: 4484.14,
  CNY: 839.3923,
  EUR: 6979.89,
  GBP: 11219.39,
  JPY: 67.8247,
  KRW: 6.1613,
  MYR: 1828.95,
  SGD: 4165.92,
  USD: 6950.00,
};

const TROY_OUNCE_GRAMS = 31.1034768;
const FX_TIMEOUT_MS = 10_000;
const FX_MAX_RETRIES = 5;
const FX_RETRY_DELAY_MS = 500;
const BOND_REFRESH_MINUTES = 4;
const BOND_REALTIME_TIMEOUT_MS = 8_000;
const BOND_REALTIME_MAX_RETRIES = 2;

const COINBASE_IDR_EXCHANGE_RATES_API =
  "https://api.coinbase.com/v2/exchange-rates?currency=IDR";

const FAWAZ_PRIMARY_CDN =
  "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies";

const FAWAZ_FALLBACK_CDN =
  "https://latest.currency-api.pages.dev/v1/currencies";

const RESPONSE_HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: RESPONSE_HEADERS,
  });
}

function floorToFiveMinuteBucket(date = new Date()) {
  const bucketMs = 5 * 60 * 1000;
  return new Date(Math.floor(date.getTime() / bucketMs) * bucketMs).toISOString();
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function readRequestBody(req: Request) {
  try {
    if (req.method === "GET") return {};
    return await req.json();
  } catch {
    return {};
  }
}

async function fetchTextWithTimeout(url: string, timeoutMs = FX_TIMEOUT_MS): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });

    const text = await res.text();
    if (res.status !== 200 || /awsWafCookieDomainList|gokuProps|captcha|verify you are human/i.test(text)) {
      throw new Error(`Bond source rejected: HTTP ${res.status}; data page unavailable or bot challenge`);
    }
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJsonWithTimeout<T = unknown>(
  url: string,
  timeoutMs = FX_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "idrxy-supabase-cron/1.0",
      },
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}${text ? `: ${text}` : ""}`);
    }

    return await res.json() as T;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJsonWithRetry<T = unknown>(
  url: string,
  options: {
    maxAttempts?: number;
    delayMs?: number;
    validate?: (data: T) => void;
  } = {},
): Promise<T> {
  const {
    maxAttempts = FX_MAX_RETRIES,
    delayMs = FX_RETRY_DELAY_MS,
    validate,
  } = options;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const data = await fetchJsonWithTimeout<T>(url);
      validate?.(data);
      return data;
    } catch (error) {
      lastError = error;

      if (attempt === maxAttempts) break;

      await sleep(delayMs);
    }
  }

  throw new Error(`${getErrorMessage(lastError)} after ${maxAttempts} attempt(s)`);
}

async function fetchTextWithRetry(url: string) {
  let lastError: unknown;

  for (let attempt = 1; attempt <= FX_MAX_RETRIES; attempt += 1) {
    try {
      return await fetchTextWithTimeout(url);
    } catch (error) {
      lastError = error;

      if (attempt === FX_MAX_RETRIES) break;

      await sleep(FX_RETRY_DELAY_MS);
    }
  }

  throw new Error(`${getErrorMessage(lastError)} after ${FX_MAX_RETRIES} attempt(s)`);
}

function htmlToSearchableText(html: string) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function readCoinbaseRate(rates: Record<string, unknown>, code: string) {
  const normalizedCode = code.toUpperCase();
  const rawValue = rates[normalizedCode];
  const value = typeof rawValue === "string" ? Number(rawValue) : rawValue;

  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Coinbase response missing "${normalizedCode}" rate`);
  }

  return value;
}

function validateCoinbaseIdrRatesResponse(body: CoinbaseExchangeRatesResponse) {
  if (
    !body.data ||
    body.data.currency !== "IDR" ||
    !body.data.rates ||
    typeof body.data.rates !== "object"
  ) {
    throw new Error("Invalid Coinbase IDR exchange-rates response");
  }

  for (const pair of ALL_PAIRS) {
    readCoinbaseRate(body.data.rates, pair.code);
  }

  readCoinbaseRate(body.data.rates, "USDT");
}

async function fetchCoinbaseIdrRates() {
  return await fetchJsonWithRetry<CoinbaseExchangeRatesResponse>(
    COINBASE_IDR_EXCHANGE_RATES_API,
    {
      maxAttempts: FX_MAX_RETRIES,
      delayMs: FX_RETRY_DELAY_MS,
      validate: validateCoinbaseIdrRatesResponse,
    },
  );
}

function computeIdrRatesFromCoinbase(coinbaseRates: Record<string, unknown>) {
  const rates: Rates = {};

  for (const pair of ALL_PAIRS) {
    const foreignPerIdr = readCoinbaseRate(coinbaseRates, pair.code);
    rates[pair.code] = 1 / foreignPerIdr;
  }

  return rates;
}

function computeIDX(rates: Rates, baseline: Rates) {
  let logSum = 0;
  let weightSum = 0;

  for (const pair of PAIRS) {
    if (rates[pair.code] && baseline[pair.code]) {
      const strength = baseline[pair.code] / rates[pair.code];
      const weight = pair.weight ?? 0;

      logSum += weight * Math.log(strength);
      weightSum += weight;
    }
  }

  return weightSum ? 100 * Math.exp(logSum / weightSum) : 100;
}

function fetchUsdtFromCoinbase(coinbaseRates: Record<string, unknown>): AssetPrice {
  const usdtPerIdr = readCoinbaseRate(coinbaseRates, "USDT");

  return {
    asset: "USDT",
    name: "Tether USD",
    idrRate: 1 / usdtPerIdr,
    apiDate: "",
    provider: "COINBASE",
  };
}

async function fetchFawazCurrencyFile(code: string, minified = true) {
  const normalizedCode = code.toLowerCase();
  const path = `${normalizedCode}${minified ? ".min" : ""}.json`;

  const primaryUrl = `${FAWAZ_PRIMARY_CDN}/${path}`;
  const fallbackUrl = `${FAWAZ_FALLBACK_CDN}/${path}`;

  try {
    return {
      data: await fetchJsonWithTimeout<FawazCurrencyResponse>(primaryUrl),
      provider: "FAWAZ CDN · JSDELIVR",
    };
  } catch (primaryError) {
    try {
      return {
        data: await fetchJsonWithTimeout<FawazCurrencyResponse>(fallbackUrl),
        provider: "FAWAZ CDN · PAGES.DEV",
      };
    } catch (fallbackError) {
      throw new Error(
        `Fawaz failed for ${normalizedCode}: primary ${getErrorMessage(primaryError)}; fallback ${getErrorMessage(fallbackError)}`,
      );
    }
  }
}

function readFawazIdrRate(data: FawazCurrencyResponse, code: string) {
  const normalizedCode = code.toLowerCase();
  const currencyMap = data[normalizedCode];

  if (!currencyMap || typeof currencyMap !== "object" || Array.isArray(currencyMap)) {
    throw new Error(`Fawaz response missing "${normalizedCode}" map`);
  }

  const idrRate = (currencyMap as Record<string, unknown>).idr;

  if (typeof idrRate !== "number" || !Number.isFinite(idrRate) || idrRate <= 0) {
    throw new Error(`Fawaz response missing "${normalizedCode}.idr" rate`);
  }

  return idrRate;
}

function readFawazApiDate(data: FawazCurrencyResponse) {
  return typeof data.date === "string" ? data.date : "";
}

async function fetchFawazAssetToIdr(asset: "XAU" | "XAUT"): Promise<AssetPrice> {
  const code = asset.toLowerCase();
  const { data, provider } = await fetchFawazCurrencyFile(code, code !== "xau");

  const idrRate = readFawazIdrRate(data, code);
  const apiDate = readFawazApiDate(data);

  return {
    asset,
    name: asset === "XAU" ? "Gold Spot" : "Tether Gold",
    idrPerTroyOunce: idrRate,
    idrPerGram: idrRate / TROY_OUNCE_GRAMS,
    idrRate,
    apiDate,
    provider,
  };
}

async function fetchAssets(coinbaseRates: Record<string, unknown>) {
  const assetResults = await Promise.allSettled([
    Promise.resolve(fetchUsdtFromCoinbase(coinbaseRates)),
    fetchFawazAssetToIdr("XAU"),
    fetchFawazAssetToIdr("XAUT"),
  ]);

  const assets = assetResults
    .filter((result): result is PromiseFulfilledResult<AssetPrice> => {
      return result.status === "fulfilled";
    })
    .map((result) => result.value);

  const assetErrors = assetResults
    .filter((result): result is PromiseRejectedResult => {
      return result.status === "rejected";
    })
    .map((result) => getErrorMessage(result.reason));

  return {
    assets,
    assetErrors,
  };
}

const CNBC_BOND_QUOTE_URL =
  "https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol";
const TRADINGVIEW_SCAN_URL =
  "https://scanner.tradingview.com/global/scan";
const PHEI_CURVE_URL = "https://www.phei.co.id/en-us/Data/Fair-Prices-and-Yield";
const TREASURY_CURVE_URL = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml";
const REQUIRED_MATURITIES = ["1Y", "3Y", "5Y", "10Y"] as const;

type BondCountryCode = "US" | "ID";
type RequiredMaturity = (typeof REQUIRED_MATURITIES)[number];

const CNBC_SYMBOLS: Record<BondCountryCode, Record<RequiredMaturity, string>> = {
  US: { "1Y": "US1Y", "3Y": "US3Y", "5Y": "US5Y", "10Y": "US10Y" },
  ID: { "1Y": "ID1YT=RR", "3Y": "ID3YT=RR", "5Y": "ID5YT=RR", "10Y": "ID10YT=RR" },
};

const TRADINGVIEW_SYMBOLS: Record<BondCountryCode, Record<RequiredMaturity, string>> = {
  US: { "1Y": "TVC:US01Y", "3Y": "TVC:US03Y", "5Y": "TVC:US05Y", "10Y": "TVC:US10Y" },
  ID: { "1Y": "TVC:ID01Y", "3Y": "TVC:ID03Y", "5Y": "TVC:ID05Y", "10Y": "TVC:ID10Y" },
};

type CnbcQuote = {
  symbol?: unknown;
  code?: unknown;
  last?: unknown;
  previous_day_closing?: unknown;
  last_time?: unknown;
  exchange?: unknown;
  realTime?: unknown;
  curmktstatus?: unknown;
  feedSymbol?: unknown;
};

type CnbcQuoteResponse = {
  FormattedQuoteResult?: {
    FormattedQuote?: CnbcQuote | CnbcQuote[];
  };
};

type TradingViewScanRow = {
  s?: unknown;
  d?: unknown[];
};

type TradingViewScanResponse = {
  data?: TradingViewScanRow[];
};

function parseBondPercent(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/%$/, "").trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatUtcDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function formatDateInTimeZone(date: Date, timeZone: string) {
  return date.toLocaleDateString("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function validateBondDate(date: string, now = new Date()) {
  const parsed = new Date(`${date}T00:00:00Z`);
  const today = new Date(now.toISOString().slice(0, 10) + "T00:00:00Z");
  const age = today.getTime() - parsed.getTime();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(age) ||
      parsed.toISOString().slice(0, 10) !== date || age < 0 || age > 7 * 86400000) {
    throw new Error(`Invalid or stale bond observation date: ${date}`);
  }
}

function validateYieldMap(yields: YieldMap) {
  for (const maturity of REQUIRED_MATURITIES) {
    const value = yields[maturity];
    if (!Number.isFinite(value) || value < -5 || value > 100) {
      throw new Error(`Missing or invalid ${maturity} bond yield`);
    }
  }
}

function parseCnbcCountryQuotes(
  payload: CnbcQuoteResponse,
  countryCode: BondCountryCode,
  now = new Date(),
): BondYieldRow {
  const rawQuotes = payload?.FormattedQuoteResult?.FormattedQuote;
  const quotes = Array.isArray(rawQuotes) ? rawQuotes : rawQuotes ? [rawQuotes] : [];
  const bySymbol = new Map<string, CnbcQuote>();
  for (const quote of quotes) {
    if (typeof quote?.symbol === "string") {
      bySymbol.set(quote.symbol.toUpperCase(), quote);
    }
  }

  const symbolMap = CNBC_SYMBOLS[countryCode];
  const yields: YieldMap = {};
  const previousYields: YieldMap = {};
  const quoteTimestamps: Record<string, string> = {};
  let latestObservedMs = -Infinity;
  let exchange = "";

  for (const maturity of REQUIRED_MATURITIES) {
    const symbol = symbolMap[maturity];
    const quote = bySymbol.get(symbol.toUpperCase());
    if (!quote || (quote.code !== 0 && quote.code !== "0")) {
      throw new Error(`CNBC quote unavailable for ${symbol} (${maturity})`);
    }
    const yieldValue = parseBondPercent(quote.last);
    if (yieldValue === null) {
      throw new Error(`CNBC missing valid last yield for ${symbol} (${maturity})`);
    }
    yields[maturity] = yieldValue;

    const prevValue = parseBondPercent(quote.previous_day_closing);
    if (prevValue !== null && prevValue >= -5 && prevValue <= 100) {
      previousYields[maturity] = prevValue;
    }

    if (typeof quote.last_time !== "string" || !quote.last_time.trim()) {
      throw new Error(`CNBC missing quote timestamp for ${symbol} (${maturity})`);
    }
    const parsedTime = new Date(quote.last_time);
    const tsMs = parsedTime.getTime();
    if (!Number.isFinite(tsMs) || tsMs > now.getTime() + 15 * 60 * 1000) {
      throw new Error(`CNBC invalid quote timestamp for ${symbol}: ${quote.last_time}`);
    }
    quoteTimestamps[maturity] = parsedTime.toISOString();
    if (tsMs > latestObservedMs) latestObservedMs = tsMs;
    if (!exchange && typeof quote.exchange === "string" && quote.exchange.trim()) {
      exchange = quote.exchange.trim();
    }
  }

  validateYieldMap(yields);
  if (!Number.isFinite(latestObservedMs)) {
    throw new Error(`CNBC missing observation timestamps for ${countryCode}`);
  }

  const observedAt = new Date(latestObservedMs);
  const observationDate = formatUtcDate(observedAt);
  validateBondDate(observationDate, now);

  const hasCompletePrevious = REQUIRED_MATURITIES.every((m) => Number.isFinite(previousYields[m]));
  const providerDetail = countryCode === "US"
    ? (exchange ? `CNBC · ${exchange}` : "CNBC · Tradeweb")
    : "CNBC · Refinitiv";

  return {
    country_code: countryCode,
    country_name: countryCode === "US" ? "United States" : "Indonesia",
    observation_date: observationDate,
    source: "CNBC_REALTIME",
    yields,
    raw: {
      url: CNBC_BOND_QUOTE_URL,
      feed_tier: "realtime",
      provider_detail: providerDetail,
      methodology: `${providerDetail}; live market quote`,
      observation_date: observationDate,
      observed_at: observedAt.toISOString(),
      quote_timestamps: quoteTimestamps,
      previous_yields: hasCompletePrevious ? previousYields : null,
    },
  };
}

function parseTradingViewCountryQuotes(
  payload: TradingViewScanResponse,
  countryCode: BondCountryCode,
  now = new Date(),
): BondYieldRow {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const byTicker = new Map<string, unknown[]>();
  for (const row of rows) {
    if (typeof row?.s === "string" && Array.isArray(row?.d)) {
      byTicker.set(row.s.toUpperCase(), row.d);
    }
  }

  const symbolMap = TRADINGVIEW_SYMBOLS[countryCode];
  const yields: YieldMap = {};
  const previousYields: YieldMap = {};
  let latestBarMs = -Infinity;

  for (const maturity of REQUIRED_MATURITIES) {
    const ticker = symbolMap[maturity];
    const values = byTicker.get(ticker.toUpperCase());
    if (!values || values.length < 5) {
      throw new Error(`TradingView quote unavailable for ${ticker} (${maturity})`);
    }
    const [, closeRaw, changeAbsRaw, , timeRaw] = values;
    const close = typeof closeRaw === "number" && Number.isFinite(closeRaw) ? closeRaw : null;
    if (close === null) {
      throw new Error(`TradingView invalid close yield for ${ticker} (${maturity})`);
    }
    yields[maturity] = Number(close.toFixed(4));

    if (typeof changeAbsRaw === "number" && Number.isFinite(changeAbsRaw)) {
      const prev = Number((close - changeAbsRaw).toFixed(4));
      if (prev >= -5 && prev <= 100) {
        previousYields[maturity] = prev;
      }
    }

    if (typeof timeRaw === "number" && Number.isFinite(timeRaw) && timeRaw > 0) {
      const barMs = timeRaw * 1000;
      if (barMs > latestBarMs) latestBarMs = barMs;
    }
  }

  validateYieldMap(yields);
  if (!Number.isFinite(latestBarMs)) {
    throw new Error(`TradingView missing bar timestamp for ${countryCode}`);
  }
  if (latestBarMs > now.getTime() + 6 * 60 * 60 * 1000) {
    throw new Error(`TradingView future bar timestamp for ${countryCode}`);
  }

  const barDate = new Date(latestBarMs);
  const utcToday = formatUtcDate(now);
  let observationDate = countryCode === "ID"
    ? formatDateInTimeZone(barDate, "Asia/Jakarta")
    : formatUtcDate(barDate);
  if (observationDate > utcToday && latestBarMs <= now.getTime()) {
    observationDate = utcToday;
  }
  validateBondDate(observationDate, now);

  const hasCompletePrevious = REQUIRED_MATURITIES.every((m) => Number.isFinite(previousYields[m]));

  return {
    country_code: countryCode,
    country_name: countryCode === "US" ? "United States" : "Indonesia",
    observation_date: observationDate,
    source: "TRADINGVIEW_REALTIME",
    yields,
    raw: {
      url: TRADINGVIEW_SCAN_URL,
      feed_tier: "realtime",
      provider_detail: "TradingView · TVC",
      methodology: "TradingView sovereign bond yield stream; live market quote",
      observation_date: observationDate,
      observed_at: now.toISOString(),
      bar_time: barDate.toISOString(),
      previous_yields: hasCompletePrevious ? previousYields : null,
    },
  };
}

async function fetchCnbcBatch(countries: readonly BondCountryCode[]): Promise<CnbcQuoteResponse> {
  const symbols = countries.flatMap((country) =>
    REQUIRED_MATURITIES.map((maturity) => CNBC_SYMBOLS[country][maturity]),
  );
  const url = `${CNBC_BOND_QUOTE_URL}?symbols=${encodeURIComponent(symbols.join("|"))}&requestMethod=itv&noform=1&exthrs=1&output=json`;
  let lastError: unknown;
  for (let attempt = 1; attempt <= BOND_REALTIME_MAX_RETRIES; attempt += 1) {
    try {
      return await fetchJsonWithTimeout<CnbcQuoteResponse>(url, BOND_REALTIME_TIMEOUT_MS);
    } catch (error) {
      lastError = error;
      if (attempt < BOND_REALTIME_MAX_RETRIES) await sleep(FX_RETRY_DELAY_MS);
    }
  }
  throw new Error(`CNBC batch failed: ${getErrorMessage(lastError)}`);
}

async function fetchTradingViewBatch(
  countries: readonly BondCountryCode[],
): Promise<TradingViewScanResponse> {
  const tickers = countries.flatMap((country) =>
    REQUIRED_MATURITIES.map((maturity) => TRADINGVIEW_SYMBOLS[country][maturity]),
  );
  let lastError: unknown;
  for (let attempt = 1; attempt <= BOND_REALTIME_MAX_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), BOND_REALTIME_TIMEOUT_MS);
    try {
      const res = await fetch(TRADINGVIEW_SCAN_URL, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
        },
        body: JSON.stringify({
          symbols: { tickers },
          columns: ["name", "close", "change_abs", "update_mode", "time"],
        }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
      }
      return await res.json() as TradingViewScanResponse;
    } catch (error) {
      lastError = error;
      if (attempt < BOND_REALTIME_MAX_RETRIES) await sleep(FX_RETRY_DELAY_MS);
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error(`TradingView batch failed: ${getErrorMessage(lastError)}`);
}

function parsePheiCurve(html: string, now = new Date()): BondYieldRow {
  const dateText = html.match(/<[^>]+id=["'][^"']*IGSYC_tdTgl["'][^>]*>([\s\S]*?)<\//i)?.[1];
  const match = dateText && htmlToSearchableText(dateText).match(/per\s+(\d{1,2})-([a-z]+)-(\d{4})/i);
  if (!match) throw new Error("PHEI curve observation date not found");
  const month = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"].indexOf(match[2].toLowerCase()) + 1;
  const date = `${match[3]}-${String(month).padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  validateBondDate(date, now);
  const table = html.match(/<table\b[^>]*id=["'][^"']*_gvTenor1["'][^>]*>([\s\S]*?)<\/table>/i)?.[1];
  if (!table) throw new Error("PHEI government yield curve table not found");
  const yields: YieldMap = {};
  for (const row of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => htmlToSearchableText(cell[1]));
    if (cells.length < 3) continue;
    const tenor = Number(cells[0]);
    if ([1, 3, 5, 10].includes(tenor) && /^-?\d+(?:\.\d+)?$/.test(cells[1])) {
      yields[`${tenor}Y`] = Number(cells[1]);
    }
  }
  validateYieldMap(yields);
  return {
    country_code: "ID", country_name: "Indonesia", observation_date: date,
    source: "PHEI_IGSYC", yields,
    raw: {
      url: PHEI_CURVE_URL,
      feed_tier: "official_fallback",
      methodology: "Indonesia Government Securities Yield Curve; daily close",
      observation_date: date,
    },
  };
}

function parseTreasuryCurves(xml: string): BondYieldRow[] {
  const rows: BondYieldRow[] = [];
  for (const entry of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const read = (tag: string) => entry[1].match(new RegExp(`<d:${tag}\\b[^>]*>([^<]+)</d:${tag}>`, "i"))?.[1]?.trim();
    const date = read("NEW_DATE")?.slice(0, 10);
    if (!date) throw new Error("Treasury entry has no observation date");
    const yields: YieldMap = {};
    for (const tenor of [1, 3, 5, 10]) {
      const value = read(`BC_${tenor}YEAR`);
      if (value && /^-?\d+(?:\.\d+)?$/.test(value)) yields[`${tenor}Y`] = Number(value);
    }
    validateYieldMap(yields);
    rows.push({
      country_code: "US", country_name: "United States", observation_date: date,
      source: "US_TREASURY_PAR_YIELD", yields,
      raw: {
        url: TREASURY_CURVE_URL,
        feed_tier: "official_fallback",
        methodology: "Daily Treasury Par Yield Curve Rates; daily close",
        observation_date: date,
      },
    });
  }
  if (!rows.length) throw new Error("Treasury XML contains no yield curve entries");
  return rows.sort((a, b) => b.observation_date.localeCompare(a.observation_date));
}

async function fetchOfficialBondYields(countryCode: BondCountryCode): Promise<BondYieldRow> {
  if (countryCode === "ID") return parsePheiCurve(await fetchTextWithRetry(PHEI_CURVE_URL));
  const now = new Date();
  // A full year includes the previous business day at month boundaries.
  let url = `${TREASURY_CURVE_URL}?data=daily_treasury_yield_curve&field_tdr_date_value=${now.getUTCFullYear()}`;
  let xml = await fetchTextWithRetry(url);
  if (!/<entry\b/i.test(xml) && now.getUTCMonth() === 0) {
    url = `${TREASURY_CURVE_URL}?data=daily_treasury_yield_curve&field_tdr_date_value=${now.getUTCFullYear() - 1}`;
    xml = await fetchTextWithRetry(url);
  }
  const row = parseTreasuryCurves(xml)[0];
  validateBondDate(row.observation_date, now);
  row.raw = { ...(row.raw as Record<string, unknown>), url };
  return row;
}

async function fetchBondCurvesWithFallback(
  countries: readonly BondCountryCode[] = ["US", "ID"],
  now = new Date(),
) {
  const resolved = new Map<BondCountryCode, BondYieldRow>();
  const fallbackNotes: Record<string, string[]> = { US: [], ID: [] };
  const fatalErrors: string[] = [];

  // Tier 1: CNBC live market quotes (Tradeweb for US, Refinitiv for ID)
  try {
    const cnbcPayload = await fetchCnbcBatch(countries);
    for (const country of countries) {
      try {
        resolved.set(country, parseCnbcCountryQuotes(cnbcPayload, country, now));
      } catch (error) {
        fallbackNotes[country].push(`CNBC: ${getErrorMessage(error)}`);
      }
    }
  } catch (error) {
    for (const country of countries) {
      fallbackNotes[country].push(getErrorMessage(error));
    }
  }

  // Tier 2: TradingView global scanner (secondary realtime fallback)
  const missingAfterCnbc = countries.filter((country) => !resolved.has(country));
  if (missingAfterCnbc.length) {
    try {
      const tvPayload = await fetchTradingViewBatch(missingAfterCnbc);
      for (const country of missingAfterCnbc) {
        try {
          const row = parseTradingViewCountryQuotes(tvPayload, country, now);
          row.raw = {
            ...(row.raw as Record<string, unknown>),
            fallback_from: fallbackNotes[country],
          };
          resolved.set(country, row);
        } catch (error) {
          fallbackNotes[country].push(`TradingView: ${getErrorMessage(error)}`);
        }
      }
    } catch (error) {
      for (const country of missingAfterCnbc) {
        fallbackNotes[country].push(getErrorMessage(error));
      }
    }
  }

  // Tier 3: Official daily yield curves (US Treasury XML / PHEI IGSYC fallback)
  const missingAfterRealtime = countries.filter((country) => !resolved.has(country));
  if (missingAfterRealtime.length) {
    const officialResults = await Promise.allSettled(
      missingAfterRealtime.map((country) => fetchOfficialBondYields(country)),
    );
    for (let index = 0; index < officialResults.length; index += 1) {
      const country = missingAfterRealtime[index];
      const result = officialResults[index];
      if (result.status === "fulfilled") {
        const row = result.value;
        row.raw = {
          ...(row.raw as Record<string, unknown>),
          fallback_from: fallbackNotes[country],
        };
        resolved.set(country, row);
      } else {
        const prior = fallbackNotes[country].join("; ");
        fatalErrors.push(
          `${country} bond fetch failed (official fallback: ${getErrorMessage(result.reason)}${prior ? `; realtime: ${prior}` : ""})`,
        );
      }
    }
  }

  return { resolved, fallbackNotes, fatalErrors };
}

async function alreadyFetchedBondsRecently(supabase: ReturnType<typeof createClient>) {
  const cutoff = new Date(Date.now() - BOND_REFRESH_MINUTES * 60 * 1000).toISOString();
  const { data, error } = await supabase.from("bond_yield_snapshots")
    .select("country_code, fetched_at").in("country_code", ["US", "ID"]).gte("fetched_at", cutoff);
  if (error) throw new Error(`Bond freshness query failed: ${error.message}`);
  const countries = new Set((data ?? []).map((row) => row.country_code));
  return countries.has("US") && countries.has("ID");
}

async function saveBondYieldsIfNeeded(supabase: ReturnType<typeof createClient>, options: { force?: boolean }) {
  if (!options.force && await alreadyFetchedBondsRecently(supabase)) {
    return {
      status: "skipped",
      reason: `Both bond curves were checked within the last ${BOND_REFRESH_MINUTES} minutes`,
      rows_saved: [] as string[],
      sources: {} as Record<string, string>,
      fallback_notes: {} as Record<string, string[]>,
      errors: [] as string[],
    };
  }
  const countries: readonly BondCountryCode[] = ["US", "ID"];
  const { resolved, fallbackNotes, fatalErrors } = await fetchBondCurvesWithFallback(countries);
  const errors: string[] = [...fatalErrors];
  const rowsSaved: string[] = [];
  const sources: Record<string, string> = {};
  const now = new Date().toISOString();

  for (const country of countries) {
    const row = resolved.get(country);
    if (!row) continue;
    const { error } = await supabase.from("bond_yield_snapshots")
      .upsert({ ...row, fetched_at: now }, { onConflict: "country_code,observation_date" });
    if (error) errors.push(`${row.country_code} upsert failed: ${error.message}`);
    else {
      rowsSaved.push(row.country_code);
      sources[row.country_code] = row.source;
    }
  }

  const activeFallbacks = Object.fromEntries(
    Object.entries(fallbackNotes).filter(([, notes]) => notes.length > 0),
  );

  return {
    status: rowsSaved.length === 2 && !errors.length ? "success" : rowsSaved.length ? "partial_success" : "failed",
    rows_saved: rowsSaved,
    sources,
    fallback_notes: activeFallbacks,
    errors,
  };
}

function getServiceRoleKey() {
  const explicitServiceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (explicitServiceRole) return explicitServiceRole;

  const secretKey = Deno.env.get("SUPABASE_SECRET_KEY");
  if (secretKey) return secretKey;

  const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (!secretKeysRaw) return null;

  try {
    const parsed = JSON.parse(secretKeysRaw);
    return parsed.default ?? parsed.service_role ?? null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: RESPONSE_HEADERS,
    });
  }

  const startedAt = new Date().toISOString();
  const requestBody = await readRequestBody(req) as Record<string, unknown>;

  const forceBonds =
    requestBody.force_bonds === true ||
    new URL(req.url).searchParams.get("force_bonds") === "true";

  const cronSecret = Deno.env.get("CRON_SECRET");
  const authHeader = req.headers.get("Authorization");

  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return json(
      {
        status: "unauthorized",
        message: "Invalid or missing CRON_SECRET bearer token",
      },
      401,
    );
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = getServiceRoleKey();

  if (!supabaseUrl || !serviceRoleKey) {
    return json(
      {
        status: "failed",
        message: "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY",
      },
      500,
    );
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const bucketTs = floorToFiveMinuteBucket();

  let runId: number | null = null;
  let runInsertError: string | null = null;

  const { data: run, error: runError } = await supabase
    .from("fetch_runs")
    .insert({
      status: "running",
      message: "Started combined IDRXY + bond market fetch",
      metadata: {
        bucket_ts: bucketTs,
        source: "supabase_edge_function_fetch",
        force_bonds: forceBonds,
        started_at: startedAt,
      },
    })
    .select("id")
    .single();

  if (runError) {
    runInsertError = runError.message;
  } else if (run) {
    runId = run.id;
  }

  const errors: string[] = [];

  let idrxySummary: unknown = null;
  let bondSummary: unknown = null;

  try {
    const coinbase = await fetchCoinbaseIdrRates();
    const coinbaseRates = coinbase.data!.rates!;

    const rates = computeIdrRatesFromCoinbase(coinbaseRates);
    const idx = computeIDX(rates, BASELINE_RATES_2000);

    const { assets, assetErrors } = await fetchAssets(coinbaseRates);

    const selectedCodes = [...new Set([
      ...ALL_PAIRS.map((pair) => pair.code),
      "USDT",
    ])];

    const selectedCoinbaseRates = Object.fromEntries(
      selectedCodes.map((code) => [code, coinbaseRates[code]]),
    );

    const provider = assetErrors.length > 0 ? "COINBASE + FAWAZ_PARTIAL" : "COINBASE + FAWAZ";

    const { error: upsertError } = await supabase
      .from("idrxy_snapshots")
      .upsert(
        {
          bucket_ts: bucketTs,
          idx,
          rates,
          assets,
          provider,
          raw: {
            coinbase_currency: coinbase.data!.currency,
            selected_coinbase_rates: selectedCoinbaseRates,
            asset_errors: assetErrors,
          },
        },
        {
          onConflict: "bucket_ts",
        },
      );

    if (upsertError) {
      throw upsertError;
    }

    idrxySummary = {
      status: assetErrors.length > 0 ? "partial_success" : "success",
      bucket_ts: bucketTs,
      idx,
      pairs_saved: Object.keys(rates).length,
      assets_saved: assets.map((asset) => asset.asset),
      asset_errors: assetErrors,
    };
  } catch (error) {
    errors.push(`IDRXY failed: ${getErrorMessage(error)}`);
  }

  try {
    const bonds = await saveBondYieldsIfNeeded(supabase, { force: forceBonds });
    bondSummary = bonds;
    errors.push(...bonds.errors);
  } catch (error) {
    errors.push(`Bond market failed: ${getErrorMessage(error)}`);
  }

  const idrxyOk =
    typeof idrxySummary === "object" &&
    idrxySummary !== null &&
    "status" in idrxySummary;

  const status =
    errors.length === 0 && (idrxySummary as { status?: string } | null)?.status === "success"
      ? "success"
      : idrxyOk
        ? "partial_success"
        : "failed";

  const message =
    status === "success"
      ? "Saved combined IDRXY + bond market data"
      : status === "partial_success"
        ? "Saved partial combined data"
        : "Combined fetch failed";

  if (runId) {
    await supabase
      .from("fetch_runs")
      .update({
        status,
        finished_at: new Date().toISOString(),
        message,
        metadata: {
          bucket_ts: bucketTs,
          idrxy: idrxySummary,
          bond_market: bondSummary,
          errors,
          run_insert_error: runInsertError,
        },
      })
      .eq("id", runId);
  }

  return json(
    {
      status,
      message,
      bucket_ts: bucketTs,
      idrxy: idrxySummary,
      bond_market: bondSummary,
      errors,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
    },
    status === "success" ? 200 : 502,
  );
});