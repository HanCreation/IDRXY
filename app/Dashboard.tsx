'use client';

import { useEffect, useMemo, useState } from 'react';
import { ADDITIONAL_PAIRS, ALL_PAIRS, BASELINE_RATES_2000, BASELINE_SOURCE_DATE, computeIDX, fmt, fmtIDR, PAIRS } from './fx';
import type { AssetPrice, DashboardData, IdxChartPoint, Pair } from './fx';
import type { BondMarketRow } from './bonds';

function formatChartTime(timestamp: string) {
  const date = new Date(timestamp);
  const day = date.toLocaleDateString('en-US', {
    month: 'short',
    day: '2-digit',
    timeZone: 'UTC',
  });
  const time = date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  });

  return `${day} ${time} UTC`;
}

function formatDate(value?: string | null) {
  if (!value) return '—';

  return new Date(value).toLocaleDateString('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function formatDateTime(value?: string | null) {
  if (!value) return '—';

  const date = new Date(value);
  const utcDay = date.toLocaleDateString('en-CA', {
    timeZone: 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const utcTime = date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  });
  const wibDay = date.toLocaleDateString('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const wibTime = date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Jakarta',
  });

  return `${utcDay} ${utcTime} UTC / ${wibDay} ${wibTime} WIB`;
}

function formatPercent(value?: number | null) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';

  return `${value.toFixed(2)}%`;
}

function formatSpread(value?: number | null) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';

  return `${value.toFixed(2)} pp`;
}

function formatComparisonDateTime(timestamp: string) {
  return formatDateTime(timestamp);
}

function formatUtcTime(timestamp: string) {
  const date = new Date(timestamp);

  return `${date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  })} UTC / ${date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Jakarta',
  })} WIB`;
}

function chartDisplayIdx(idx: number) {
  return Number(idx.toFixed(2));
}

function isRoundedZero(value: number, decimals: number) {
  return Math.abs(value) < 0.5 * 10 ** -decimals;
}

