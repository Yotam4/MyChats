import { useState } from 'react'
import { History, ScanSearch } from 'lucide-react'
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
import CatchUp, { type Post } from './CatchUp'
import CatchUpAll from './CatchUpAll'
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
        other.kind !== 'public' &&
        !(other.kind === 'comment' && other.action === 'public') &&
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
  leave,
}: {
  ws: Workspace
  run: Task
  open: (id: string) => void
  leave: () => void
}) {
  const [posts, setPosts] = useState<Post[]>([])
  const [post, select] = useState('')
  const [scan, setScan] = useState<Scan>()
  const [query, find] = useState('')
  const [filter, show] = useState('review')
  const [selected, pick] = useState<Item>()
  const [note, setNote] = useState('')
  const [outcome, decide] = useState('resolved')
  const connected = usable(ws.connections.find((c) => c.channel === 'instagram'))
  const people = new Map(ws.threads.map((t) => [t.id, t]))
  const items = ws.events
    .filter(
      (e) =>
        // Follow-ups are never answered by hand: one that did not go out is simply not sent.
        // But a reminder that became the link and may not have gone out, or failed, needs a look.
        e.kind !== 'manual' &&
        e.kind !== 'public' &&
        (e.kind !== 'followup' || (e.step === 'final' && ['unknown', 'failed'].includes(e.status))) &&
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
  const loadPosts = () =>
    void run(async () => {
      const { items } = await api<{ items: Post[] }>('media')
      setPosts(items)
      if (!items.length) throw Error('No recent posts are visible to this account.')
    })
  return (
    <div className="stack">
      {connected && ws.batches && (
        <CatchUpAll ws={ws} run={run} posts={posts} loadPosts={loadPosts} leave={leave} />
      )}
      {connected && ws.batches && <CatchUp ws={ws} run={run} posts={posts} loadPosts={loadPosts} />}
      {/* The server before catch-up: keep the read-only import. */}
      {!ws.batches && (
        <section className="panel connect">
          <h3>Instagram comment history</h3>
          <p>
            Scan up to 100 comments from one recent post. Import identifiable requests between one hour
            and 30 days old for review. This never sends messages or extends a reply window.
          </p>
          {!connected ? (
            <small>Connect Instagram first to access post history.</small>
          ) : (
            <div className="line wrap">
              <button onClick={loadPosts}>Load posts</button>
              {posts.length > 0 && (
                <>
                  <select
                    className="grow"
                    aria-label="Post or Reel"
                    value={post}
                    onChange={(e) => {
                      select(e.target.value)
                      setScan(undefined)
                    }}
                  >
                    <option value="">All captured interactions</option>
                    {posts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.date?.slice(0, 10)} · {p.caption || p.id}
                      </option>
                    ))}
                  </select>
                  <button
                    className="primary"
                    disabled={!post}
                    onClick={() =>
                      void run(async () => {
                        setScan(undefined)
                        const result = await api<Scan>('discover', { media: post })
                        setScan(result)
                        show('review')
                        find('')
                      })
                    }
                  >
                    <ScanSearch size={17} /> Scan comments
                  </button>
                </>
              )}
            </div>
          )}
          {scan && (
            <p>
              {scan.scanned} scanned · {scan.added} imported · {scan.known} already recorded ·{' '}
              {scan.skipped} outside scope or unavailable.{' '}
              {scan.more ? 'Additional pages exist. Only the first page was scanned.' : ''}
            </p>
          )}
        </section>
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
          Latest 500 workspace events. Replies made elsewhere may be missing. Check the native inbox
          before following up.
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
