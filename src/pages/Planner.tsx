import { useMemo, useState, type ReactNode } from 'react'
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  LabelList,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useData } from '../lib/context'
import { ChartCard, StatTile, TipBox } from '../components/ui'
import { fmtCompact, fmtDate, fmtDuration, fmtInt, fmtPct } from '../lib/format'
import {
  forecastWeeks,
  fmtMoney,
  fmtMoney2,
  measured,
  PAID_HOURS,
  project,
  weeklyHistory,
  WEEK,
  type Assumptions,
  type Projection,
} from '../lib/forecast'

const AXIS = { fontSize: 11.5, fill: 'var(--muted)' }
const SCEN = 'var(--series)'
const BASE = 'var(--plan-base)'
const AI_FILL = 'var(--o-resolved)'
const HUMAN_FILL = 'var(--o-escalated)'

const dayFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const monthFmt = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })
const day = (t: number) => dayFmt.format(new Date(t))
const iso = (t: number) => new Date(t).toISOString()
const compactMoney = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 1,
})
const compactNum = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const fmtFte = (n: number) => (n < 100 ? n.toFixed(1) : fmtInt(n))
/** "≈26k" style weekly volume for labels */
const approx = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : fmtInt(n))

/** Multiplies the sample's volume so the demo reads at contact-centre size. */
const SCALES = [1, 10, 50, 100] as const
const DEFAULT_SCALE = 50

/* ---------------- Sliders ---------------- */

type Key = keyof Assumptions

interface SliderDef {
  key: Key
  label: string
  /** slider units per model unit (e.g. 100 for percentages) */
  scale: number
  min: number
  max: number
  step: number
  show: (v: number) => string
  help: string
}

