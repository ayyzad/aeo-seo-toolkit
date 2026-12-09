/** Plain-Markdown tables built only from measured brief inputs (they render in any Markdown viewer). */

import type { BriefComparison, BriefMetrics, HistoricalSeoComparison } from './brief-context.js';

interface HealthWeek {
  week: string;
  impressions: number;
  clicks: number;
  ctr: number;
  partial: boolean;
}

export function parseHealthWeeks(report: string): HealthWeek[] {
  const section = report.match(/1\. Weekly Trends\n([\s\S]*?)(?:\n2\.|$)/)?.[1] ?? '';
  return [...section.matchAll(/^\s*(\d{4}-\d{2}-\d{2})\s+(\d+)\s+(\d+)\s+([\d.]+)%\s+[\d.]+([^\n]*)$/gm)]
    .map((match) => ({
      week: match[1],
      impressions: Number(match[2]),
      clicks: Number(match[3]),
      ctr: Number(match[4]),
      partial: /\bpartial\b|\bin progress\b/i.test(match[5]),
    }));
}

function percent(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

function windowDays(startDate: string, endDate: string): number {
  return Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86_400_000) + 1;
}

function shortDate(date: string, includeYear: boolean): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...(includeYear ? { year: 'numeric' } : {}) }).format(new Date(`${date}T00:00:00Z`));
}

function windowLabel(window: { startDate: string; endDate: string }): string {
  const sameYear = window.startDate.slice(0, 4) === window.endDate.slice(0, 4);
  const range = sameYear
    ? `${shortDate(window.startDate, false)}–${shortDate(window.endDate, true)}`
    : `${shortDate(window.startDate, true)}–${shortDate(window.endDate, true)}`;
  return `${windowDays(window.startDate, window.endDate)} days (${range})`;
}

function signed(value: number, digits = 0): string {
  const text = digits ? value.toFixed(digits) : value.toLocaleString('en-US');
  return `${value >= 0 ? '+' : ''}${text}`;
}

function snapshot(metrics: BriefMetrics, comparison: BriefComparison, historicalSeo?: HistoricalSeoComparison): string | undefined {
  const rows: Array<{ label: string; value: string; change: string; note: string }> = [];
  const currentWindow = metrics.seo ? `Latest ${windowLabel(metrics.seo.window)}` : undefined;
  const historicalNote = historicalSeo
    ? `vs earlier ${windowLabel(historicalSeo.priorWindow)}; ${historicalSeo.overlapDays}-day overlap`
    : undefined;
  const priorBriefNote = comparison.seoWindows
    ? `vs prior brief ${windowLabel(comparison.seoWindows.prior)}; ${comparison.seoWindows.overlapDays}-day overlap`
    : 'vs prior brief snapshot; see comparison windows';
  if (metrics.seo?.organicSessions != null) {
    const change = comparison.changes.find((item) => item.metric === 'Organic sessions');
    const historical = !change ? historicalSeo?.organicSessions : undefined;
    const delta = change?.delta ?? historical?.delta;
    rows.push({
      label: 'Organic sessions', value: metrics.seo.organicSessions.toLocaleString('en-US'),
      change: delta != null ? signed(delta) : '',
      note: `${currentWindow}${change ? ` ${priorBriefNote}` : historicalNote ? ` ${historicalNote}` : '; first saved snapshot'}`,
    });
  }
  if (metrics.seo?.organicKeyEventRate != null) {
    const change = comparison.changes.find((item) => item.metric === 'Organic key-event session rate');
    const historical = !change ? historicalSeo?.organicKeyEventRate : undefined;
    const delta = change?.delta ?? historical?.delta;
    rows.push({
      label: 'Organic key-event rate', value: percent(metrics.seo.organicKeyEventRate),
      change: delta != null ? `${signed(delta * 100, 1)} pp` : '',
      note: `${currentWindow}${change ? ` ${priorBriefNote}` : historicalNote ? ` ${historicalNote}` : '; first saved snapshot'}`,
    });
  }
  if (!rows.length) return undefined;
  return [
    '## Measured snapshot',
    `The table uses saved run metrics [S00]. ${comparison.state === 'baseline' ? 'There is no prior brief; any displayed change is against an earlier saved source snapshot.' : 'Read the comparison windows and cautions below before interpreting movement.'}`,
    '',
    '| Measure | Value | Change | Window |',
    '| --- | ---: | ---: | --- |',
    ...rows.map((row) => `| ${row.label} | ${row.value} | ${row.change} | ${row.note} |`),
  ].join('\n');
}

