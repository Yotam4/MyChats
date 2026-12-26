import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import {
  choicesOf,
  publicOnly,
  type Range,
  type Rule,
  type Stats,
} from '../supabase/functions/mychats/engine'
import { api, Dialog, why } from './shared'

export type Overview = { id: string; commented: number; dm: number; replied: number; clicked: number }
type Saved = Rule & { id?: string }

// A link as stored for its clicks (links.ts asHref): Hebrew %-escaped, host in lower case.
const href = (url: string) => {
  try {
    return new URL(url).href
  } catch {
    return url
  }
}
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0)
// Link buttons anywhere in the automation: only then is there a click to count.
const hasLinks = (r: Rule) => choicesOf(r).some((c) => c.links.length > 0)
const said = (r: Rule) => (r.trigger === 'dm' ? 'messaged' : 'commented')

// The list's numbers, for every automation: last 30 days. Fetched again when the list changes.
export function useOverview(rules: Saved[]) {
  // null until the first answer: then an automation with no events reads as zeros.
  const [data, set] = useState<Record<string, Overview> | null>(null)
  const key = rules.map((r) => r.id + ':' + r.revision).join(',')
  useEffect(() => {
    let live = true
    let last = 0
    // Only the newest answer lands: a refocus and a list change can both be in flight.
    const load = () => {
      const mine = ++last
      api<{ rules: Overview[] }>('stats-overview')
        .then((v) => live && mine === last && set(Object.fromEntries(v.rules.map((o) => [o.id, o]))))
        .catch(() => {})
    }
    load()
    // Coming back to the tab shows what happened meanwhile.
    const back = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', back)
    return () => {
      live = false
      document.removeEventListener('visibilitychange', back)
    }
  }, [key])
  return data
}

// Three numbers on an automation's row: who commented, who got the DM, who clicked.
export function RuleStrip({ rule, o, open }: { rule: Rule; o?: Overview | null; open: () => void }) {
  return (
    <div className="ruleStats">
      <span className="statsRange">Last 30 days</span>
      {!o?.commented ? (
        <p className="statsNone">
          {o ? 'No ' + (rule.trigger === 'dm' ? 'messages' : 'comments') + ' in the last 30 days' : ' '}
        </p>
      ) : (
        <dl className="statsStrip">
          <div>
            <dt>{said(rule)}</dt>
            <dd>{o.commented}</dd>
          </div>
          <div>
            <dt>{publicOnly(rule) ? 'got a reply' : 'got the DM'}</dt>
            <dd>{publicOnly(rule) ? o.replied : o.dm}</dd>
          </div>
          <div>
            {hasLinks(rule) ? (
              <>
                <dt>
                  clicked · <em>{pct(o.clicked, o.dm)}%</em>
                </dt>
                <dd>{o.clicked}</dd>
              </>
            ) : (
              <>
                <dt>{publicOnly(rule) ? 'no DM' : 'no links'}</dt>
                <dd>—</dd>
              </>
            )}
          </div>
        </dl>
      )}
      <button className="statsOpen" onClick={open} aria-label={'Stats for ' + rule.name}>
        Stats <ChevronRight size={15} aria-hidden />
      </button>
    </div>
  )
}

// Reasons as the owner reads them.
const REASONS: Record<string, string> = {
  'Already replied on this media': 'Already got a reply on this post',
  'Human takeover': 'With a person (paused)',
  'Contact paused': 'With a person (paused)',
  'Delayed event': 'Reply window passed',
  'Reply expired': 'Reply window passed',
  'Older message': 'Reply window passed',
  'Non-text message': 'No text (a photo or sticker)',
  'Reconnect channel': 'Channel was disconnected',
  'Automation turned off': 'Automation was off',
  'Preferences updated': 'Changed their settings (stop, start)',
  'Public reply only': 'Answered in public only',
  'Older than 7 days, public reply is off': 'Older than 7 days: a DM is no longer allowed',
  'Opted out': 'Opted out (sent stop)',
  'With a person': 'With a person (paused)',
  'Already got a reply from MyChats': 'Already got a reply',
  'Already got a DM from you': 'Already got a DM from you',
  'Replied to their newer comment': 'Already got a reply',
  'Steps started over': 'Commented again before tapping',
  'Catch-up stopped': 'Catch-up was stopped',
  'Catch-up cancelled': 'Catch-up was cancelled',
  'Not sent': 'Not sent (failed)',
  'Delivery not confirmed': 'Sent, but Instagram didn’t confirm it',
}
const TIPS: Record<string, string> = {
  dm: 'See why below.',
  tap: 'Try a clearer opening button.',
  link: 'Some didn’t follow yet. A reminder can bring some back.',
  click: 'A nudge after a while can bring some back.',
}