const signedPct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 100))}%`

function sliderDefs(today: { containment: number; aiMinutes: number }): { title: string; note?: string; items: SliderDef[] }[] {
  return [
    {
      title: 'Scenario',
      items: [
        {
          key: 'growth',
          label: 'Volume growth',
          scale: 100,
          min: -20,
          max: 50,
          step: 1,
          show: signedPct,
          help: 'Extra calls next quarter on top of the trend forecast',
        },
        {
          key: 'containment',
          label: 'AI containment rate',
          scale: 100,
          min: 40,
          max: 95,
          step: 0.1,
          show: (v) => fmtPct(v, 1),
          help: `Calls the AI finishes with no hand-off. Today: ${fmtPct(today.containment, 1)}`,
        },
        {
          key: 'aht',
          label: 'Human handle time',
          scale: 1,
          min: 3,
          max: 20,
          step: 0.5,
          show: (v) => `${v.toFixed(1)} min`,
          help: 'Minutes a person spends on each call the AI hands over',
        },
      ],
    },
    {
      title: 'Cost assumptions',
      note: 'Illustrative, not from the data. Baseline and scenario share them.',
      items: [
        {
          key: 'humanRate',
          label: 'Human agent cost',
          scale: 1,
          min: 15,
          max: 80,
          step: 1,
          show: (v) => `$${v}/hr`,
          help: 'Fully loaded (pay, benefits, overheads) per paid hour',
        },
        {
          key: 'aiRate',
          label: 'AI cost per call minute',
          scale: 100,
          min: 2,
          max: 50,
          step: 1,
          show: (v) => fmtMoney2(v),
          help: `Calls average ${fmtDuration(today.aiMinutes * 60)} of AI talk time today`,
        },
        {
          key: 'prodHours',
          label: 'Productive hours per agent',
          scale: 1,
          min: 20,
          max: PAID_HOURS,
          step: 1,
          show: (v) => `${v} hrs/wk`,
          help: `Time on calls out of a ${PAID_HOURS}-hour paid week`,
        },
      ],
    },
  ]
}

function Slider({ def, value, baseline, onChange }: { def: SliderDef; value: number; baseline: number; onChange: (v: number) => void }) {
  const id = `plan-${def.key}`
  const ui = Math.round(value * def.scale * 1000) / 1000
  const changed = def.show(value) !== def.show(baseline)
  return (
    <div className="slider">
      <div className="slider-head">
        <label htmlFor={id}>{def.label}</label>
        <span className={`slider-value${changed ? ' changed' : ''}`} aria-hidden>
          {def.show(value)}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={def.min}
        max={def.max}
        step={def.step}
        value={ui}
        aria-valuetext={def.show(value)}
        aria-describedby={`${id}-help`}
        onChange={(e) => onChange(Number((Number(e.target.value) / def.scale).toFixed(6)))}
      />
      <div className="slider-scale" aria-hidden>
        <span>{def.show(def.min / def.scale)}</span>
        <span>{def.show(def.max / def.scale)}</span>
      </div>
      <span className="slider-help" id={`${id}-help`}>
        {def.help}
      </span>
    </div>
  )
}

/* ---------------- Tiles ---------------- */

function compare(scen: number, base: number, fmt: (n: number) => string, upIsGood: boolean | null) {
  const vs = `baseline ${fmt(base)}`
  if (fmt(scen) === fmt(base)) return { text: 'No change', dir: 0 as const, upIsGood, vs }
  const diff = scen - base
  const pct = base ? ` (${fmtPct(Math.abs(diff) / Math.abs(base), 1)})` : ''
  return { text: `${fmt(Math.abs(diff))}${pct}`, dir: (diff > 0 ? 1 : -1) as 1 | -1, upIsGood, vs }
}

/* ---------------- Charts ---------------- */

interface VolRow {
  t: number
  actual?: number
  fc?: number
  band?: [number, number]
  trend?: number
  kind: 'hist' | 'fc'
}

function LineSwatch({ color, dashed }: { color: string; dashed?: boolean }) {
  return (
    <svg width="18" height="10" aria-hidden>
      <line x1="1" x2="17" y1="5" y2="5" stroke={color} strokeWidth="2" strokeDasharray={dashed ? '4 3' : undefined} />
    </svg>
  )
}

function VolumeLegend({ growth }: { growth: boolean }) {
  return (
    <div className="legend">
      <span>
        <LineSwatch color={SCEN} />
        Actual calls
      </span>
      <span>
        <LineSwatch color={SCEN} dashed />
        {growth ? 'Scenario forecast' : 'Forecast'}
      </span>
      <span>
        <i className="swatch plan-band-swatch" />
        80% range
      </span>
      {growth && (
        <span>
          <LineSwatch color={BASE} dashed />
          Trend only (no extra growth)
        </span>
      )}
    </div>
  )
}

function VolumeChart({ rows, splitAt, growth }: { rows: VolRow[]; splitAt: number; growth: boolean }) {
  const first = rows[0]?.t ?? 0
  const last = rows[rows.length - 1]?.t ?? 0
  const ticks: number[] = []
  const d = new Date(first)
  for (let m = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); m <= last; ) {
    ticks.push(m)
    const md = new Date(m)
    m = Date.UTC(md.getUTCFullYear(), md.getUTCMonth() + 1, 1)
  }
  return (
    <ResponsiveContainer width="100%" height={300}>
      <ComposedChart data={rows} margin={{ top: 18, right: 12, left: -8, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis
          dataKey="t"
          type="number"
          scale="time"
          domain={[first, last]}
          ticks={ticks}
          tick={AXIS}
          tickLine={false}
          axisLine={{ stroke: 'var(--axis)' }}
          tickFormatter={(t: number) => {
            const s = monthFmt.format(new Date(t))
            return new Date(t).getUTCMonth() === 0 ? `${s} ${new Date(t).getUTCFullYear()}` : s
          }}
        />
        <YAxis
          tick={AXIS}
          tickLine={false}
          axisLine={false}
          allowDecimals={false}
          width={48}
          domain={[0, 'auto']}
          tickFormatter={(v: number) => compactNum.format(v)}
        />
        <ReferenceLine
          x={splitAt}
          stroke="var(--axis)"
          label={{ value: 'Forecast →', position: 'insideTopLeft', fill: 'var(--muted)', fontSize: 11.5, dy: -16 }}
        />
        <Tooltip
          cursor={{ stroke: 'var(--axis)' }}
          content={({ active, payload }) => {
            const r = payload?.[0]?.payload as VolRow | undefined
            if (!active || !r) return null
            if (r.kind === 'hist')
              return <TipBox title={`Week of ${day(r.t)}`} rows={[['Actual calls', fmtInt(r.actual ?? 0)]]} />
            const rowsOut: [ReactNode, ReactNode][] = [
              [growth ? 'Scenario forecast' : 'Forecast', fmtInt(r.fc ?? 0)],
              ['80% range', r.band ? `${fmtInt(r.band[0])}–${fmtInt(r.band[1])}` : '–'],
            ]
            if (growth) rowsOut.push(['Trend only', fmtInt(r.trend ?? 0)])
            return <TipBox title={`Week of ${day(r.t)} · forecast`} rows={rowsOut} />
          }}
        />
        <Area
          dataKey="band"
          stroke="none"
          fill={SCEN}
          fillOpacity={0.1}
          isAnimationActive={false}
          activeDot={false}
        />
        {growth && (
          <Line
            dataKey="trend"
            stroke={BASE}
            strokeWidth={2}
            strokeDasharray="5 4"
            dot={false}
            activeDot={false}
            isAnimationActive={false}
          />
        )}
        <Line
          dataKey="fc"
          stroke={SCEN}
          strokeWidth={2}
          strokeDasharray="5 4"
          dot={false}
          activeDot={{ r: 5, stroke: 'var(--surface)', strokeWidth: 2, fill: SCEN }}
          isAnimationActive={false}
        />
        <Line
          dataKey="actual"
          stroke={SCEN}
          strokeWidth={2}
          dot={false}
          activeDot={{ r: 5, stroke: 'var(--surface)', strokeWidth: 2, fill: SCEN }}
          isAnimationActive={false}
        />
      </ComposedChart>
    </ResponsiveContainer>
  )
}

function PairLegend({ a, b }: { a: [string, string]; b: [string, string] }) {
  return (
    <div className="legend">
      {[a, b].map(([label, color]) => (
        <span key={label}>
          <i className="swatch" style={{ background: color }} />
          {label}
        </span>
      ))}
    </div>
  )
}

interface CostRow {
  t: number
  label: string
  base: number
  scen: number
  baseFte: number
  scenFte: number
}

function WeeklyCostChart({ rows }: { rows: CostRow[] }) {
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={rows} margin={{ top: 8, right: 4, left: -4, bottom: 0 }} barGap={2} barCategoryGap="22%">
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis
          dataKey="label"
          tick={AXIS}
          tickLine={false}
          axisLine={{ stroke: 'var(--axis)' }}
          minTickGap={16}
          interval="preserveStartEnd"
        />
        <YAxis
          tick={AXIS}
          tickLine={false}
          axisLine={false}
          width={52}
          tickFormatter={(v: number) => compactMoney.format(v)}
        />
        <Tooltip
          cursor={{ fill: 'var(--hover)' }}
          content={({ active, payload }) => {
            const r = payload?.[0]?.payload as CostRow | undefined
            if (!active || !r) return null
            const diff = r.scen - r.base
            return (
              <TipBox
                title={`Week of ${r.label}`}
                rows={[
                  ['Baseline', fmtMoney(r.base)],
                  ['Scenario', fmtMoney(r.scen)],
                  ['Difference', `${diff > 0.5 ? '+' : diff < -0.5 ? '−' : ''}${fmtMoney(Math.abs(diff))}`],
                  ['Agents (FTE)', `${fmtFte(r.baseFte)} → ${fmtFte(r.scenFte)}`],
                ]}
              />
            )
          }}
        />
        <Bar dataKey="base" name="Baseline" fill={BASE} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
        <Bar dataKey="scen" name="Scenario" fill={SCEN} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  )
}

interface MixRow {
  name: string
  ai: number
  human: number
  total: number
  fte: number
}

function CostMixChart({ rows }: { rows: MixRow[] }) {
  return (
    <ResponsiveContainer width="100%" height={168}>
      <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 68, left: 0, bottom: 0 }} barCategoryGap="28%">
        <CartesianGrid horizontal={false} stroke="var(--grid)" />
        <XAxis
          type="number"
          tick={AXIS}
          tickLine={false}
          axisLine={false}
          tickFormatter={(v: number) => compactMoney.format(v)}
        />
        <YAxis
          type="category"
          dataKey="name"
          tick={{ fontSize: 12.5, fill: 'var(--ink-2)' }}
          tickLine={false}
          axisLine={{ stroke: 'var(--axis)' }}
          width={84}
        />
        <Tooltip
          cursor={{ fill: 'var(--hover)' }}
          content={({ active, payload }) => {
            const r = payload?.[0]?.payload as MixRow | undefined
            if (!active || !r) return null
            return (
              <TipBox
                title={r.name}
                rows={[
                  ['AI cost', fmtMoney(r.ai)],
                  ['Human cost', fmtMoney(r.human)],
                  ['Total', fmtMoney(r.total)],
                  ['Agents (FTE)', fmtFte(r.fte)],
                ]}
              />
            )
          }}
        />
        <Bar
          dataKey="ai"
          stackId="c"
          fill={AI_FILL}
          stroke="var(--surface)"
          strokeWidth={2}
          maxBarSize={24}
          isAnimationActive={false}
        />
        <Bar
          dataKey="human"
          stackId="c"
          fill={HUMAN_FILL}
          stroke="var(--surface)"
          strokeWidth={2}
          radius={[0, 4, 4, 0]}
          maxBarSize={24}
          isAnimationActive={false}
        >
          <LabelList
            dataKey="total"
            position="right"
            formatter={(v: unknown) => fmtMoney(Number(v))}
            style={{ fill: 'var(--ink)', fontSize: 12.5, fontWeight: 600 }}
          />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}

/* ---------------- Page ---------------- */

export default function Planner() {
  const { meta, calls } = useData()

  const [scale, setScale] = useState<number>(DEFAULT_SCALE)
  const sample = useMemo(() => weeklyHistory(calls, meta), [calls, meta])
  const today = useMemo(() => measured(calls), [calls])
  // Scaling the weekly totals before fitting scales the line, the band and every volume-driven output alike.
  const { history, fc } = useMemo(() => {
    const history = sample.map((w) => ({ ...w, calls: w.calls * scale }))
    return { history, fc: forecastWeeks(history, meta) }
  }, [sample, meta, scale])
  const weeklyNow = fc.fit.mean
  const defaults: Assumptions = useMemo(
    () => ({ growth: 0, containment: today.containment, aht: 8, humanRate: 38, aiRate: 0.12, prodHours: 30 }),
    [today.containment],
  )
  const presets = useMemo(() => {
    const base = today.containment * 100
    const at = (pts: number) => Math.min(95, Math.round(base + pts)) / 100
    return [
      { name: 'Today', containment: defaults.containment, aht: defaults.aht },
      { name: 'Conservative', containment: at(5), aht: 8 },
      { name: 'Target', containment: at(12), aht: 7.5 },
      { name: 'Stretch', containment: at(22), aht: 7 },
    ]
  }, [today.containment, defaults])

  const [a, setA] = useState<Assumptions>(defaults)
  const set = (k: Key, v: number) => setA((prev) => ({ ...prev, [k]: v }))

  // Baseline: today's AI performance and no extra growth, priced with the same cost assumptions.
  const baseA: Assumptions = { ...a, growth: defaults.growth, containment: defaults.containment, aht: defaults.aht }
  const scen: Projection = project(fc.weeks, a, today.aiMinutes)
  const base: Projection = project(fc.weeks, baseA, today.aiMinutes)
  const growthOn = Math.abs(a.growth) > 1e-9
  const groups = sliderDefs(today)

  const volRows: VolRow[] = useMemo(() => {
    const g = 1 + a.growth
    const rows: VolRow[] = history.map((w) => ({ t: w.t, actual: w.calls, kind: 'hist' }))
    const last = rows[rows.length - 1]
    if (last) {
      // Anchor the dashed lines and the band on the last actual week so they read as one story.
      last.fc = last.actual
      last.trend = last.actual
      last.band = [last.actual!, last.actual!]
    }
    for (const w of fc.weeks)
      rows.push({ t: w.t, fc: w.mean * g, trend: w.mean, band: [w.lo * g, w.hi * g], kind: 'fc' })
    return rows
  }, [history, fc, a.growth])

  const costRows: CostRow[] = scen.weeks.map((w, i) => ({
    t: w.t,
    label: day(w.t),
    base: base.weeks[i].total,
    scen: w.total,
    baseFte: base.weeks[i].fte,
    scenFte: w.fte,
  }))
  const mixRows: MixRow[] = [
    { name: 'Human-only', ai: 0, human: scen.humanOnly.cost, total: scen.humanOnly.cost, fte: scen.humanOnly.fte },
    { name: 'Baseline', ai: base.aiCost, human: base.humanCost, total: base.total, fte: base.fte },
    { name: 'Scenario', ai: scen.aiCost, human: scen.humanCost, total: scen.total, fte: scen.fte },
  ]

  if (history.length < 4) return <div className="card empty">Not enough full weeks of data to forecast.</div>

  const qFrom = fmtDate(iso(fc.start))
  const qTo = fmtDate(iso(fc.end - 1))
  const hFrom = fmtDate(iso(history[0].t))
  const hTo = fmtDate(iso(history[history.length - 1].t + WEEK - 1))
  const activePreset = presets.find(
    (p) => Math.abs(p.containment - a.containment) < 1e-6 && Math.abs(p.aht - a.aht) < 1e-6,
  )?.name
  const isDefault =
    scale === DEFAULT_SCALE && (Object.keys(defaults) as Key[]).every((k) => Math.abs(defaults[k] - a[k]) < 1e-9)
  const scaleNote =
    scale === 1
      ? 'Actual sample volume'
      : `Scaled ×${scale} from the ${fmtInt(calls.length)}-call sample (≈${approx(weeklyNow)} calls/week)`

  return (
    <>
      <header className="page-head">
        <div>
          <h1>What-if planner</h1>
          <p>
            If the AI agent performs differently, what happens to volume, staffing and cost next quarter ({qFrom} –{' '}
            {qTo})?
          </p>
        </div>
      </header>

      <div className="plan-toolbar" role="group" aria-label="Scenario presets">
        <span className="plan-toolbar-label">AI performance preset</span>
        <div className="segmented">
          {presets.map((p) => (
            <button
              key={p.name}
              aria-pressed={activePreset === p.name}
              title={`Containment ${fmtPct(p.containment, 1)}, human handle time ${p.aht.toFixed(1)} min`}
              onClick={() => setA((prev) => ({ ...prev, containment: p.containment, aht: p.aht }))}
            >
              {p.name}
            </button>
          ))}
        </div>
        <button className="btn ghost" onClick={() => {
            setA(defaults)
            setScale(DEFAULT_SCALE)
          }} disabled={isDefault} title="Reset every slider">
          Reset
        </button>
      </div>

      <div className="planner">
        <aside className="card plan-controls" aria-label="Scenario inputs">
          {groups.map((g) => (
            <section key={g.title} className="plan-group">
              <h2>{g.title}</h2>
              {g.note && <p className="plan-group-note">{g.note}</p>}
              {g.title === 'Scenario' && (
                <div className="slider" role="group" aria-labelledby="plan-scale-label" aria-describedby="plan-scale-help">
                  <div className="slider-head">
                    <span id="plan-scale-label" className="plan-scale-label">
                      Scale to contact-centre size
                    </span>
                    <span className={`slider-value${scale !== DEFAULT_SCALE ? ' changed' : ''}`}>×{scale}</span>
                  </div>
                  <div className="segmented plan-scale">
                    {SCALES.map((k) => (
                      <button key={k} aria-pressed={scale === k} onClick={() => setScale(k)}>
                        ×{k}
                      </button>
                    ))}
                  </div>
                  <span className="slider-help" id="plan-scale-help">
                    {scale === 1
                      ? `The ${fmtInt(calls.length)}-call sample as recorded, ≈${approx(weeklyNow)} calls a week`
                      : `Sample volume ×${scale}, ≈${approx(weeklyNow)} calls a week`}
                  </span>
                </div>
              )}
              {g.items.map((def) => (
                <Slider key={def.key} def={def} value={a[def.key]} baseline={defaults[def.key]} onChange={(v) => set(def.key, v)} />
              ))}
            </section>
          ))}
        </aside>

        <div className="plan-out">
          <h2 className="plan-section-title">Next quarter · scenario vs baseline</h2>
          <div className="plan-tiles three">
            <StatTile
              label="Calls forecast"
              hint={`Trend forecast for the 13 weeks, plus any volume growth you set. ${scaleNote}.`}
              value={fmtCompact(scen.calls)}
              delta={compare(scen.calls, base.calls, fmtCompact, null)}
            />
            <StatTile
              label="Handled fully by AI"
              hint="Calls the AI agent finishes with no hand-off to a person"
              value={fmtCompact(scen.ai)}
              delta={compare(scen.ai, base.ai, fmtCompact, true)}
            />
            <StatTile
              label="Needing a human"
              hint="Escalated, follow-up, unresolved and cancelled calls: everything the AI does not contain"
              value={fmtCompact(scen.human)}
              delta={compare(scen.human, base.human, fmtCompact, false)}
            />
          </div>
          <div className="plan-tiles four">
            <StatTile
              label="Human agents (FTE)"
              hint={`Average across the quarter; the busiest week needs ${fmtFte(scen.peakFte)} FTE at ${a.prodHours} productive hours each`}
              value={fmtFte(scen.fte)}
              delta={compare(scen.fte, base.fte, fmtFte, false)}
            />
            <StatTile
              label="Total cost"
              hint={`AI ${fmtMoney(scen.aiCost)} + human ${fmtMoney(scen.humanCost)}`}
              value={fmtMoney(scen.total)}
              delta={compare(scen.total, base.total, fmtMoney, false)}
            />
            <StatTile
              label="Cost per call"
              value={fmtMoney2(scen.perCall)}
              delta={compare(scen.perCall, base.perCall, fmtMoney2, false)}
            />
            <StatTile
              label="Savings vs human-only"
              hint={`A human-only operation would need ${fmtFte(scen.humanOnly.fte)} FTE and cost ${fmtMoney(scen.humanOnly.cost)}`}
              value={fmtMoney(scen.savings)}
              delta={compare(scen.savings, base.savings, fmtMoney, true)}
            />
          </div>

          <div className="plan-stack">
            <ChartCard
              title="Weekly call volume"
              subtitle={
                <>
                  {history.length} full weeks of calls ({hFrom} – {hTo}), then a 13-week trend forecast
                  <span className="plan-scale-note">{scaleNote}</span>
                </>
              }
              legend={<VolumeLegend growth={growthOn} />}
              table={
                <table>
                  <thead>
                    <tr>
                      <th>Week of</th>
                      <th>Type</th>
                      <th className="r">Calls</th>
                      <th className="r">80% range</th>
                      {growthOn && <th className="r">Trend only</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {volRows.map((r) => (
                      <tr key={r.t}>
                        <td>{fmtDate(iso(r.t))}</td>
                        <td>{r.kind === 'hist' ? 'Actual' : 'Forecast'}</td>
                        <td className="r num">{fmtInt((r.kind === 'hist' ? r.actual : r.fc) ?? 0)}</td>
                        <td className="r num">
                          {r.kind === 'fc' && r.band ? `${fmtInt(r.band[0])}–${fmtInt(r.band[1])}` : '–'}
                        </td>
                        {growthOn && <td className="r num">{r.kind === 'fc' ? fmtInt(r.trend ?? 0) : '–'}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              }
            >
              <VolumeChart rows={volRows} splitAt={history[history.length - 1].t} growth={growthOn} />
            </ChartCard>

            <ChartCard
              title="Weekly cost, baseline vs scenario"
              subtitle="AI plus human cost for each forecast week"
              legend={
                <PairLegend a={['Baseline (today’s performance)', BASE]} b={['Scenario', SCEN]} />
              }
              table={
                <table>
                  <thead>
                    <tr>
                      <th>Week of</th>
                      <th className="r">Baseline</th>
                      <th className="r">Scenario</th>
                      <th className="r">Baseline FTE</th>
                      <th className="r">Scenario FTE</th>
                    </tr>
                  </thead>
                  <tbody>
                    {costRows.map((r) => (
                      <tr key={r.t}>
                        <td>{fmtDate(iso(r.t))}</td>
                        <td className="r num">{fmtMoney(r.base)}</td>
                        <td className="r num">{fmtMoney(r.scen)}</td>
                        <td className="r num">{fmtFte(r.baseFte)}</td>
                        <td className="r num">{fmtFte(r.scenFte)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              }
            >
              <WeeklyCostChart rows={costRows} />
            </ChartCard>

            <ChartCard
              title="Where the quarter’s money goes"
              subtitle="Total cost split into AI and human time, against answering every call with people"
              legend={<PairLegend a={['AI cost', AI_FILL]} b={['Human cost', HUMAN_FILL]} />}
              table={
                <table>
                  <thead>
                    <tr>
                      <th>Operation</th>
                      <th className="r">AI cost</th>
                      <th className="r">Human cost</th>
                      <th className="r">Total</th>
                      <th className="r">FTE</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mixRows.map((r) => (
                      <tr key={r.name}>
                        <td>{r.name}</td>
                        <td className="r num">{fmtMoney(r.ai)}</td>
                        <td className="r num">{fmtMoney(r.human)}</td>
                        <td className="r num">{fmtMoney(r.total)}</td>
                        <td className="r num">{fmtFte(r.fte)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              }
            >
              <CostMixChart rows={mixRows} />
            </ChartCard>
          </div>
        </div>
      </div>

      <details className="card plan-method">
        <summary>How this is calculated</summary>
        <ul>
          <li>
            <b>History.</b> Calls are counted per Monday–Sunday week (UTC). Weeks the data only partly covers, at the
            start and end, are left out, leaving {history.length} full weeks ({hFrom} – {hTo}).
          </li>
          <li>
            <b>Forecast.</b> A straight line is fitted to those weekly totals by least squares: on average{' '}
            {fmtInt(fc.fit.mean)} calls a week, changing by {fc.fit.slope >= 0 ? '+' : '−'}
            {Math.abs(fc.fit.slope).toFixed(1)} calls each week. The line is extended over the 13 weeks from {qFrom} to{' '}
            {qTo}. The 80% range is the line ± {fc.fit.t.toFixed(2)} × the typical weekly miss of the fitted line (
            {fmtInt(fc.fit.sigma)} calls), widening the further out it goes. Seasonality and holidays are not modelled.
          </li>
          <li>
            <b>Volume growth</b> scales every forecast week by the same percentage.
          </li>
          <li>
            <b>Contact-centre scale.</b>{' '}
            {scale === 1
              ? `Volumes are the actual ${fmtInt(calls.length)}-call sample; the scale control can multiply them to show the model at contact-centre size.`
              : `The ${fmtInt(calls.length)}-call sample is small, so every weekly volume (history, forecast and range) is multiplied by ${scale} to show the model at contact-centre size (≈${approx(weeklyNow)} calls a week). Containment, handle time and cost rates are unchanged, so cost per call does not depend on the scale. The week-to-week swings are scaled too, so the 80% range is likely wider than a real centre this size would see.`}
          </li>
          <li>
            <b>Calls handled fully by AI</b> = forecast calls × containment rate. All other calls (escalated, follow-up,
            unresolved and cancelled) are counted as needing a human. Today’s containment, {fmtPct(today.containment, 1)},
            is the share of calls in the data that ended Resolved or Retained.
          </li>
          <li>
            <b>Human agents (FTE)</b> = calls needing a human × handle time ÷ 60 ÷ productive hours per agent, per week.
            The tile shows the quarter’s average. It is a workload estimate, not a rota: it ignores queueing, peaks within
            the week and minimum staffing.
          </li>
          <li>
            <b>Human cost</b> = FTE × {PAID_HOURS} paid hours × hourly cost, so paid time off the phones is included.
          </li>
          <li>
            <b>AI cost</b> = every call × {fmtDuration(today.aiMinutes * 60)} (the average call length in the data) × AI
            cost per minute. Calls the AI hands over still use AI minutes first.
          </li>
          <li>
            <b>Savings vs human-only</b> compares against people answering every call at the same handle time, with no
            AI. Simple calls would likely be quicker for a person, so this may overstate the savings.
          </li>
          <li>
            <b>Baseline</b> keeps today’s containment ({fmtPct(defaults.containment, 1)}), no extra growth and an{' '}
            {defaults.aht}-minute handle time, priced with the same cost assumptions as the scenario, so the deltas show
            only what the scenario levers change.
          </li>
          <li>
            <b>All costs are illustrative assumptions, not data.</b> The call data contains no prices, wages or staffing
            levels; replace the defaults with your own figures.
          </li>
        </ul>
      </details>
    </>
  )
}