function historicalMovement(history?: HistoricalSeoComparison): string | undefined {
  if (!history) return undefined;
  const sessions = history.organicSessions;
  const rate = history.organicKeyEventRate;
  const lines = [
    '## Historical snapshot comparison',
    `The latest SEO window covers ${windowLabel(history.currentWindow)}; the earlier snapshot covers ${windowLabel(history.priorWindow)}. They overlap by ${history.overlapDays} days, so movement is directional rather than a clean before/after [S00].`,
  ];
  if (sessions) lines.push(`Organic sessions moved ${sessions.prior.toLocaleString('en-US')} → ${sessions.current.toLocaleString('en-US')} (${sessions.delta >= 0 ? '+' : ''}${sessions.delta.toLocaleString('en-US')}) [S00].`);
  if (rate) lines.push(`Organic key-event rate moved ${percent(rate.prior)} → ${percent(rate.current)} (${rate.delta >= 0 ? '+' : ''}${(rate.delta * 100).toFixed(1)} percentage points) [S00].`);
  return lines.join('\n\n');
}

function aiMonthlyTrend(report: string, sourceId: string): string | undefined {
  const section = report.match(/Monthly history \(by session source[^\n]*\):\n([\s\S]*?)(?:\n\s*\d+ early month|\n\s*Landing pages:|\n\d+\.|$)/)?.[1] ?? '';
  const months = [...section.matchAll(/^\s*(\d{4}-\d{2})\s+(\d+) sess[^\n]*(partial month)?[^\n]*$/gm)]
    .map((match) => ({ month: match[1], sessions: Number(match[2]), partial: /partial month/.test(match[0]) }));
  if (months.length < 3) return undefined;
  const partial = months.find((month) => month.partial);
  return [
    '## Longer GA4 view: AI referrals',
    `GA4 has monthly AI-assistant referral sessions back to ${months[0].month} [${sourceId}]. These are session counts, not conversions or a conversion-rate trend. ${partial ? `${partial.month} is a partial month; compare complete months only.` : ''}`.trim(),
    '',
    '| Month | Sessions | Status |',
    '| --- | ---: | --- |',
    ...months.map((month) => `| ${month.month} | ${month.sessions} | ${month.partial ? 'partial' : 'complete'} |`),
  ].join('\n');
}

function searchTrend(report: string, sourceId: string): string | undefined {
  const weeks = parseHealthWeeks(report);
  if (weeks.length < 2) return undefined;
  const partial = weeks.find((week) => week.partial);
  const note = partial
    ? `${partial.week} is a partial week; compare complete weeks only.`
    : 'Weeks are observations within one reporting window, not a prior-brief comparison.';
  return [
    '## Weekly search trend',
    `These are weekly observations from the current Search Console report [${sourceId}]. ${note}`,
    '',
    '| week | impressions | clicks | CTR | status |',
    '| --- | ---: | ---: | ---: | --- |',
    ...weeks.map((week) => `| ${week.week} | ${week.impressions} | ${week.clicks} | ${week.ctr}% | ${week.partial ? 'partial' : 'complete'} |`),
  ].join('\n');
}

export function insertBriefVisuals(
  body: string,
  metrics: BriefMetrics,
  comparison: BriefComparison,
  health?: { id: string; content: string },
  historicalSeo?: HistoricalSeoComparison,
): string {
  const blocks = [snapshot(metrics, comparison, historicalSeo), historicalMovement(historicalSeo), health && searchTrend(health.content, health.id), health && aiMonthlyTrend(health.content, health.id)]
    .filter((block): block is string => Boolean(block));
  if (!blocks.length) return body;
  const executive = body.match(/## Executive readout\n\n[\s\S]*?(?=\n## |$)/);
  if (executive) return body.replace(executive[0], `${executive[0].trimEnd()}\n\n${blocks.join('\n\n')}\n`);
  const heading = body.match(/^# .+\n/);
  return heading
    ? body.replace(heading[0], `${heading[0]}\n${blocks.join('\n\n')}\n`)
    : `${blocks.join('\n\n')}\n\n${body}`;
}
