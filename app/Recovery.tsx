import { useEffect, useState, type ReactNode } from 'react'
import { Check, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { api, date, usable, useBack, why, type Item, type Task, type Workspace } from './shared'
import RecoveryRun, { Bar, forget as forgetRuns, Thumb } from './RecoveryRun'
import { day, isShown, n, OPEN, postsOf, readShare, runsOf, type Post, type Run } from './recoveryData'

// What a check is doing, in one line: on the Recovery page and on top of every other one.
function lineOf(run: Run) {
  const many = postsOf(run.posts.length)
  if (run.phase === 'check')
    return {
      title: 'Checking ' + many,
      note: '',
      pct: (run.posts.reduce((s, b) => s + readShare(b), 0) / run.posts.length) * 100,
    }
  if (run.phase === 'review')
    return { title: 'Checked ' + many, note: 'See who never got an answer. Nothing is sent yet.' }
  if (run.phase === 'send') {
    const paused = !run.posts.some((b) => b.status === 'sending')
    return {
      title: `${paused ? 'Paused at' : 'Sending'} ${n(run.sent)} of ${n(run.planned)}`,
      note: '',
      pct: run.planned ? (run.sent / run.planned) * 100 : 0,
    }
  }
  if (!run.planned) return { title: 'Couldn’t check ' + many, note: 'Nothing was sent.' }
  return {
    title: `Sent ${n(run.sent)} of ${n(run.planned)}`,
    note: run.failed ? `${n(run.failed)} couldn’t be sent.` : '',
  }
}
function RunCard({ run, open }: { run: Run; open: () => void }) {
  const { title, note, pct } = lineOf(run)
  return (
    <button className={'runLine' + (pct === undefined ? ' calm' : '')} onClick={open}>
      <span className="grow">
        <b>{title}</b>
        {note && <small>{note}</small>}
        {pct !== undefined && (
          <span className="progress" aria-hidden="true">
            <i style={{ width: Math.round(pct) + '%' }} />
          </span>
        )}
      </span>
      <span className="go">Open</span>
    </button>
  )
}
// The line on top of the other pages while something runs, waits for the owner or just finished.
export function RunLine({ ws, open }: { ws: Workspace; open: (run: string) => void }) {
  const runs = runsOf(ws.batches ?? []).filter(isShown)
  const run = ['send', 'review', 'check', 'done'].flatMap((p) => runs.filter((r) => r.phase === p))[0]
  return run ? <RunCard run={run} open={() => open(run.id)} /> : null
}

// Messages we meant to send and that did not go out, or that Instagram never confirmed.
const unsent = (events: Item[]) =>
  events
    .filter(
      (e) =>
        e.outcome === 'open' &&
        e.kind !== 'manual' &&
        e.kind !== 'public' &&
        (e.kind !== 'followup' || e.step === 'final') &&
        (e.status === 'failed' || e.status === 'unknown' || (e.status === 'skipped' && !!e.reply)),
    )
    .sort((a, b) => Date.parse(b.occurred) - Date.parse(a.occurred))

// The posts of the last visit, so the grid is there at once while it loads again.
let loaded: Post[] = []
// On sign-out: nothing of one owner is left for the next.
export function forget() {
  loaded = []
  forgetRuns()
}

export default function Recovery({
  ws,
  run,
  refresh,
  start,
  open,
  edit,
}: {
  ws: Workspace
  run: Task
  refresh: () => void
  // The check the line on another page was tapped for.
  start?: string
  open: (thread: string) => void
  edit: (rule?: string) => void
}) {
  const [posts, setPosts] = useState<Post[]>(loaded)
  const [problem, setProblem] = useState('')
  const [loading, setLoading] = useState(true)
  const [view, show] = useState<{ run: string } | 'choose' | 'unsent'>(start ? { run: start } : 'choose')
  const connected = usable(ws.connections.find((c) => c.channel === 'instagram'))
  const load = () => {
    setLoading(true)
    setProblem('')
    api<{ items: Post[] }>('media')
      .then(({ items }) => setPosts((loaded = items)))
      .catch((e) => setProblem(e instanceof Error ? e.message : 'Could not load your posts.'))
      .finally(() => setLoading(false))
  }
  useEffect(() => {
    if (connected) load()
  }, [connected])
  const go = (to: typeof view) => {
    show(to)
    window.scrollTo(0, 0)
  }
  const runs = runsOf(ws.batches ?? [])
  const current = typeof view === 'object' ? runs.find((r) => r.id === view.run) : undefined
  const failed = unsent(ws.events)
  const tools = (
    <button className="icon" aria-label="Refresh" onClick={refresh}>
      <RefreshCw size={18} />
    </button>
  )
  const back = () => go('choose')
  useBack(view !== 'choose', back)
  if (current)
    return (
      <RecoveryRun
        key={current.id}
        ws={ws}
        task={run}
        run={current}
        posts={posts}
        back={back}
        tools={tools}
        edit={edit}
        unsent={() => go('unsent')}
      />
    )
  if (view === 'unsent')
    return (
      <div className="rec">
        <Back to="Recovery" go={back} tools={tools} />
        <div>
          <h2>Couldn’t be sent</h2>
          <p>Check these in Instagram, then clear them.</p>
        </div>
        {!failed.length && <p>Nothing here. Every message went out.</p>}
        <div className="recRows">
          {failed.map((e) => {
            const person = ws.threads.find((t) => t.id === e.thread)
            return (
              <div className="recRow" key={e.id}>
                <button className="recWho" disabled={!person} onClick={() => open(e.thread)}>
                  <b>{person ? '@' + person.label : 'Removed contact'}</b>
                  <small>
                    <bdi>{e.body || 'No text'}</bdi> · {date(e.occurred)}
                  </small>
                  <small>
                    {e.status === 'unknown'
                      ? 'Instagram didn’t confirm. It probably arrived.'
                      : why(e.reason, e.kind) || 'Not sent'}
                  </small>
                </button>
                <button
                  className="text"
                  aria-label={'Clear ' + (person ? '@' + person.label : 'this one')}
                  onClick={() =>
                    void run(async () => {
                      await api('review', { id: e.id, outcome: 'resolved', note: 'Cleared in Recovery' })
                    }, 'Cleared.')
                  }
                >
                  Clear
                </button>
              </div>
            )
          })}
        </div>
      </div>
    )
  return (
    <div className="rec">
      <div className="line spread">
        <div>
          <h1>Recovery</h1>
          <p>Pick a post. We’ll find who never got an answer.</p>
        </div>
        {tools}
      </div>
      {runs.filter(isShown).map((r) => (
        <RunCard key={r.id} run={r} open={() => go({ run: r.id })} />
      ))}
      {failed.length > 0 && (
        <button className="recRow" onClick={() => go('unsent')}>
          <span className="grow">
            <b>Couldn’t be sent</b>
            <small>
              {failed.length === 1
                ? '1 message needs a look'
                : n(failed.length) + ' messages need a look'}
            </small>
          </span>
          <ChevronRight size={20} aria-hidden />
        </button>
      )}
      {!connected ? (
        <p className="recNote">Connect Instagram in Channels to see your posts.</p>
      ) : (
        <Choose
          posts={posts}
          loading={loading}
          problem={problem}
          again={load}
          runs={runs}
          open={(id) => go({ run: id })}
          check={(ids) =>
            void run(async () => {
              const { run: id } = await api<{ run: string }>('run-start', { posts: ids })
              go({ run: id })
            })
          }
        />
      )}
    </div>
  )
}

export function Back({ to, go, tools }: { to: string; go: () => void; tools?: ReactNode }) {
  return (
    <div className="line spread recBack">
      <button className="text" onClick={go}>
        <ChevronLeft size={20} aria-hidden /> {to}
      </button>
      {tools}
    </div>
  )
}

const states: Record<string, string> = { ready: 'Checked', sending: 'Sending', paused: 'Paused' }
function Choose({
  posts,
  loading,
  problem,
  again,
  runs,
  open,
  check,
}: {
  posts: Post[]
  loading: boolean
  problem: string
  again: () => void
  runs: Run[]
  open: (run: string) => void
  check: (ids: string[]) => void
}) {
  const [sort, setSort] = useState<'comments' | 'date'>('comments')
  const [picked, pick] = useState<string[]>([])
  const busy = new Map(
    runs.flatMap((r) => r.posts.filter((b) => OPEN.includes(b.status)).map((b) => [b.media, { r, b }])),
  )
  const list = posts
    .filter((p) => (p.comments ?? 0) > 0 || busy.has(p.id))
    .sort((a, b) =>
      sort === 'comments'
        ? (b.comments ?? 0) - (a.comments ?? 0)
        : Date.parse(b.date) - Date.parse(a.date),
    )
  const chosen = picked.filter((id) => list.some((p) => p.id === id) && !busy.has(id))
  if (problem && !posts.length)
    return (
      <div className="recNote" role="alert">
        <p>{problem}</p>
        <button onClick={again}>Try again</button>
      </div>
    )
  if (!posts.length && loading)
    return (
      <div className="recGrid" role="status" aria-label="Loading your posts">
        {Array.from({ length: 9 }, (_, i) => (
          <span key={i} className="recPhoto wait" />
        ))}
      </div>
    )
  if (!list.length) return <p className="recNote">None of your recent posts has comments yet.</p>
  return (
    <>
      <div className="recSort" role="group" aria-label="Order">
        <button aria-pressed={sort === 'comments'} onClick={() => setSort('comments')}>
          Most comments
        </button>
        <button aria-pressed={sort === 'date'} onClick={() => setSort('date')}>
          Newest
        </button>
      </div>
      <div className="recGrid">
        {list.map((p) => {
          const now = busy.get(p.id)
          const on = chosen.includes(p.id)
          return (
            <button
              key={p.id}
              className="recPost"
              aria-pressed={now ? undefined : on}
              onClick={() =>
                now ? open(now.r.id) : pick(on ? chosen.filter((x) => x !== p.id) : [...chosen, p.id])
              }
            >
              <Thumb src={p.thumbnail}>
                {now ? (
                  <span className="recState">{states[now.b.status] ?? 'Checking'}</span>
                ) : (
                  <span className="recTick" aria-hidden="true">
                    <Check size={14} strokeWidth={3} />
                  </span>
                )}
              </Thumb>
              <b>
                {n(p.comments ?? 0)} <small>{p.comments === 1 ? 'comment' : 'comments'}</small>
              </b>
              <span className="recCap" dir="auto">
                {p.caption || 'No caption'}
              </span>
              <small>{day(p.date)}</small>
            </button>
          )
        })}
      </div>
      {chosen.length > 0 && (
        <Bar>
          <button className="primary" onClick={() => check(chosen)}>
            Check {postsOf(chosen.length)}
          </button>
        </Bar>
      )}
    </>
  )
}