function readYield(row: BondMarketRow | undefined, maturity: string) {
  const value = row?.yields[maturity];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readPreviousYield(row: BondMarketRow | undefined, maturity: string) {
  const value = row?.previousYields?.[maturity];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatBondSource(source: string) {
  if (source === 'CNBC_REALTIME') return 'CNBC · live market yield';
  if (source === 'TRADINGVIEW_REALTIME') return 'TradingView · live market yield';
  if (source === 'PHEI_IGSYC') return 'PHEI · daily government yield curve (fallback)';
  if (source === 'US_TREASURY_PAR_YIELD') return 'US Treasury · daily par yield curve (fallback)';
  return source.replace(/^TRADING_ECONOMICS_SCRAPE.*/i, 'Trading Economics');
}

function formatBondSourceMark(source: string) {
  if (source === 'CNBC_REALTIME') return 'LIVE · CNBC';
  if (source === 'TRADINGVIEW_REALTIME') return 'LIVE · TV';
  if (source === 'PHEI_IGSYC') return 'PHEI';
  if (source === 'US_TREASURY_PAR_YIELD') return 'UST';
  return 'TE';
}

const CNBC_SOURCE_SYMBOLS: Record<'US' | 'ID', Record<string, string>> = {
  US: { '1Y': 'US1Y', '3Y': 'US3Y', '5Y': 'US5Y', '10Y': 'US10Y' },
  ID: { '1Y': 'ID1YT=RR', '3Y': 'ID3YT=RR', '5Y': 'ID5YT=RR', '10Y': 'ID10YT=RR' },
};

const TRADINGVIEW_SOURCE_SYMBOLS: Record<'US' | 'ID', Record<string, string>> = {
  US: { '1Y': 'TVC-US01Y', '3Y': 'TVC-US03Y', '5Y': 'TVC-US05Y', '10Y': 'TVC-US10Y' },
  ID: { '1Y': 'TVC-ID01Y', '3Y': 'TVC-ID03Y', '5Y': 'TVC-ID05Y', '10Y': 'TVC-ID10Y' },
};

function hasPerTenorSourceLinks(source: string) {
  return source === 'CNBC_REALTIME' || source === 'TRADINGVIEW_REALTIME';
}

function bondSourceUrl(row: BondMarketRow, maturity = '10Y') {
  const country = row.countryCode === 'US' ? 'US' : 'ID';
  if (row.source === 'CNBC_REALTIME') {
    const symbol = CNBC_SOURCE_SYMBOLS[country][maturity] ?? CNBC_SOURCE_SYMBOLS[country]['10Y'];
    return `https://www.cnbc.com/quotes/${symbol}`;
  }
  if (row.source === 'TRADINGVIEW_REALTIME') {
    const symbol = TRADINGVIEW_SOURCE_SYMBOLS[country][maturity] ?? TRADINGVIEW_SOURCE_SYMBOLS[country]['10Y'];
    return `https://www.tradingview.com/symbols/${symbol}/`;
  }
  if (row.source === 'PHEI_IGSYC') return 'https://www.phei.co.id/en-us/Data/Fair-Prices-and-Yield';
  if (row.source === 'US_TREASURY_PAR_YIELD') return 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve';
  const countryCode = row.countryCode;
  if (countryCode === 'US') return 'https://tradingeconomics.com/united-states/government-bond-yield';
  if (countryCode === 'ID') return 'https://tradingeconomics.com/indonesia/government-bond-yield';

  return 'https://tradingeconomics.com/bonds';
}

const BOND_MATURITIES = ['1Y', '3Y', '5Y', '10Y'];

const BOND_CURVE_TENORS = [
  { maturity: '1Y', years: 1 },
  { maturity: '3Y', years: 3 },
  { maturity: '5Y', years: 5 },
  { maturity: '10Y', years: 10 },
] as const;

type YieldCurveRegime = 'normal' | 'flat' | 'inverted';

type YieldCurvePoint = {
  maturity: string;
  years: number;
  value: number;
  previous: number | null;
};

type YieldCurveAnalysis = {
  points: YieldCurvePoint[];
  slope10_1: number | null;
  slope10_3: number | null;
  regime: YieldCurveRegime;
  regimeLabel: string;
  regimeDetail: string;
  hasShortEndDip: boolean;
};

function analyzeYieldCurve(row: BondMarketRow): YieldCurveAnalysis {
  const points: YieldCurvePoint[] = [];
  for (const tenor of BOND_CURVE_TENORS) {
    const value = readYield(row, tenor.maturity);
    if (value !== null) {
      points.push({
        maturity: tenor.maturity,
        years: tenor.years,
        value,
        previous: readPreviousYield(row, tenor.maturity),
      });
    }
  }

  const y1 = readYield(row, '1Y');
  const y3 = readYield(row, '3Y');
  const y10 = readYield(row, '10Y');
  const slope10_1 = y10 !== null && y1 !== null ? y10 - y1 : null;
  const slope10_3 = y10 !== null && y3 !== null ? y10 - y3 : null;
  const hasShortEndDip = points.some((point, index) => index > 0 && point.value < points[index - 1].value - 0.005);

  let regime: YieldCurveRegime = 'normal';
  let regimeLabel = 'NORMAL';
  let regimeDetail = 'Normal (upward)';

  if (slope10_1 !== null) {
    if (slope10_1 < -0.05) {
      regime = 'inverted';
      regimeLabel = 'INVERTED';
      regimeDetail = 'Inverted (10Y < 1Y)';
    } else if (Math.abs(slope10_1) <= 0.05) {
      regime = 'flat';
      regimeLabel = 'FLAT';
      regimeDetail = 'Flat curve';
    } else if (hasShortEndDip) {
      regime = 'normal';
      regimeLabel = 'NORMAL';
      regimeDetail = 'Normal · short-end dip';
    }
  }

  return {
    points,
    slope10_1,
    slope10_3,
    regime,
    regimeLabel,
    regimeDetail,
    hasShortEndDip,
  };
}

function buildSmoothCurvePath(coords: Array<{ x: number; y: number }>) {
  return coords.reduce((path, point, index) => {
    if (index === 0) return `M${point.x.toFixed(2)},${point.y.toFixed(2)}`;
    const previous = coords[index - 1];
    const midX = (previous.x + point.x) / 2;
    return `${path} C${midX.toFixed(2)},${previous.y.toFixed(2)} ${midX.toFixed(2)},${point.y.toFixed(2)} ${point.x.toFixed(2)},${point.y.toFixed(2)}`;
  }, '');
}

function BondYieldCurveChart({
  row,
  compact = false,
}: {
  row: BondMarketRow;
  compact?: boolean;
}) {
  const analysis = analyzeYieldCurve(row);
  if (analysis.points.length < 2) return null;

  const width = compact ? 210 : 660;
  const height = compact ? 64 : 236;
  const padLeft = compact ? 14 : 52;
  const padRight = compact ? 14 : 28;
  const padTop = compact ? 10 : 28;
  const padBottom = compact ? 18 : 34;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;

  const currentValues = analysis.points.map((point) => point.value);
  const previousPoints = analysis.points.filter((point) => point.previous !== null);
  const allValues = [
    ...currentValues,
    ...(previousPoints.length >= 2 ? previousPoints.map((point) => point.previous as number) : []),
  ];
  const rawMin = Math.min(...allValues);
  const rawMax = Math.max(...allValues);
  const minSpan = compact ? 0.25 : 0.3;
  const actualSpan = rawMax - rawMin;
  const mid = (rawMin + rawMax) / 2;
  const span = Math.max(actualSpan, minSpan);
  const padding = span * 0.16;
  const min = mid - span / 2 - padding;
  const max = mid + span / 2 + padding;
  const range = max - min || 1;

  const minYears = analysis.points[0].years;
  const maxYears = analysis.points[analysis.points.length - 1].years;
  const yearSpan = maxYears - minYears || 1;

  const toX = (years: number) => padLeft + ((years - minYears) / yearSpan) * plotWidth;
  const toY = (value: number) => height - padBottom - ((value - min) / range) * plotHeight;

  const coords = analysis.points.map((point) => ({
    ...point,
    x: toX(point.years),
    y: toY(point.value),
  }));
  const prevCoords = previousPoints.length >= 2
    ? previousPoints.map((point) => ({
      ...point,
      x: toX(point.years),
      y: toY(point.previous as number),
    }))
    : [];

  const linePath = buildSmoothCurvePath(coords);
  const baselineY = height - padBottom;
  const fillPath = `${linePath} L${coords[coords.length - 1].x.toFixed(2)},${baselineY.toFixed(2)} L${coords[0].x.toFixed(2)},${baselineY.toFixed(2)} Z`;
  const prevLinePath = prevCoords.length >= 2 ? buildSmoothCurvePath(prevCoords) : '';
  const gradientId = `bond-curve-fill-${row.countryCode}-${compact ? 'mini' : 'full'}-${analysis.regime}`;
  const isInverted = analysis.regime === 'inverted';

  const gridTicks = compact
    ? []
    : Array.from({ length: 4 }, (_, index) => {
      const ratio = index / 3;
      const value = max - ratio * (max - min);
      const y = padTop + ratio * plotHeight;
      return { value, y };
    });

  return (
    <svg
      className={`bond-curve-svg bond-curve-${analysis.regime}${compact ? ' bond-curve-svg-compact' : ' bond-curve-svg-full'}`}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`${row.countryName} yield curve (${analysis.regimeDetail})`}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={isInverted ? '#ef4444' : '#d2a550'} stopOpacity={compact ? '0.26' : '0.22'} />
          <stop offset="100%" stopColor={isInverted ? '#ef4444' : '#d2a550'} stopOpacity="0" />
        </linearGradient>
      </defs>

      {gridTicks.map((tick, index) => (
        <g key={`grid-${index}`}>
          <line
            className="bond-curve-gridline"
            x1={padLeft}
            x2={width - padRight}
            y1={tick.y}
            y2={tick.y}
          />
          <text className="bond-curve-y-label" x={padLeft - 8} y={tick.y + 3.5} textAnchor="end">
            {tick.value.toFixed(2)}%
          </text>
        </g>
      ))}

      {!compact && coords.map((point) => (
        <line
          key={`guide-${point.maturity}`}
          className="bond-curve-guide"
          x1={point.x}
          x2={point.x}
          y1={padTop}
          y2={baselineY}
        />
      ))}

      <line
        className="bond-curve-axis"
        x1={padLeft}
        x2={width - padRight}
        y1={baselineY}
        y2={baselineY}
      />

      <path d={fillPath} fill={`url(#${gradientId})`} />

      {prevLinePath && (
        <path className="bond-curve-prev-line" d={prevLinePath} />
      )}

      <path className="bond-curve-line" d={linePath} />

      {coords.map((point) => {
        const delta = point.previous !== null ? point.value - point.previous : null;
        return (
          <g className="bond-curve-node" key={point.maturity}>
            <title>
              {`${row.countryCode} ${point.maturity}: ${point.value.toFixed(2)}%${delta !== null ? ` (${delta >= 0 ? '+' : ''}${delta.toFixed(2)} pp)` : ''}`}
            </title>
            {!compact && (
              <text
                className="bond-curve-value-label"
                x={point.x}
                y={Math.max(point.y - 11, 14)}
                textAnchor="middle"
              >
                {point.value.toFixed(2)}%
              </text>
            )}
            <circle className="bond-curve-dot" cx={point.x} cy={point.y} r={compact ? 2.6 : 4.2} />
            <text
              className="bond-curve-x-label"
              x={point.x}
              y={height - (compact ? 3 : 10)}
              textAnchor="middle"
            >
              {point.maturity}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

type ChartMetric = {
  label: string;
  value: (point: IdxChartPoint) => number | null;
  format: (value: number) => string;
  empty: string;
};

const idxChartMetric: ChartMetric = {
  label: 'IDRXY seven day line chart',
  value: (point) => point.idx,
  format: (value) => fmt(value, 2),
  empty: 'WAITING FOR IDRXY SNAPSHOT HISTORY',
};

function IdxLineChart({
  points,
  metric = idxChartMetric,
  compact = false,
}: {
  points: IdxChartPoint[];
  metric?: ChartMetric;
  compact?: boolean;
}) {
  const latestTime = points.reduce(
    (latest, point) => Math.max(latest, new Date(point.timestamp).getTime()),
    0,
  );
  const chartMinTime = latestTime - 7 * 24 * 60 * 60 * 1000;
  const chartPoints = points.length === 1
    ? [
      {
        timestamp: new Date(new Date(points[0].timestamp).getTime() - 3 * 60 * 60 * 1000).toISOString(),
        idx: points[0].idx,
        isSynthetic: true,
      },
      points[0],
    ]
    : points.filter((point) => new Date(point.timestamp).getTime() >= chartMinTime);

  if (chartPoints.length < 2) {
    return <div className="idx-chart-empty">{metric.empty}</div>;
  }

  const filteredChartPoints = chartPoints.filter((point) => metric.value(point) !== null);

  if (filteredChartPoints.length < 2) {
    return <div className="idx-chart-empty">{metric.empty}</div>;
  }

  const width = 1000;
  const height = 200;
  const padX = 2;
  const padY = 16;
  const valueForChart = (point: IdxChartPoint) => chartDisplayIdx(metric.value(point) ?? 0);
  const realValues = filteredChartPoints
    .filter((point) => !point.isSynthetic)
    .map(valueForChart);
  const fallbackLow = Math.min(...(realValues.length ? realValues : filteredChartPoints.map(valueForChart)));
  const normalizedChartPoints = filteredChartPoints.map((point, index) => {
    if (!point.isSynthetic) return point;

    const previousRealIndex = filteredChartPoints
      .slice(0, index)
      .findLastIndex((candidate) => !candidate.isSynthetic);
    const nextRealOffset = filteredChartPoints
      .slice(index + 1)
      .findIndex((candidate) => !candidate.isSynthetic);
    const nextRealIndex = nextRealOffset === -1 ? -1 : index + 1 + nextRealOffset;
    const previousReal = previousRealIndex === -1 ? null : filteredChartPoints[previousRealIndex];
    const nextReal = nextRealIndex === -1 ? null : filteredChartPoints[nextRealIndex];

    if (previousReal && nextReal) {
      const progress = (index - previousRealIndex) / (nextRealIndex - previousRealIndex);
      const previousValue = metric.value(previousReal) ?? fallbackLow;
      const nextValue = metric.value(nextReal) ?? fallbackLow;

      return {
        ...point,
        idx: previousValue + (nextValue - previousValue) * progress,
      };
    }

    return {
      ...point,
      idx: fallbackLow,
    };
  });
  const values = normalizedChartPoints.map(valueForChart);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const min = rawMin;
  const max = rawMax;
  const range = max - min || 1;
  const coords = normalizedChartPoints.map((point, index) => {
    const displayIdx = valueForChart(point);
    const x = padX + (index / (normalizedChartPoints.length - 1)) * (width - padX * 2);
    const y = height - padY - ((displayIdx - min) / range) * (height - padY * 2);
    return { ...point, x, y };
  });
  const segmentPath = (previous: typeof coords[number], point: typeof coords[number]) => {
    const midX = (previous.x + point.x) / 2;
    return `M${previous.x.toFixed(2)},${previous.y.toFixed(2)} C${midX.toFixed(2)},${previous.y.toFixed(2)} ${midX.toFixed(2)},${point.y.toFixed(2)} ${point.x.toFixed(2)},${point.y.toFixed(2)}`;
  };
  const linePath = coords.reduce((path, point, index) => {
    if (index === 0) return `M${point.x.toFixed(2)},${point.y.toFixed(2)}`;
    const previous = coords[index - 1];
    const midX = (previous.x + point.x) / 2;
    return `${path} C${midX.toFixed(2)},${previous.y.toFixed(2)} ${midX.toFixed(2)},${point.y.toFixed(2)} ${point.x.toFixed(2)},${point.y.toFixed(2)}`;
  }, '');
  const fillPath = coords.length > 1
    ? `${linePath} L${coords[coords.length - 1].x.toFixed(2)},${height - padY} L${coords[0].x.toFixed(2)},${height - padY} Z`
    : '';
  const syntheticSegments = coords.slice(1).flatMap((point, index) => {
    const previous = coords[index];
    return previous.isSynthetic || point.isSynthetic ? [segmentPath(previous, point)] : [];
  });
  const realSegments = coords.slice(1).flatMap((point, index) => {
    const previous = coords[index];
    return previous.isSynthetic || point.isSynthetic ? [] : [segmentPath(previous, point)];
  });

  return (
    <div className={`idx-chart${compact ? ' idx-chart-compact' : ''}`} aria-label={metric.label}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img">
        {fillPath && <path className="idx-chart-fill" d={fillPath} />}
        {syntheticSegments.map((path, index) => (
          <path className="idx-chart-line idx-chart-line-synthetic" d={path} key={`synthetic-${index}`} />
        ))}
        {realSegments.map((path, index) => (
          <path className="idx-chart-line" d={path} key={`real-${index}`} />
        ))}
        {coords.filter((point) => !point.isSynthetic).map((point) => (
            <g className="idx-chart-point" key={point.timestamp}>
              <line x1={point.x} x2={point.x} y1={padY} y2={height - padY} />
              <circle className="idx-chart-hit" cx={point.x} cy={point.y} r="18" />
              <circle className="idx-chart-dot" cx={point.x} cy={point.y} r="3.5" />
              <foreignObject x={Math.min(Math.max(point.x - 300, 8), width - 608)} y={Math.max(point.y - 210, 2)} width="600" height="250">
                <div className="idx-chart-tooltip">
                  <strong>{metric.format(valueForChart(point))}</strong>
                  <span>{formatChartTime(point.timestamp)}</span>
                </div>
              </foreignObject>
            </g>
          ))}
      </svg>
    </div>
  );
}

export default function Dashboard({ data }: { data: DashboardData }) {
  const [clock, setClock] = useState('--:--:-- UTC / --:--:-- WIB');
  const [selectedPairCode, setSelectedPairCode] = useState<string | null>(null);
  const [selectedBondCountry, setSelectedBondCountry] = useState<string | null>(null);

  const rates = data.current?.rates || null;
  const previousSnapshot = data.previous ?? data.yesterday ?? null;
  const comparison = data.comparison ?? (
    previousSnapshot?.updatedAt
      ? { label: 'nearest 24h snapshot', timestamp: previousSnapshot.updatedAt }
      : null
  );
  const idx = rates ? computeIDX(rates, BASELINE_RATES_2000) : null;
  const previousIdx = previousSnapshot?.rates
    ? computeIDX(previousSnapshot.rates, BASELINE_RATES_2000)
    : null;
  const idxDiff = idx && previousIdx ? idx - previousIdx : 0;
  const idxPct = idx && previousIdx ? (idxDiff / previousIdx) * 100 : 0;
  const hasIdxDiff = Boolean(previousIdx) && !isRoundedZero(idxDiff, 3);
  const hasIdxPct = Boolean(previousIdx) && !isRoundedZero(idxPct, 3);
  const comparisonDateTime = comparison?.timestamp
    ? formatComparisonDateTime(comparison.timestamp)
    : '';
  const comparisonLabel = comparisonDateTime
    ? `vs ${comparison?.label ?? 'comparison'}: ${comparisonDateTime}`
    : 'Comparison unavailable';

  useEffect(() => {
    const updateClock = () => setClock(formatUtcTime(new Date().toISOString()));
    updateClock();
    const timer = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const basketChanges = useMemo(() => {
    if (!rates) return [];
    return PAIRS.map((pair) => {
      const previous = previousSnapshot?.rates[pair.code];
      const ratePct = previous ? ((rates[pair.code] - previous) / previous) * 100 : 0;
      return {
        code: pair.code,
        ratePct,
      };
    }).filter((item) => item.ratePct !== 0);
  }, [rates, previousSnapshot]);

  const strongest = basketChanges.filter((item) => item.ratePct < 0).sort((a, b) => a.ratePct - b.ratePct)[0];
  const weakest = basketChanges.filter((item) => item.ratePct > 0).sort((a, b) => b.ratePct - a.ratePct)[0];
  const signedPct = (value: number, decimals = 2) => `${value >= 0 ? '+' : ''}${value.toFixed(decimals)}%`;
  const selectedPair = ALL_PAIRS.find((pair) => pair.code === selectedPairCode) ?? null;
  const selectedBondRow = (data.bondMarket ?? []).find((row) => row.countryCode === selectedBondCountry) ?? null;

  useEffect(() => {
    if (!selectedPairCode && !selectedBondCountry) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedPairCode(null);
        setSelectedBondCountry(null);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [selectedPairCode, selectedBondCountry]);

  const renderPairCard = (pair: Pair) => {
    if (!rates) return null;
    const rate = rates[pair.code];
    if (!rate) return null;
    const previous = previousSnapshot?.rates[pair.code];
    const diffPct = previous ? ((rate - previous) / previous) * 100 : 0;
    const hasChange = Boolean(previous) && !isRoundedZero(diffPct, 3);
    const changeClass = !hasChange ? 'change-neutral' : diffPct > 0 ? 'idr-weaker' : 'idr-stronger';
    const cardContent = (
      <>
        <div className="pair-header">
          <div>
            <div className="pair-name">{pair.code}/IDR</div>
            <div className="pair-currency-name">{pair.name}</div>
          </div>
          <div className="pair-flag">{pair.flag}</div>
        </div>
        <div className="pair-rate">Rp {fmtIDR(rate)}</div>
        <div className="pair-sub">
          <div className={`pair-change ${changeClass}`}>{hasChange ? `${diffPct > 0 ? '▲' : '▼'} ${Math.abs(diffPct).toFixed(3)}%` : 'Comparison unavailable'}</div>
        </div>
      </>
    );

    return (
      <button
        type="button"
        className="pair-card"
        key={pair.code}
        onClick={() => setSelectedPairCode(pair.code)}
        aria-label={`View ${pair.code} IDR details`}
      >
        {cardContent}
      </button>
    );
  };

  const renderPairModal = () => {
    if (!selectedPair || !rates) return null;

    const rate = rates[selectedPair.code];
    const previous = previousSnapshot?.rates[selectedPair.code];
    const diff = previous ? rate - previous : 0;
    const diffPct = previous ? (diff / previous) * 100 : 0;
    const hasDiff = Boolean(previous) && !isRoundedZero(diff, 4);
    const hasPct = Boolean(previous) && !isRoundedZero(diffPct, 3);
    const changeClass = !hasPct ? 'change-neutral' : diffPct > 0 ? 'idr-weaker' : 'idr-stronger';
    const isMainBasketPair = PAIRS.some((pair) => pair.code === selectedPair.code);
    const metric: ChartMetric = {
      label: `${selectedPair.code}/IDR seven day line chart`,
      value: (point) => point.rates?.[selectedPair.code] ?? null,
      format: (value) => `Rp ${fmtIDR(value)}`,
      empty: `WAITING FOR ${selectedPair.code}/IDR SNAPSHOT HISTORY`,
    };

    return (
      <div className="pair-modal-backdrop" role="presentation" onClick={() => setSelectedPairCode(null)}>
        <section
          className="pair-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pair-modal-title"
          onClick={(event) => event.stopPropagation()}
        >
          <button type="button" className="pair-modal-close" aria-label="Close details" onClick={() => setSelectedPairCode(null)}>×</button>
          <div className="pair-modal-header">
            <div>
              <div className="pair-modal-kicker">{isMainBasketPair ? 'MAIN IDRXY BASKET' : 'ADDITIONAL EXCHANGE RATE'}</div>
              <h2 id="pair-modal-title">{selectedPair.code}/IDR</h2>
              <div className="pair-modal-name">{selectedPair.name}</div>
            </div>
            <div className="pair-modal-flag">{selectedPair.flag}</div>
          </div>

          <div className="pair-modal-stats">
            <div>
              <span>Current price</span>
              <strong>Rp {fmtIDR(rate)}</strong>
            </div>
            <div>
              <span>Price change</span>
              <strong className={changeClass}>{hasDiff ? `${diff > 0 ? '+' : '-'}${fmtIDR(Math.abs(diff))}` : '- Rp 0'}</strong>
            </div>
            <div>
              <span>Percent change</span>
              <strong className={changeClass}>{hasPct ? `${diffPct > 0 ? '+' : ''}${diffPct.toFixed(3)}%` : '- 0%'}</strong>
            </div>
          </div>

          <IdxLineChart points={data.chartPoints ?? []} metric={metric} compact />

          <div className="pair-modal-meta">
            <div>UPDATED <span>{data.current ? formatUtcTime(data.current.updatedAt) : '-'}</span></div>
            <div>{previous && comparison?.timestamp ? comparisonLabel.toUpperCase() : 'COMPARISON UNAVAILABLE'}</div>
          </div>
        </section>
      </div>
    );
  };

  const renderBondChange = (current: number | null, previous: number | null, mode: 'yield' | 'spread' = 'yield') => {
    if (current === null || previous === null) return null;

    const delta = current - previous;
    if (isRoundedZero(delta, 3)) return <span className="bond-change change-neutral">0.00 pp</span>;

    const changeClass = mode === 'spread'
      ? delta > 0 ? 'idr-stronger' : 'idr-weaker'
      : delta > 0 ? 'idr-weaker' : 'idr-stronger';

    return <span className={`bond-change ${changeClass}`}>{delta > 0 ? '+' : ''}{formatSpread(delta)}</span>;
  };

  const renderSpreadChange = (current: number | null, previous: number | null) => {
    if (current === null || previous === null) return null;

    const delta = current - previous;
    const pct = previous !== 0 ? (delta / Math.abs(previous)) * 100 : null;
    if (isRoundedZero(delta, 3)) {
      return <span className="bond-change change-neutral">0.00 pp · 0.00%</span>;
    }

    const changeClass = delta > 0 ? 'idr-stronger' : 'idr-weaker';

    return (
      <span className={`bond-change ${changeClass}`}>
        {delta > 0 ? '+' : ''}{formatSpread(delta)}
        {pct !== null && ` · ${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`}
      </span>
    );
  };

  const renderBondMaturity = (row: BondMarketRow, maturity: string) => {
    const current = readYield(row, maturity);
    const previous = readPreviousYield(row, maturity);

    return (
      <div className="bond-maturity" key={`${row.countryCode}-${maturity}`}>
        <span>{maturity}</span>
        <strong>{formatPercent(current)}</strong>
        {renderBondChange(current, previous)}
      </div>
    );
  };

  const renderBondMarket = () => {
    const rows = data.bondMarket ?? [];
    const usRow = rows.find((row) => row.countryCode === 'US');
    const idRow = rows.find((row) => row.countryCode === 'ID');
    const orderedRows = [usRow, idRow].filter((row): row is BondMarketRow => Boolean(row));
    const sameObservationDate = Boolean(usRow && idRow && usRow.observationDate === idRow.observationDate);
    const realtimeWithinWindow = Boolean(
      usRow?.isRealtime &&
      idRow?.isRealtime &&
      usRow.observedAt &&
      idRow.observedAt &&
      Math.abs(new Date(usRow.observedAt).getTime() - new Date(idRow.observedAt).getTime()) <= 24 * 60 * 60 * 1000,
    );
    const canComputeSpread = sameObservationDate || realtimeWithinWindow;
    const bothPreviousClose = usRow?.comparisonBasis === 'previous_close' && idRow?.comparisonBasis === 'previous_close';
    const sameComparisonDate = Boolean(
      usRow?.previousObservationDate &&
      usRow.previousObservationDate === idRow?.previousObservationDate,
    );
    const canCompareSpread = bothPreviousClose || sameComparisonDate;
    const spreads = BOND_MATURITIES.map((maturity) => {
      const usYield = readYield(usRow, maturity);
      const idYield = readYield(idRow, maturity);
      const previousUsYield = readPreviousYield(usRow, maturity);
      const previousIdYield = readPreviousYield(idRow, maturity);
      const value = canComputeSpread && usYield !== null && idYield !== null ? idYield - usYield : null;
      const previousValue = canCompareSpread && previousUsYield !== null && previousIdYield !== null
        ? previousIdYield - previousUsYield
        : null;

      return { maturity, value, previousValue };
    });
    const hasSpread = spreads.some((spread) => spread.value !== null);

    return (
      <div className="currency-section bond-section">
        <div className="section-label section-label-secondary">BOND MARKET</div>

        {!orderedRows.length ? (
          <div className="loading-state">Bond market data not available yet.</div>
        ) : (
          <>
            <div className="bond-grid">
              {orderedRows.map((row) => {
                const tenYear = readYield(row, '10Y');
                const previousTenYear = readPreviousYield(row, '10Y');
                const staleFetchThresholdMs = row.isRealtime ? 20 * 60 * 1000 : 2.5 * 60 * 60 * 1000;
                const curve = analyzeYieldCurve(row);

                return (
                  <article className="bond-card" key={row.countryCode}>
                    <div className="bond-top">
                      <div className="bond-top-left">
                        <div className="bond-country">{row.countryName}</div>
                        <div className="bond-code">{row.countryCode} sovereign yields</div>
                        <div className="bond-main">
                          <span>10Y</span>
                          <strong>{formatPercent(tenYear)}</strong>
                          {renderBondChange(tenYear, previousTenYear)}
                        </div>
                      </div>
                      <div className="bond-top-right">
                        <div className="bond-source-mark">{formatBondSourceMark(row.source)}</div>
                        {curve.points.length >= 2 && (
                          <button
                            type="button"
                            className={`bond-curve-trigger bond-curve-trigger-${curve.regime}`}
                            onClick={() => setSelectedBondCountry(row.countryCode)}
                            aria-label={`Inspect ${row.countryName} yield curve (${curve.regimeDetail})`}
                            title={`${row.countryName} yield curve — click to expand`}
                          >
                            <div className="bond-curve-trigger-head">
                              <span className={`bond-curve-badge bond-curve-badge-${curve.regime}`}>
                                {curve.regimeLabel}
                              </span>
                              <span className="bond-curve-slope">
                                {curve.slope10_1 !== null
                                  ? `10Y-1Y ${curve.slope10_1 >= 0 ? '+' : ''}${curve.slope10_1.toFixed(2)}`
                                  : 'CURVE'}
                              </span>
                            </div>
                            <BondYieldCurveChart row={row} compact />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="bond-maturities">
                      {BOND_MATURITIES.map((maturity) => renderBondMaturity(row, maturity))}
                    </div>
                    <div className="bond-meta">
                      {row.observedAt ? (
                        <div>Quote time: <span>{formatDateTime(row.observedAt)}</span></div>
                      ) : (
                        <div>Observation: <span>{formatDate(row.observationDate)}</span></div>
                      )}
                      <div>Fetched: <span>{formatDateTime(row.fetchedAt)}</span></div>
                      {Date.now() - new Date(row.fetchedAt).getTime() > staleFetchThresholdMs && (
                        <div role="status">Collection delayed · showing last saved observation</div>
                      )}
                      {Date.now() - new Date(`${row.observationDate}T00:00:00Z`).getTime() > 4 * 24 * 60 * 60 * 1000 && (
                        <div role="status">Market observation is more than four days old</div>
                      )}
                      {row.comparisonBasis === 'previous_close' ? (
                        <div>Change vs: <span>Previous close</span></div>
                      ) : row.previousObservationDate ? (
                        <div>Change vs: <span>{formatDate(row.previousObservationDate)}</span></div>
                      ) : (
                        <div>Change unavailable · no earlier observation from this provider</div>
                      )}
                      {hasPerTenorSourceLinks(row.source) ? (
                        <div className="bond-source-row">
                          Source: <span>{formatBondSource(row.source)}</span>
                          <div className="bond-source-pills">
                            {BOND_MATURITIES.map((maturity) => (
                              <a
                                key={`${row.countryCode}-${maturity}-source`}
                                className="bond-source-pill"
                                href={bondSourceUrl(row, maturity)}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={`Open ${row.countryCode} ${maturity} yield on ${formatBondSource(row.source)}`}
                              >
                                {maturity} ↗
                              </a>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div>
                          Source:{' '}
                          <a href={bondSourceUrl(row)} target="_blank" rel="noopener noreferrer">
                            {formatBondSource(row.source)}
                          </a>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>

            {usRow && idRow && !canComputeSpread && (
              <div className="bond-meta" role="status">Yield spread unavailable · country observation dates differ.</div>
            )}

            {hasSpread && (
              <div className="bond-spread-panel">
                <div className="bond-spread-heading">ID-US Yield Spread</div>
                <div className="bond-spread-grid">
                  {spreads.map((spread) => (
                    <div className="bond-spread-cell" key={spread.maturity}>
                      <span>{spread.maturity}</span>
                      <strong>{formatSpread(spread.value)}</strong>
                      {renderSpreadChange(spread.value, spread.previousValue)}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  const renderAssetCard = (asset: AssetPrice) => (
    <div className="pair-card asset-card" key={asset.asset}>
      <div className="pair-header">
        <div>
          <div className="pair-name">{asset.asset}/IDR</div>
          <div className="pair-currency-name">{asset.name}</div>
        </div>
        <div className="asset-mark">{asset.asset === 'USDT' ? 'USDT' : 'Au'}</div>
      </div>
      <div className="pair-rate">Rp {fmtIDR(asset.idrPerGram ?? asset.idrRate)}</div>
      <div className="pair-sub">
        <div className="pair-change">{asset.asset === 'XAUT' ? 'PER GRAM [TOKEN]' : asset.idrPerGram ? 'PER GRAM' : 'PER TOKEN'}</div>
        {asset.idrPerTroyOunce && <div className="asset-ounce">OZ Rp {fmtIDR(asset.idrPerTroyOunce)}</div>}
      </div>
    </div>
  );

  const renderBondCurveModal = () => {
    if (!selectedBondRow) return null;
    const curve = analyzeYieldCurve(selectedBondRow);
    const hasPreviousCurve = curve.points.filter((point) => point.previous !== null).length >= 2;

    return (
      <div className="pair-modal-backdrop" role="presentation" onClick={() => setSelectedBondCountry(null)}>
        <section
          className="pair-modal bond-curve-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bond-curve-modal-title"
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            className="pair-modal-close"
            aria-label="Close yield curve details"
            onClick={() => setSelectedBondCountry(null)}
          >
            ×
          </button>
          <div className="pair-modal-header">
            <div>
              <div className="pair-modal-kicker">
                SOVEREIGN YIELD CURVE · {formatBondSourceMark(selectedBondRow.source)}
              </div>
              <h2 id="bond-curve-modal-title">{selectedBondRow.countryCode} CURVE</h2>
              <div className="pair-modal-name">{selectedBondRow.countryName} · 1Y to 10Y term structure</div>
            </div>
            <span className={`bond-curve-badge bond-curve-badge-lg bond-curve-badge-${curve.regime}`}>
              {curve.regimeLabel}
            </span>
          </div>

          <div className="pair-modal-stats">
            <div>
              <span>10Y – 1Y Slope</span>
              <strong className={curve.slope10_1 === null ? 'change-neutral' : curve.slope10_1 < -0.05 ? 'idr-weaker' : 'idr-stronger'}>
                {curve.slope10_1 !== null ? `${curve.slope10_1 >= 0 ? '+' : ''}${formatSpread(curve.slope10_1)}` : '—'}
              </strong>
            </div>
            <div>
              <span>10Y – 3Y Slope</span>
              <strong className={curve.slope10_3 === null ? 'change-neutral' : curve.slope10_3 < -0.05 ? 'idr-weaker' : 'idr-stronger'}>
                {curve.slope10_3 !== null ? `${curve.slope10_3 >= 0 ? '+' : ''}${formatSpread(curve.slope10_3)}` : '—'}
              </strong>
            </div>
            <div>
              <span>Curve Shape</span>
              <strong className={curve.regime === 'inverted' ? 'idr-weaker' : ''}>{curve.regimeDetail}</strong>
            </div>
          </div>

          <div className="bond-curve-modal-chart">
            <BondYieldCurveChart row={selectedBondRow} />
            <div className="bond-curve-legend">
              <span><i className={`bond-curve-swatch bond-curve-swatch-${curve.regime}`} /> Current curve</span>
              {hasPreviousCurve && (
                <span><i className="bond-curve-swatch bond-curve-swatch-prev" /> Previous close</span>
              )}
            </div>
          </div>

          <div className="pair-modal-meta">
            <div>
              {selectedBondRow.observedAt ? 'QUOTE TIME ' : 'OBSERVATION '}
              <span>
                {selectedBondRow.observedAt
                  ? formatDateTime(selectedBondRow.observedAt)
                  : formatDate(selectedBondRow.observationDate)}
              </span>
            </div>
            <div>{formatBondSource(selectedBondRow.source).toUpperCase()}</div>
          </div>
        </section>
      </div>
    );
  };

  return (
    <>
      {renderPairModal()}
      {renderBondCurveModal()}
      {['tl', 'tr', 'bl', 'br'].map((corner) => (
        <svg key={corner} className={`batik-corner batik-${corner}`} viewBox="0 0 120 120" fill="none">
          <path d="M0 0 L60 0 L0 60 Z" fill="#d2a550" />
          <circle cx="20" cy="20" r="4" fill="#d2a550" />
          <path d="M30 0 Q40 15 30 30 Q15 40 0 30" stroke="#d2a550" strokeWidth="0.5" fill="none" />
        </svg>
      ))}

      <header className="header">
        <div className="header-logo">IDRXY &nbsp;·&nbsp; INDONESIAN RUPIAH INDEX</div>
        <div className="header-time">{clock}</div>
      </header>

      <main className="main">
        {data.error && <div className="error-msg">API fetch warning: {data.error}. Live values are unavailable.</div>}

        <div className="idx-hero">
          <div className="idx-hero-info">
            <button
              type="button"
              className="idx-hero-info-button"
              aria-label="How IDRXY is calculated"
            >
              i
            </button>
            <div className="idx-hero-info-tooltip" role="tooltip" aria-hidden="true">
              <strong>IDRXY formula</strong>
              <div className="idx-tooltip-formula">100 × exp(Σ(w<sub>i</sub> × ln(B<sub>i</sub> / R<sub>i</sub>)) / Σw<sub>i</sub>)</div>
              <div className="idx-tooltip-note">B = 3 Jan 2000 baseline. R = current IDR per foreign unit. w = basket weight.</div>

              <div className="idx-tooltip-section">
                <span className="idx-tooltip-heading">Basket weights</span>
                <div className="idx-tooltip-grid">
                  <span>USD 25%</span><span>SGD 18%</span><span>EUR 15%</span>
                  <span>JPY 12%</span><span>GBP 8%</span><span>CNY 8%</span>
                  <span>AUD 7%</span><span>KRW 4%</span><span>MYR 3%</span>
                </div>
              </div>

              <div className="idx-tooltip-section">
                <span className="idx-tooltip-heading">Baseline, IDR per 1 unit</span>
                <div className="idx-tooltip-grid">
                  <span>USD 6950.00</span><span>SGD 4165.92</span><span>EUR 6979.89</span>
                  <span>JPY 67.82</span><span>GBP 11219.39</span><span>CNY* 839.39</span>
                  <span>AUD 4484.14</span><span>KRW* 6.16</span><span>MYR 1828.95</span>
                </div>
              </div>

              <div className="idx-tooltip-note">* Derived: 6950 / foreign currency per USD from FRED.</div>
              <div className="idx-tooltip-sources">
                <a href="https://www.pajak.go.id/id/nilai-kurs-sebagai-dasar-pelunasan-bea-masuk-pajak-pertambahan-nilai-barang-dan-jasa-dan-pajak-58" target="_blank" rel="noopener noreferrer">DJP/Kemenkeu</a>
                <a href="https://fred.stlouisfed.org/data/DEXCHUS" target="_blank" rel="noopener noreferrer">FRED CNY</a>
                <a href="https://fred.stlouisfed.org/data/DEXKOUS" target="_blank" rel="noopener noreferrer">FRED KRW</a>
              </div>
            </div>
          </div>
          <div className="idx-label">IDRXY - Composite Rupiah Strength Index (since 2000)</div>
          <div className="idx-main">
            <div className="idx-value">{idx ? fmt(idx, 2) : '-'}</div>
            <div className="idx-change-block">
              <div className={`idx-change ${hasIdxDiff ? idxDiff > 0 ? 'up' : 'down' : 'change-neutral'}`}>{hasIdxDiff ? `${idxDiff > 0 ? '+' : ''}${fmt(idxDiff, 3)}` : '- 0'}</div>
              <div className={`idx-change-pct ${hasIdxPct ? '' : 'change-neutral'}`}>{hasIdxPct ? `${idxPct > 0 ? '+' : ''}${idxPct.toFixed(3)}%` : '- 0%'}</div>
              <div className="idx-yesterday-label">
                {previousIdx && comparison?.timestamp
                  ? comparisonLabel
                  : 'Comparison unavailable'}
              </div>
            </div>
          </div>
          <IdxLineChart points={data.chartPoints ?? []} />
          <div className="idx-meta">
            <div className="idx-meta-item">BASKET <span>{PAIRS.length}</span></div>
            <div className="idx-meta-item">IDR STRONGER VS <span className={strongest ? 'idr-stronger' : ''}>{strongest ? `${strongest.code} (${signedPct(strongest.ratePct)})` : ''}</span></div>
            <div className="idx-meta-item">IDR WEAKER VS <span className={weakest ? 'idr-weaker' : ''}>{weakest ? `${weakest.code} (${signedPct(weakest.ratePct)})` : ''}</span></div>
            <div className="idx-meta-item">UPDATED <span>{data.current ? formatUtcTime(data.current.updatedAt) : '-'}</span></div>
          </div>
        </div>

        <div className="currency-section currency-section-main">
          <div className="section-label">MAIN IDRXY BASKET vs IDR</div>

          <div className="pairs-grid main-pairs-grid">
            {!rates ? (
              <div className="loading-state">LIVE DATA UNAVAILABLE</div>
            ) : (
              PAIRS.map(renderPairCard)
            )}
          </div>
        </div>

        <div className="currency-section currency-section-additional">
          <div className="section-label section-label-secondary">ADDITIONAL EXCHANGE RATES vs IDR</div>

          <div className="pairs-grid additional-grid">
            {!rates ? (
              <div className="loading-state">LIVE DATA UNAVAILABLE</div>
            ) : (
              ADDITIONAL_PAIRS.map(renderPairCard)
            )}
          </div>
        </div>

        {renderBondMarket()}

        <div className="currency-section currency-section-assets">
          <div className="section-label section-label-secondary">GOLD & TOKEN PRICES vs IDR</div>

          <div className="pairs-grid assets-grid">
            {!data.current?.assets?.length ? (
              <div className="loading-state">ASSET DATA UNAVAILABLE</div>
            ) : (
              data.current.assets.map(renderAssetCard)
            )}
          </div>
        </div>

        <footer className="footer">
          <div className="footer-source">
            <span>SOURCE</span>
            <strong>{data.current ? `FX + USDT: ${data.current.provider}  · XAU/XAUT: FAWAZ   · ${data.current.sourceDate || 'CURRENT'}` : 'FX + USDT: COINBASE  · XAU/XAUT: FAWAZ'}</strong>
          </div>
          <div className="footer-note">
            IDRXY baseline (100 Score) uses {BASELINE_SOURCE_DATE} as the first available market data day. Additional currencies, USDT, XAUT, and XAU are live references only and are not included in the IDRXY score.
          </div>
          <div className="footer-credit">
           ORCHESTRATED BY HAN 2026
          </div>
        </footer>
      </main>
    </>
  );
}
