import { Link } from 'react-router-dom'
import { Icon } from '../components/ui'
import { ASK_ENABLED } from '../lib/features'
import './home.css'

const SIGMA_SALES =
  'https://app.sigmacomputing.com/purdie-analytics-partner/workbook/Plugs-Electronics-Sales-performance-76ihs3oIVuVrnHlKeZ9WNn?%3AwhatsNext=true'
const SIGMA_CALLS =
  'https://app.sigmacomputing.com/purdie-analytics-partner/workbook/call_demo-5euj4jp8fcQ8tcJXoseS4b?%3AwhatsNext=true'

interface Demo {
  title: string
  pitch: string
  tryIt: string[]
  platform: 'Web app' | 'Sigma'
  to?: string
  href?: string
  data: string
}

const ALL_DEMOS: Demo[] = [
  {
    title: 'Ask your data',
    pitch: 'Type a business question in plain English and get an answer, a chart and the SQL behind it.',
    tryIt: ['“Which topics escalate most?”', 'Open “Show SQL” to see the query it wrote', 'Ask a follow-up'],
    platform: 'Web app',
    to: '/ask',
    data: 'AI agent calls · Claude',
  },
  {
    title: 'What-if planner',
    pitch: 'Forecast next quarter and see how better AI containment changes staffing and cost.',
    tryIt: ['Click the “Target” preset', 'Drag AI containment up', 'Compare scenario vs baseline cost'],
    platform: 'Web app',
    to: '/planner',
    data: 'AI agent calls · forecast',
  },
  {
    title: 'Call insights dashboard',
    pitch: 'How an AI voice agent handled 9,000 support calls, with a transcript behind every number.',
    tryIt: ['Click an outcome to drill into calls', 'Open any call to read the transcript', 'Filter to flagged calls'],
    platform: 'Web app',
    to: '/dashboard',
    data: 'AI agent calls',
  },
  {
    title: 'Sales performance',
    pitch: 'Executive view of revenue, margin and orders across 200 stores, with period-over-period change.',
    tryIt: ['Switch the period: 30 / 90 days / 12 months', 'Click a region bar to filter everything', 'Change “Top N stores”'],
    platform: 'Sigma',
    href: SIGMA_SALES,
    data: 'Plugs Electronics · 4.6M order lines, live',
  },
  {
    title: 'Revenue anomaly monitor',
    pitch: 'Flags days that break from normal and shows what changed. It caught the late-October drop.',
    tryIt: ['Open the “Anomaly monitor” page tab', 'Read the flagged days', 'See which regions and products moved'],
    platform: 'Sigma',
    href: SIGMA_SALES,
    data: 'Plugs Electronics · daily, to yesterday',
  },
  {
    title: 'Call insights in Sigma',
    pitch: 'The call dashboard rebuilt natively in Sigma, from the raw transcript file, with click-to-filter.',
    tryIt: ['Click a donut slice to filter', 'Switch the time grain', 'Open a call from Call explorer'],
    platform: 'Sigma',
    href: SIGMA_CALLS,
    data: 'AI agent calls · raw CSV',
  },
]

const DEMOS = ALL_DEMOS.filter((d) => ASK_ENABLED || d.to !== '/ask')
const COUNT = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'][DEMOS.length] ?? DEMOS.length

export default function Home() {
  return (
    <div className="hub">
      <header className="hub-head">
        <p className="hub-eyebrow">Purdie Analytics · Demo hub</p>
        <h1>{COUNT} ways we turn data into decisions</h1>
        <p className="hub-lede">
          Dashboards, AI and forecasting built on real and sample data. The web apps run here; the Sigma workbooks open
          in your Sigma account and query the warehouse live.
        </p>
        <a className="hub-videos" href={`${import.meta.env.BASE_URL}videos/`}>
          ▶ Watch the demo videos
        </a>
      </header>

      <div className="hub-grid">
        {DEMOS.map((d) => {
          const body = (
            <>
              <div className="hub-card-top">
                <span className={`hub-tag ${d.platform === 'Sigma' ? 'sigma' : 'web'}`}>{d.platform}</span>
                <span className="hub-data">{d.data}</span>
              </div>
              <h2>{d.title}</h2>
              <p className="hub-pitch">{d.pitch}</p>
              <ul className="hub-try">
                {d.tryIt.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
              <span className="hub-open">
                {d.platform === 'Sigma' ? 'Open in Sigma' : 'Open demo'} <Icon name="next" size={14} />
              </span>
            </>
          )
          return d.to ? (
            <Link key={d.title} to={d.to} className="hub-card">
              {body}
            </Link>
          ) : (
            <a key={d.title} href={d.href} target="_blank" rel="noreferrer" className="hub-card">
              {body}
            </a>
          )
        })}
      </div>

      <p className="note">
        Call data: Talkmap telecom conversation corpus (MIT), synthetic support calls for a fictional carrier. Sales
        data: Sigma's Plugs Electronics sample. Costs in the planner are illustrative assumptions.
      </p>
    </div>
  )
}
