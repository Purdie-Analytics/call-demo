import type { Call, Meta, Outcome } from './types'

/**
 * What-if planner maths: weekly history, a linear-trend forecast with an 80% prediction band,
 * and a simple volume -> staffing -> cost model. Everything here is deliberately plain so it can
 * be explained line by line in the "How this is calculated" panel.
 */

const DAY = 86_400_000
export const WEEK = 7 * DAY
export const HORIZON = 13
/** Paid hours per full-time agent per week (fully-loaded cost applies to all of them). */
export const PAID_HOURS = 40

const CONTAINED: Outcome[] = ['Resolved', 'Retained']

const startOfDay = (t: number) => Math.floor(t / DAY) * DAY
/** Monday 00:00 UTC of the week containing t. */
const mondayOf = (t: number) => {
  const d = startOfDay(t)
  const dow = (new Date(d).getUTCDay() + 6) % 7 // Mon = 0
  return d - dow * DAY
}

export interface WeekCount {
  /** Monday 00:00 UTC */
  t: number
  calls: number
}

/** Calls per Monday–Sunday (UTC) week, keeping only weeks the data covers completely. */
export function weeklyHistory(calls: Call[], meta: Meta): WeekCount[] {
  const firstDay = startOfDay(Date.parse(meta.from))
  const endExclusive = startOfDay(Date.parse(meta.to)) + DAY
  const counts = new Map<number, number>()
  for (const c of calls) {
    const w = mondayOf(Date.parse(c.start))
    counts.set(w, (counts.get(w) ?? 0) + 1)
  }
  const out: WeekCount[] = []
  for (let w = mondayOf(firstDay); w + WEEK <= endExclusive; w += WEEK) {
    if (w < firstDay) continue
    out.push({ t: w, calls: counts.get(w) ?? 0 })
  }
  return out
}

/** One-sided 90th percentile of Student's t (so ±t gives a two-sided 80% interval). */
function t80(df: number) {
  const table: [number, number][] = [
    [1, 3.078], [2, 1.886], [3, 1.638], [4, 1.533], [5, 1.476], [6, 1.44], [7, 1.415], [8, 1.397],
    [9, 1.383], [10, 1.372], [11, 1.363], [12, 1.356], [13, 1.35], [14, 1.345], [15, 1.341],
    [16, 1.337], [17, 1.333], [18, 1.33], [19, 1.328], [20, 1.325], [25, 1.316], [30, 1.31],
    [40, 1.303], [60, 1.296], [120, 1.289],
  ]
  for (const [d, v] of table) if (df <= d) return v
  return 1.282
}

export interface TrendFit {
  /** calls/week at x = 0 (the first history week) */
  intercept: number
  /** change in calls/week per week */
  slope: number
  /** residual standard error, calls/week */
  sigma: number
  n: number
  mean: number
  t: number
  predict: (x: number) => { mean: number; lo: number; hi: number }
}

/** Ordinary least-squares line through weekly totals, with the standard prediction interval. */
export function fitTrend(y: number[]): TrendFit {
  const n = y.length
  const xbar = (n - 1) / 2
  const ybar = y.reduce((s, v) => s + v, 0) / (n || 1)
  let sxx = 0
  let sxy = 0
  y.forEach((v, x) => {
    sxx += (x - xbar) ** 2
    sxy += (x - xbar) * (v - ybar)
  })
  const slope = sxx ? sxy / sxx : 0
  const intercept = ybar - slope * xbar
  const sse = y.reduce((s, v, x) => s + (v - (intercept + slope * x)) ** 2, 0)
  const sigma = n > 2 ? Math.sqrt(sse / (n - 2)) : 0
  const t = t80(Math.max(1, n - 2))
  return {
    intercept,
    slope,
    sigma,
    n,
    mean: ybar,
    t,
    predict: (x) => {
      const mean = intercept + slope * x
      const se = sigma * Math.sqrt(1 + 1 / n + (sxx ? (x - xbar) ** 2 / sxx : 0))
      return { mean: Math.max(0, mean), lo: Math.max(0, mean - t * se), hi: Math.max(0, mean + t * se) }
    },
  }
}

export interface ForecastWeek {
  t: number
  mean: number
  lo: number
  hi: number
}

/**
 * Forecast the next `horizon` whole weeks, starting the Monday after the last call in the data
 * (so a partial final week is skipped, not forecast over).
 */
