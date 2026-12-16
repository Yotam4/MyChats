import { useState } from 'react'
import HistoryPreview from './HistoryPreview'
import { History } from 'lucide-react'
import {
  api,
  date,
  Dialog,
  Empty,
  Icon,
  names,
  usable,
  type Workspace,
  type Task,
  type Item,
  type Thread,
} from './shared'
import { day, normalize, windowOpen } from '../supabase/functions/mychats/engine'
type Scan = { scanned: number; added: number; skipped: number; known: number; more: boolean }

function eligibility(event: Item, t: Thread | undefined, events: Item[]) {
  if (!t) return 'Review thread in the provider inbox'
  if (t.stopped) return 'Opted out'
  if (event.status === 'unknown') return 'Uncertain send · reconcile with provider'
  if (event.status === 'accepted') return 'Provider accepted · verify fulfillment'
  if (
    events.some(
      (other) =>
        other.thread === event.thread &&
        other.id !== event.id &&
        other.reply &&
        ['queued', 'sending', 'accepted', 'unknown'].includes(other.status) &&
        (Date.parse(other.occurred) >= Date.parse(event.occurred) ||
          (event.media && other.media === event.media)),
    )
  )
    return 'Related reply found · check thread'
  if (event.kind === 'comment') {
    const until = Date.parse(event.occurred) + 7 * day
    return until <= Date.now()
      ? 'Comment window expired'
      : 'Verify unused private reply in Instagram · deadline ' + date(new Date(until).toISOString())
  }
  if (!t.last_dm || !windowOpen(t.channel, Date.parse(t.last_dm))) return 'Wait for a new DM'
  return (
    'Check current DM context · window ends ' +
    date(new Date(Date.parse(t.last_dm) + (t.channel === 'tiktok' ? 2 : 1) * day).toISOString())
  )
}
export default function Recovery({
  ws,
  run,
  open,
}: {
  ws: Workspace
  run: Task
  open: (id: string) => void
}) {
  const [choice, select] = useState<{ account?: string; id: string }>()
  const [scan, setScan] = useState<Scan>()
  const [query, find] = useState('')
  const [filter, show] = useState('review')
  const [selected, pick] = useState<Item>()
  const [note, setNote] = useState('')
  const [outcome, decide] = useState('resolved')
  const connection = ws.connections.find((c) => c.channel === 'instagram')
  const account = usable(connection) ? connection?.account : undefined
  const post = account && choice?.account === account ? choice.id : ''
  const people = new Map(ws.threads.map((t) => [t.id, t]))
  const items = ws.events
    .filter(
      (e) =>
        e.kind !== 'manual' &&
        !['queued', 'sending'].includes(e.status) &&
        (!post || e.media === post) &&
        (filter === 'review'
          ? e.outcome === 'open' && e.status !== 'accepted'
          : filter === 'closed'
            ? e.outcome !== 'open'
            : true) &&
        normalize([e.body, e.reason, e.media, people.get(e.thread)?.label].join(' ')).includes(
          normalize(query),
        ),
    )
    .sort((a, b) => Date.parse(b.occurred) - Date.parse(a.occurred))
  return (
    <div className="stack">
      <HistoryPreview
        key={account}
        account={account}
        post={post}
        select={(id) => {
          select({ account, id })
          setScan(undefined)
        }}
      />
      <h3>Workspace review queue</h3>
      {account && post && (
        <details>
          <summary>Import the first page into the queue</summary>
          <p>
            Save identifiable comments between one hour and 30 days old for team review. This is separate
            from the read-only preview.
          </p>
          <button
            onClick={() =>
              void run(async () => {
                setScan(await api<Scan>('discover', { media: post }))
                show('review')
                find('')
              })
            }
          >
            Import first page
          </button>
          {scan && (
            <small>
              {scan.scanned} scanned · {scan.added} imported · {scan.known} already recorded ·{' '}
              {scan.skipped} outside scope or unavailable. {scan.more ? 'Additional pages exist.' : ''}
            </small>
          )}
        </details>
      )}
      <div className="line wrap">
        <input
          className="grow"
          placeholder="Search request, contact, post ID or reason"
          type="search"
          value={query}
          onChange={(e) => find(e.target.value)}
        />
        <select onChange={(e) => show(e.target.value)} value={filter} aria-label="Review state">
          <option value="review">Needs review</option>
          <option value="closed">Resolved or dismissed</option>
          <option value="all">All completed attempts</option>
        </select>
      </div>
      <div>
        <b>
          {items.length} interactions · {new Set(items.map((e) => e.thread)).size} conversations
        </b>
        <small>
          This queue filters the latest 500 saved workspace events. A preview adds nothing to it. Check
          the native inbox for replies made elsewhere.
        </small>
      </div>
      <section className="panel">
        {items.length === 0 ? (
          <Empty title="No matching cases" icon={<History />}>
            <p>Only captured or imported activity is included.</p>
          </Empty>
        ) : (
          items.map((e) => {
            const t = people.get(e.thread)
            return (
              <div className="ruleRow" key={e.id}>
                {t && <Icon channel={t.channel} />}
                <div className="grow">
                  <small>
                    {t?.label || 'Archived thread'} · {e.kind} · {date(e.occurred)} · {e.status}
                  </small>
                  <p dir="auto" className="excerpt">
                    {e.body || 'Non-text interaction'}
                  </p>
                  <small>
                    {e.reason} · {eligibility(e, t, ws.events)}
                  </small>
                  {e.outcome !== 'open' && (
                    <small>
                      {e.outcome} · {e.review_note}
                    </small>
                  )}
                </div>
                <button
                  onClick={() => {
                    pick(e)
                    setNote(e.review_note || '')
                    decide(e.outcome === 'open' ? 'resolved' : 'open')
                  }}
                >
                  Review
                </button>
              </div>
            )
          })
        )}
      </section>
      {selected && (
        <Dialog title="Review request" onClose={() => pick(undefined)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void run(async () => {
                await api('review', { id: selected.id, outcome, note })
                pick(undefined)
              }, 'Decision recorded. No message sent.')
            }}
          >
            <small>
              {people.get(selected.thread)?.label} · {selected.media ? 'Post ' + selected.media : 'DM'} ·{' '}
              {date(selected.occurred)}
            </small>
            <div className="bubble" dir="auto">
              {selected.body || 'Non-text interaction'}
            </div>
            {selected.reply && (
              <div>
                <small>Recorded reply · {selected.status}</small>
                <div dir="auto" className="bubble sent">
                  {selected.reply}
                </div>
              </div>
            )}
            <p>{eligibility(selected, people.get(selected.thread), ws.events)}</p>
            {people.has(selected.thread) && (
              <button type="button" onClick={() => open(selected.thread)}>
                View {names[people.get(selected.thread)!.channel]} thread in Inbox
              </button>
            )}
            <label>
              Decision
              <select value={outcome} onChange={(e) => decide(e.target.value)}>
                <option value="open">Keep open</option>
                <option value="resolved">Request fulfilled</option>
                <option value="dismissed">No answer needed</option>
              </select>
            </label>
            <label>
              Internal note
              <textarea
                rows={3}
                dir="auto"
                maxLength={500}
                value={note}
                required={outcome !== 'open'}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Record the evidence or next step"
              />
            </label>
            <button className="primary">Save decision</button>
          </form>
        </Dialog>
      )}
    </div>
  )
}
