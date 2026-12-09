import chalk from 'chalk';
import { getPagePerformance, getDailyPageMetrics, type DailyMetric } from '../../shared/lib/gsc.js';
import { linearRegressionSlope, linearRegressionSlopeXY, movingAverage, zeroFillDaily } from './trend.js';
import { fmtDate, lookbackWindow } from '../dates.js';

export type Signal = 'diverging' | 'declining' | 'striking-distance' | 'meta-only' | 'healthy';

export interface ArticleDiagnosis {
  page: string;
  slug: string;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
  topQuery: string;
  topQueries: Array<{ query: string; impressions: number; clicks: number; position: number }>;
  impressionSlope: number;
  positionSlope: number;
  ctrSlope: number;
  signal: Signal;
}

function classifySignal(
  impressionSlope: number,
  positionSlope: number,
  ctrSlope: number,
  position: number,
  ctr: number,
): Signal {
  if (position >= 10 && position <= 20) {
    return 'striking-distance';
  }

  if (impressionSlope > 0 && positionSlope > 0) {
    return 'diverging';
  }

  if (impressionSlope < 0 && positionSlope > 0) {
    return 'declining';
  }

  if (positionSlope <= 0 && ctr < 0.01) {
    return 'meta-only';
  }

  return 'healthy';
}

/**
 * Slopes per calendar day. Impressions are zero-filled onto the calendar
 * (a missing day means none); position and CTR only exist on days with
 * impressions, so they are regressed over their calendar-day x values.
 */
function computeSlopes(daily: DailyMetric[]): {
  impressionSlope: number;
  positionSlope: number;
  ctrSlope: number;
} {
  if (daily.length === 0) return { impressionSlope: 0, positionSlope: 0, ctrSlope: 0 };
  const sorted = [...daily].sort((a, b) => a.date.localeCompare(b.date));
  const day0 = Date.parse(`${sorted[0].date}T00:00:00Z`);
  const dayIndex = (d: string) => Math.round((Date.parse(`${d}T00:00:00Z`) - day0) / 86_400_000);

  const impressions = zeroFillDaily(sorted.map((d) => ({ date: d.date, value: d.impressions })));
  const useSmoothed = impressions.length > 14;
  const smoothedImpressions = useSmoothed ? movingAverage(impressions, 7) : impressions;

  const withData = sorted.filter((d) => d.impressions > 0);
  const positionPoints = withData.map((d) => ({ x: dayIndex(d.date), y: d.position }));
  const ctrPoints = withData.map((d) => ({ x: dayIndex(d.date), y: d.ctr }));

  return {
    impressionSlope: linearRegressionSlope(smoothedImpressions) ?? 0,
    positionSlope: linearRegressionSlopeXY(positionPoints) ?? 0,
    ctrSlope: linearRegressionSlopeXY(ctrPoints) ?? 0,
  };
}

export async function diagnoseArticles(
  gscSiteUrl: string,
  minImpressions: number,
  targetSlug?: string,
): Promise<ArticleDiagnosis[]> {
  const { startDate, endDate } = lookbackWindow(90);

  const pages = await getPagePerformance(
    gscSiteUrl, fmtDate(startDate), fmtDate(endDate), minImpressions,
  );

  const filtered = targetSlug
    ? pages.filter((p) => p.slug === targetSlug.toLowerCase())
    : pages;

  const diagnoses: ArticleDiagnosis[] = [];

  for (const page of filtered) {
    const daily = await getDailyPageMetrics(
      gscSiteUrl, page.page, fmtDate(startDate), fmtDate(endDate),
    );

    if (daily.length < 3) continue;

    const { impressionSlope, positionSlope, ctrSlope } = computeSlopes(daily);
    const signal = classifySignal(
      impressionSlope, positionSlope, ctrSlope,
      page.position, page.ctr,
    );

    diagnoses.push({
      page: page.page,
      slug: page.slug,
      impressions: page.impressions,
      clicks: page.clicks,
      ctr: page.ctr,
      position: page.position,
      topQuery: page.topQueries[0]?.query ?? '',
      topQueries: page.topQueries,
      impressionSlope,
      positionSlope,
      ctrSlope,
      signal,
    });
  }

  return diagnoses;
}

export function printDiagnosisReport(diagnoses: ArticleDiagnosis[]): void {
  const actionable = diagnoses.filter(
    (d) => d.signal === 'diverging' || d.signal === 'declining' || d.signal === 'striking-distance',
  );
  const skipped = diagnoses.filter(
    (d) => d.signal === 'meta-only' || d.signal === 'healthy',
  );

  for (const d of diagnoses) {
    const color = {
      diverging: chalk.red,
      declining: chalk.red,
      'striking-distance': chalk.yellow,
      'meta-only': chalk.dim,
      healthy: chalk.green,
    }[d.signal];

    const slopeStr = (v: number) => (v >= 0 ? `+${v.toFixed(3)}` : v.toFixed(3));

    console.log(`\n  ${chalk.bold(d.slug)}`);
    console.log(`    Impressions: ${d.impressions} (slope: ${slopeStr(d.impressionSlope)})  Position: ${d.position.toFixed(1)} (slope: ${slopeStr(d.positionSlope)})  CTR: ${(d.ctr * 100).toFixed(1)}%`);
    console.log(`    ${color(`Signal: ${d.signal.toUpperCase()}`)}`);
    if (d.signal === 'diverging' || d.signal === 'declining' || d.signal === 'striking-distance') {
      console.log(chalk.cyan(`    -> flagged for content enhancement`));
    }
  }

  console.log(chalk.bold(`\n  Summary: ${actionable.length} flagged, ${skipped.length} skipped\n`));
}