export function forecastWeeks(history: WeekCount[], meta: Meta, horizon = HORIZON) {
  const fit = fitTrend(history.map((w) => w.calls))
  const t0 = history[0]?.t ?? mondayOf(Date.parse(meta.from))
  const dayAfterLast = startOfDay(Date.parse(meta.to)) + DAY
  const start = mondayOf(dayAfterLast) === dayAfterLast ? dayAfterLast : mondayOf(dayAfterLast) + WEEK
  const weeks: ForecastWeek[] = Array.from({ length: horizon }, (_, i) => {
    const t = start + i * WEEK
    return { t, ...fit.predict(Math.round((t - t0) / WEEK)) }
  })
  return { fit, weeks, start, end: start + horizon * WEEK }
}

/** Facts measured from the call data that feed the cost model. */
export function measured(calls: Call[]) {
  let contained = 0
  let secs = 0
  for (const c of calls) {
    if (CONTAINED.includes(c.outcome)) contained++
    secs += c.dur
  }
  const n = calls.length || 1
  return {
    /** share of calls the AI finished without a hand-off, rounded to 0.1 pt so the slider can hit it */
    containment: Math.round((contained / n) * 1000) / 1000,
    /** average AI talk time per call, minutes */
    aiMinutes: secs / n / 60,
  }
}

export interface Assumptions {
  /** extra volume on top of the trend forecast, e.g. 0.1 = +10% */
  growth: number
  /** share of calls handled end to end by the AI, 0..1 */
  containment: number
  /** minutes a human spends on each call the AI hands over */
  aht: number
  /** fully-loaded cost of a human agent per paid hour, $ */
  humanRate: number
  /** AI cost per call minute, $ */
  aiRate: number
  /** hours per week an agent spends handling calls */
  prodHours: number
}

export interface WeekResult {
  t: number
  calls: number
  ai: number
  human: number
  humanHours: number
  fte: number
  aiCost: number
  humanCost: number
  total: number
}

export interface Projection {
  weeks: WeekResult[]
  calls: number
  ai: number
  human: number
  humanHours: number
  /** average FTE across the quarter */
  fte: number
  peakFte: number
  aiCost: number
  humanCost: number
  total: number
  perCall: number
  humanOnly: { fte: number; cost: number }
  savings: number
}

const humanCostFor = (hours: number, a: Assumptions) => (hours / a.prodHours) * PAID_HOURS * a.humanRate

export function project(forecast: ForecastWeek[], a: Assumptions, aiMinutes: number): Projection {
  const weeks = forecast.map((f): WeekResult => {
    const calls = f.mean * (1 + a.growth)
    const ai = calls * a.containment
    const human = calls - ai
    const humanHours = (human * a.aht) / 60
    const fte = humanHours / a.prodHours
    const aiCost = calls * aiMinutes * a.aiRate
    const humanCost = humanCostFor(humanHours, a)
    return { t: f.t, calls, ai, human, humanHours, fte, aiCost, humanCost, total: aiCost + humanCost }
  })
  const sum = (k: keyof WeekResult) => weeks.reduce((s, w) => s + w[k], 0)
  const calls = sum('calls')
  const total = sum('total')
  const n = weeks.length || 1
  // Human-only: every call answered by a person at the same handle time, no AI cost.
  const allHours = (calls * a.aht) / 60
  const humanOnly = { fte: allHours / a.prodHours / n, cost: humanCostFor(allHours, a) }
  return {
    weeks,
    calls,
    ai: sum('ai'),
    human: sum('human'),
    humanHours: sum('humanHours'),
    fte: sum('fte') / n,
    peakFte: Math.max(0, ...weeks.map((w) => w.fte)),
    aiCost: sum('aiCost'),
    humanCost: sum('humanCost'),
    total,
    perCall: calls ? total / calls : 0,
    humanOnly,
    savings: humanOnly.cost - total,
  }
}

/* ---------- Formatting for money ---------- */

const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const usd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 })
const usdCompact = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 1,
})

/** $12,345 below $100K, then $123.4K, then $1.23M (two decimals so million-scale deltas stay readable) */
export function fmtMoney(n: number) {
  const abs = Math.abs(n)
  if (abs < 100_000) return usd0.format(Math.round(n))
  if (abs < 999_950) return usdCompact.format(n)
  return `${n < 0 ? '−' : ''}$${(abs / 1e6).toFixed(2)}M`
}
export const fmtMoney2 = (n: number) => usd2.format(n)
