import { usePost } from './Posts'
import { usePage } from './Paging'
import type { Place, Visit } from './navigation'
import { useEffect, useState } from 'react'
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
import { day, windowOpen } from '../supabase/functions/mychats/engine'
type Scan = { scanned: number; added: number; skipped: number; known: number; more: boolean }

function eligibility(event: Item, t: Thread | undefined, events: Item[]) {
  if (!t) return 'Review thread in the provider inbox'
  if (t.stopped) return 'Opted out'
  if (event.status === 'unknown') return 'Uncertain send · reconcile with provider'
  if (event.status === 'accepted') return 'Provider accepted · verify fulfillment'
  if (
    event.related ||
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
  place,
  visit,
}: {
  place: Place
  visit: Visit
  ws: Workspace
  run: Task
  open: (id: string) => void
}) {
  const [choice, select] = useState<{ account?: string; id: string }>()
  const [scan, setScan] = useState<Scan>()
  const [query, find] = useState('')
  const [filter, show] = useState('review')
  const [selected, pick] = useState<Item & { contact: Thread }>()
  const [issue, warn] = useState('')
  const id = place.kind === 'case' ? place.id : undefined
  const close = () => {
    pick(undefined)
    visit({ kind: 'list' }, true)
  }
  const [note, setNote] = useState('')
  const [outcome, decide] = useState('resolved')
  const connection = ws.connections.find((c) => c.channel === 'instagram')
  const account = usable(connection) ? connection?.account : undefined
  const ref = place.kind === 'history' ? place.id : undefined
  const { item: pinned, error } = usePost(ref, true, account ? connection?.scope : undefined)
  const post = ref ? (pinned?.id ?? '') : account && choice?.account === account ? choice.id : ''
  const { data, controls, loading } = usePage(ws, 'Recovery', {
    query,
    media: post,
    state: filter === 'review' ? undefined : filter,
  })
  const people = new Map(data.threads.map((t) => [t.id, t]))
  const items = data.events
  useEffect(() => {
    warn('')
    pick(undefined)
    if (!id) return
    const c = new AbortController()
    api<Item & { contact: Thread }>('case', { id }, c.signal)
      .then((item) => {
        if (c.signal.aborted) return
        pick(item)
        setNote(item.review_note || '')
        decide(item.outcome === 'open' ? 'resolved' : 'open')
      })
      .catch((e) => {
        if (!c.signal.aborted) warn(e.message)
      })
    return () => c.abort()
  }, [id, ws.connections.map((x) => x.scope).join()])
  if (ref && !pinned)
    return error ?? <p role="status">{account ? 'Loading…' : 'Connect Instagram to check this post.'}</p>
  if (selected) people.set(selected.thread, selected.contact)
  return (
    <div className="stack">
      <HistoryPreview
        key={(account ?? '') + (ref ?? '')}
        pinned={pinned ? { ...pinned, owned: true } : undefined}
        account={account}
        post={post}
        select={(id) => {
          select({ account, id })
          setScan(undefined)
        }}
      />
      <h3>Workspace review queue</h3>
      {account && post && !ref && (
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
          maxLength={120}
          aria-label="Search recovery cases"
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
          Filters search all retained cases. Counts cover this page. A preview adds nothing. Check the
          native inbox for replies made elsewhere.
        </small>
      </div>
      <section className="panel">
        {loading ? null : items.length === 0 ? (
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
                  {e.outcome !== 'open' && <small>{e.outcome}</small>}
                </div>
                <button onClick={() => visit({ kind: 'case', id: e.id })}>Review</button>
              </div>
            )
          })
        )}
      </section>
      {controls}
      {issue && <p role="alert">{issue}</p>}
      {selected && (
        <Dialog title="Review request" onClose={close}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void run(async () => {
                await api('review', { id: selected.id, outcome, note })
                close()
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
                  {selected.unlock_button && (
                    <div className="sentWebsite">
                      <bdi>{selected.unlock_button.title}</bdi>
                      <div dir="ltr">{selected.unlock_button.url}</div>
                    </div>
                  )}
                </div>
              </div>
            )}
            <p>{eligibility(selected, selected.contact, [])}</p>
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
