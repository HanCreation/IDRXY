import { unstable_cache } from 'next/cache';
import { getSupabaseClient } from './lib/supabase';

export type BondYields = Record<string, number>;

type BondRawMetadata = {
  observed_at?: unknown;
  previous_yields?: unknown;
  feed_tier?: unknown;
  provider_detail?: unknown;
};

type BondSnapshotRow = {
  country_code: string;
  country_name: string;
  observation_date: string;
  source: string;
  yields: BondYields | null;
  fetched_at: string;
  raw?: BondRawMetadata | null;
};

export type BondMarketRow = {
  countryCode: 'US' | 'ID' | string;
  countryName: string;
  observationDate: string;
  observedAt?: string | null;
  fetchedAt: string;
  source: string;
  isRealtime: boolean;
  yields: BondYields;
  previousYields?: BondYields | null;
  previousObservationDate?: string | null;
  comparisonBasis?: 'previous_close' | 'previous_observation' | null;
};

const REALTIME_BOND_SOURCES = new Set(['CNBC_REALTIME', 'TRADINGVIEW_REALTIME']);

function isRealtimeBondSource(source: string) {
  return REALTIME_BOND_SOURCES.has(source);
}

function readObservedAt(raw?: BondRawMetadata | null): string | null {
  if (typeof raw?.observed_at !== 'string') return null;
  const parsed = new Date(raw.observed_at);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function readPreviousYieldsFromRaw(raw?: BondRawMetadata | null): BondYields | null {
  const candidate = raw?.previous_yields;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const normalized: BondYields = {};
  for (const [maturity, value] of Object.entries(candidate as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      normalized[maturity] = value;
    }
  }
  return Object.keys(normalized).length ? normalized : null;
}

function normalizeRow(row: BondSnapshotRow, previous?: BondSnapshotRow | null): BondMarketRow {
  const isRealtime = isRealtimeBondSource(row.source);
  const comparableDb = previous?.source === row.source && previous.observation_date < row.observation_date
    ? previous : null;
  const providerPreviousYields = isRealtime ? readPreviousYieldsFromRaw(row.raw) : null;

  const previousYields = providerPreviousYields ?? comparableDb?.yields ?? null;
  const comparisonBasis = providerPreviousYields
    ? 'previous_close'
    : comparableDb?.yields
      ? 'previous_observation'
      : null;

  return {
    countryCode: row.country_code,
    countryName: row.country_name,
    observationDate: row.observation_date,
    observedAt: readObservedAt(row.raw),
    fetchedAt: row.fetched_at,
    source: row.source,
    isRealtime,
    yields: row.yields ?? {},
    previousYields,
    previousObservationDate: comparableDb?.observation_date ?? null,
    comparisonBasis,
  };
}

async function readLatestCountryBond(supabase: ReturnType<typeof getSupabaseClient>, countryCode: 'US' | 'ID') {
  if (!supabase) return null;

  const { data, error } = await supabase
    .from('bond_yield_snapshots')
    .select('country_code, country_name, observation_date, source, yields, fetched_at, raw')
    .eq('country_code', countryCode)
    .order('observation_date', { ascending: false })
    .order('fetched_at', { ascending: false })
    .limit(2);

  if (error) {
    console.error(`Failed to read ${countryCode} bond yield snapshots:`, error.message);
    return null;
  }

  const rows = (data ?? []) as BondSnapshotRow[];
  if (!rows.length) return null;

  let previous: BondSnapshotRow | null = rows[1] ?? null;
  if (previous && previous.source !== rows[0].source) {
    const { data: comparableRows, error: previousError } = await supabase
      .from('bond_yield_snapshots')
      .select('country_code, country_name, observation_date, source, yields, fetched_at, raw')
      .eq('country_code', countryCode)
      .eq('source', rows[0].source)
      .lt('observation_date', rows[0].observation_date)
      .order('observation_date', { ascending: false })
      .limit(1);
    if (previousError) console.error(`Failed to read ${countryCode} bond comparison:`, previousError.message);
    previous = (comparableRows?.[0] as BondSnapshotRow | undefined) ?? null;
  }
  return normalizeRow(rows[0], previous);
}

async function readBondMarketData(): Promise<BondMarketRow[]> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    console.warn('Supabase env vars are missing; bond market data unavailable.');
    return [];
  }

  const rows = await Promise.all([
    readLatestCountryBond(supabase, 'US'),
    readLatestCountryBond(supabase, 'ID'),
  ]);

  return rows.filter((row): row is BondMarketRow => Boolean(row));
}

export const getBondMarketData = unstable_cache(
  readBondMarketData,
  ['idrxy-bond-market'],
  { revalidate: 60 },
);