export function StatsDialog({ rule, close }: { rule: Saved; close: () => void }) {
  const [range, setRange] = useState<Range>('30')
  // The answer keeps the range it is for, so a new range never shows the old one's numbers.
  const [got, setGot] = useState<{ range: Range; stats?: Stats; error?: string } | null>(null)
  const data = got?.range === range ? (got.stats ?? null) : null
  const error = got?.range === range ? (got.error ?? '') : ''
  useEffect(() => {
    let live = true
    api<Stats>('stats', { id: rule.id, range })
      .then((stats) => live && setGot({ range, stats }))
      .catch((e: Error) => live && setGot({ range, error: e.message }))
    return () => {
      live = false
    }
  }, [rule.id, range])
  const opening = !!rule.steps?.open
  const links = hasLinks(rule)
  const dm = rule.trigger === 'dm'
  const only = publicOnly(rule)
  const steps = data
    ? [
        {
          key: 'comment',
          name: dm ? 'Messaged' : 'Commented',
          sub: 'matched the words',
          n: data.commented,
        },
        only
          ? { key: 'reply', name: 'Got a reply', sub: 'to their comment', n: data.replied }
          : { key: 'dm', name: 'Got the DM', sub: 'first message sent', n: data.dm },
        ...(opening
          ? [
              { key: 'tap', name: 'Tapped a button', sub: 'on the opening message', n: data.tapped },
              {
                key: 'link',
                name: 'Got the reply',
                sub: rule.steps?.gate ? 'after the follow check' : 'for their button',
                n: data.link,
              },
            ]
          : []),
        ...(links
          ? [{ key: 'click', name: 'Clicked a link', sub: 'at least once', n: data.clicked }]
          : []),
      ]
    : []
  // The biggest drop after the DM, said in words.
  let worst = -1
  for (let i = 2; i < steps.length; i++)
    if (
      steps[i - 1].n - steps[i].n > 0 &&
      (worst < 0 || steps[i - 1].n - steps[i].n > steps[worst - 1].n - steps[worst].n)
    )
      worst = i
  const choices = choicesOf(rule)
  const label = (url: string) =>
    choices.flatMap((c) => c.links).find((l) => l.url === url || href(l.url) === url)?.label
  const noDm = data ? data.commented - (only ? data.replied : data.dm) : 0
  const tiles = data
    ? [
        !only && data.public && [data.public, 'public replies under comments'],
        rule.steps?.gate && [
          data.asked,
          'asked to follow first',
          data.followed + ' got the reply after',
        ],
        data.reminders && [data.reminders, 'follow reminders sent'],
        data.nudges && [data.nudges, 'nudges sent', data.nudge_clicked + ' clicked after it'],
      ].filter((t): t is (string | number)[] => !!t)
    : []
  return (
    <Dialog title={rule.name} onClose={close}>
      <div className="statsPanel" aria-busy={!data && !error}>
        <div className="statsHead">
          <p>
            {rule.mode === 'any' ? (
              dm ? (
                'Any message'
              ) : (
                'Any comment'
              )
            ) : (
              <>
                {dm ? 'Messages with ' : 'Comments with '}
                {rule.keywords.map((k, i) => (
                  <span key={k}>
                    {i > 0 && ', '}“<bdi>{k}</bdi>”
                  </span>
                ))}
              </>
            )}
            {!dm && (rule.media ? ' on one post' : ' on any post')}
          </p>
          <div className="seg" role="group" aria-label="Time range">
            {(
              [
                ['7', '7 days'],
                ['30', '30 days'],
                ['all', 'All time'],
              ] as const
            ).map(([v, l]) => (
              <button key={v} aria-pressed={range === v} onClick={() => setRange(v)}>
                {l}
              </button>
            ))}
          </div>
        </div>
        {error ? (
          <p className="statsEmpty" role="alert">
            {error}
          </p>
        ) : !data ? (
          <p className="statsEmpty">Loading…</p>
        ) : !data.commented ? (
          <p className="statsEmpty">
            No {dm ? 'messages' : 'comments'} matched in this time.
            <br />
            Try a longer range.
          </p>
        ) : (
          <>
            <section>
              <h3>Step by step</h3>
              <p className="statsNote">People at each step · % of the step before</p>
              <ol className="funnel">
                {steps.map((s, i) => (
                  <li key={s.key} className={i === steps.length - 1 ? 'last' : ''}>
                    <div className="funnelHead">
                      <span>
                        {s.name}
                        <small>{s.sub}</small>
                      </span>
                      <span className="funnelNum">
                        {s.n}
                        {i > 0 && <em>{pct(s.n, steps[i - 1].n)}%</em>}
                      </span>
                    </div>
                    <div className="funnelBar" aria-hidden>
                      <i style={{ width: Math.max(pct(s.n, steps[0].n), s.n ? 2 : 0) + '%' }} />
                    </div>
                  </li>
                ))}
              </ol>
              {/* A handful of people says nothing yet. */}
              {worst > 0 && data.commented >= 20 && (
                <p className="statsDrop">
                  <b>Most people stop at “{steps[worst].name}”:</b> {steps[worst - 1].n - steps[worst].n}{' '}
                  of {steps[worst - 1].n}. {TIPS[steps[worst].key]}
                </p>
              )}
            </section>
            {choices.length > 1 && (
              <section>
                <h3>Which button they picked</h3>
                <table className="statsTable">
                  <thead>
                    <tr>
                      <th>Button</th>
                      <th>People</th>
                      {links && <th>Clicked</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {data.choices.map((c) => {
                      const now = choices.find((x) => x.id === c.choice)
                      return (
                        <tr key={c.choice}>
                          <td>
                            {now ? (
                              <bdi>{now.button}</bdi>
                            ) : (
                              <span className="statsNote">Removed button</span>
                            )}
                          </td>
                          <td>{c.people}</td>
                          {links && (
                            <td>
                              {now?.links.length
                                ? c.clicked + ' · ' + pct(c.clicked, c.people) + '%'
                                : '—'}
                            </td>
                          )}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </section>
            )}
            {data.links.length > 0 && (
              <section>
                <h3>Link clicks</h3>
                <table className="statsTable">
                  <thead>
                    <tr>
                      <th>Link</th>
                      <th>People</th>
                      <th>Clicks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.links.map((l) => (
                      <tr key={l.url}>
                        <td>
                          {label(l.url) && <bdi>{label(l.url)}</bdi>}
                          <small className="statsUrl">{l.url}</small>
                        </td>
                        <td>{l.people}</td>
                        <td>{l.clicks}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="statsNote">
                  People counts each person once; clicks counts every tap. Instagram’s link previews are
                  not counted.
                </p>
              </section>
            )}
            {tiles.length > 0 && (
              <section>
                <h3>Also sent</h3>
                <div className="statsTiles">
                  {tiles.map(([v, l, sub]) => (
                    <div key={String(l)}>
                      <b>{v}</b>
                      <small>
                        {l}
                        {sub !== undefined && (
                          <>
                            <br />
                            {sub}
                          </>
                        )}
                      </small>
                    </div>
                  ))}
                </div>
              </section>
            )}
            {noDm > 0 && data.skipped.length > 0 && (
              <section>
                <h3>
                  Why {noDm} got no {only ? 'reply' : 'DM'}
                </h3>
                <ul className="statsReasons">
                  {Object.entries(
                    data.skipped.reduce<Record<string, number>>((all, s) => {
                      const k = REASONS[s.reason] ?? why(s.reason, rule.trigger)
                      all[k] = (all[k] ?? 0) + s.people
                      return all
                    }, {}),
                  ).map(([reason, people]) => (
                    <li key={reason}>
                      <span>{reason}</span>
                      <b>{people}</b>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
