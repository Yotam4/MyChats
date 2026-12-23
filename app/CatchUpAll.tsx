import { useEffect, useState } from 'react'
import { MessageCircleReply } from 'lucide-react'
import { api, type Batch, type Task, type Workspace } from './shared'
import { SavedReplies } from './SavedReplies'
import { choose, publicOnly, type Rule } from '../supabase/functions/mychats/engine'
import type { Post } from './CatchUp'

// Catch up on everything: one run checks every post an automation covers, a few at a time on
// the server, then one review sends them together. The app only shows progress.
type Group = 'send' | 'public' | 'answered' | 'publicly' | 'out' | 'nomatch' | 'repeat' | 'before'
type Sample = { label: string; body: string; occurred: string; note: string }
type Preview = { status: string; groups: Partial<Record<Group, { count: number; sample: Sample[] }>> }
type Ws = Workspace['rules'][number]

const OPEN = ['waiting', 'scanning', 'checking', 'ready', 'sending', 'paused']
const READING = ['waiting', 'scanning', 'checking']
const n = (x: number) => x.toLocaleString('en-US')
const postsOf = (x: number) => n(x) + (x === 1 ? ' post' : ' posts')
const replies = (x: number) => n(x) + (x === 1 ? ' reply' : ' replies')
const PRIVATE_PER_HOUR = 700
const PUBLIC_PER_HOUR = 750
const RANGES = [7, 30, 90]
const SEEN = 'mychats.run-seen'
const DEFAULT_TEXT = 'Sorry we missed you! DM us “{word}” and we’ll send it right away'

// The automation a post's comments get a DM from (one that only replies publicly takes no part): one made for that post first, then one for any post,
// in the order the live engine picks between them.
export function coverFor(rules: Ws[], media: string) {
  const live = rules.filter(
    (r) => r.enabled && r.trigger === 'comment' && r.channel === 'instagram' && !publicOnly(r),
  )
  const order = (list: Ws[]) =>
    list.sort(
      (a, b) =>
        Number(a.mode === 'any') - Number(b.mode === 'any') ||
        b.priority - a.priority ||
        String(a.id).localeCompare(String(b.id)),
    )[0]
  return order(live.filter((r) => r.media === media)) ?? order(live.filter((r) => !r.media))
}
// Every automation that can answer a post's comments: each comment gets the one the live
// engine would pick for it, so a post can use more than one.
export function namesFor(rules: Ws[], media: string) {
  return rules
    .filter(
      (r) =>
        r.enabled &&
        r.trigger === 'comment' &&
        r.channel === 'instagram' &&
        !publicOnly(r) &&
        (r.media === media || !r.media),
    )
    .sort((a, b) => Number(!!b.media) - Number(!!a.media))
    .map((r) => r.name)
    .join(', ')
}
const wordOf = (rule?: Rule) => rule?.keywords[0] ?? 'link'
function duration(hours: number) {
  const minutes = Math.ceil(hours * 60)
  if (minutes <= 5) return 'a few minutes'
  if (minutes < 90) return minutes + ' minutes'
  return Math.round(hours * 10) / 10 + ' hours'
}
const day = (s: string | null) =>
  s ? new Date(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : ''
const sentOf = (b: Batch) => (b.counts['accepted:private'] ?? 0) + (b.counts['accepted:public'] ?? 0)
const tally = (b: Batch, ...keys: string[]) =>
  Object.entries(b.counts).reduce(
    (sum, [k, v]) => (keys.some((key) => k === key || k.startsWith(key + ':')) ? sum + v : sum),
    0,
  )
// Replies of a post that are sent, waiting or ended in a failure.
const plannedOf = (b: Batch) =>
  sentOf(b) + tally(b, 'queued', 'sending', 'failed', 'unknown', 'cancelled')
// Replies that were waiting when the owner cancelled.
const unsentOf = (b: Batch) => tally(b, 'cancelled')
// How far one post is through reading: comments are half, DM history the other half.
function readShare(b: Batch) {
  if (b.status === 'waiting') return 0
  if (b.status === 'scanning') return b.total ? Math.min(0.5, (b.scanned / b.total) * 0.5) : 0.1
  if (b.status === 'checking') return 0.5 + (b.people ? (b.checked / b.people) * 0.5 : 0)
  return 1
}

// The latest run and its posts, in the order they were chosen.
export function latestRun(batches: Batch[]) {
  const id = batches.find((b) => b.run)?.run
  if (!id) return undefined
  const posts = batches.filter((b) => b.run === id).reverse()
  const open = posts.some((b) => OPEN.includes(b.status))
  const sending = posts.some((b) => b.status === 'sending' || b.status === 'paused')
  const reading = posts.some((b) => READING.includes(b.status))
  const phase: 'check' | 'review' | 'send' | 'done' = !open
    ? 'done'
    : sending
      ? 'send'
      : reading
        ? 'check'
        : 'review'
  return { id, posts, phase }
}
const seen = () => localStorage.getItem(SEEN)

// The line on top of the other pages while a run is open, or just finished.
export function RunLine({ ws, open }: { ws: Workspace; open: () => void }) {
  const run = latestRun(ws.batches ?? [])
  if (!run || (run.phase === 'done' && seen() === run.id)) return null
  const live = run.posts.filter((b) => b.status !== 'cancelled' || plannedOf(b) > 0)
  let title: string
  let note = ''
  let pct: number | null = null
  if (run.phase === 'check') {
    const done = run.posts.filter((b) => !READING.includes(b.status)).length
    title = `Catch up: checking ${done} of ${postsOf(run.posts.length)}`
    pct = (run.posts.reduce((s, b) => s + readShare(b), 0) / run.posts.length) * 100
  } else if (run.phase === 'review') {
    const ready = run.posts.filter((b) => b.status === 'ready').length
    title = 'Catch up is ready to review'
    note = `${ready} ${ready === 1 ? 'post' : 'posts'} checked. Nothing sent yet.`
  } else if (run.phase === 'send') {
    const sent = live.reduce((s, b) => s + sentOf(b), 0)
    const all = live.reduce((s, b) => s + plannedOf(b), 0)
    const paused = run.posts.some((b) => b.status === 'paused')
    title = `Catch up: ${paused ? 'paused at' : 'sending'} ${n(sent)} of ${n(all)}`
    pct = all ? (sent / all) * 100 : 0
  } else {
    const sent = live.reduce((s, b) => s + sentOf(b), 0)
    const unsent = live.reduce((s, b) => s + unsentOf(b), 0)
    title = unsent ? 'Catch up is cancelled' : sent ? 'Catch up is done' : 'Catch up stopped'
    note = sent || unsent ? `${replies(sent)} sent.` : 'Nothing was sent.'
  }
  const calm = run.phase === 'review' || run.phase === 'done'
  return (
    <button className={'runLine' + (calm ? ' calm' : '')} onClick={open}>
      <span className="dot" aria-hidden="true" />
      <span className="grow">
        <b>{title}</b>
        {note && <small>{note}</small>}
        {pct !== null && (
          <span className="progress" aria-hidden="true">
            <i style={{ width: Math.round(pct) + '%' }} />
          </span>
        )}
      </span>
      <span className="go">{run.phase === 'review' ? 'Review' : 'Open'}</span>
    </button>
  )
}

function Steps({ at }: { at: number }) {
  return (
    <ol className="steps" aria-label="Catch-up steps">
      {['Choose posts', 'Check', 'Review', 'Send'].map((label, i) => (
        <li
          key={label}
          className={i === at ? 'now' : i < at ? 'past' : ''}
          aria-current={i === at ? 'step' : undefined}
        >
          {i + 1} · {label}
        </li>
      ))}
    </ol>
  )
}
function Bar({ pct, label }: { pct: number; label: string }) {
  const value = Math.max(0, Math.min(100, Math.round(pct)))
  return (
    <div
      className="progress"
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <i style={{ width: value + '%' }} />
    </div>
  )
}
function PostLine({
  caption,
  meta,
  state,
  tone = '',
  thumb,
}: {
  caption: string
  meta: string
  state?: string
  tone?: string
  thumb?: string
}) {
  return (
    <div className="runPost">
      {thumb ? <img src={thumb} alt="" /> : <span className="thumb" aria-hidden="true" />}
      <span className="cap">
        <b dir="auto">{caption || 'Post without a caption'}</b>
        <small>{meta}</small>
      </span>
      {state && <span className={'state ' + tone}>{state}</span>}
    </div>
  )
}

export default function CatchUpAll({
  ws,
  run,
  posts,
  loadPosts,
  leave,
}: {
  ws: Workspace
  run: Task
  posts: Post[]
  loadPosts: () => void
  leave: () => void
}) {
  const batches = ws.batches ?? []
  const current = latestRun(batches)
  const [hidden, hide] = useState(seen())
  const thumbs = new Map(posts.map((p) => [p.id, p.thumbnail]))
  const dismiss = (id: string) => {
    localStorage.setItem(SEEN, id)
    hide(id)
  }
  const control = (action: string, message: string) =>
    void run(async () => {
      await api(action, { run: current!.id })
      // A cancelled run has nothing left to watch: no line on the other pages.
      if (action === 'run-cancel') dismiss(current!.id)
    }, message)
  const body =
    !current || (current.phase === 'done' && hidden === current.id) ? (
      <Start ws={ws} run={run} posts={posts} loadPosts={loadPosts} />
    ) : current.phase === 'check' ? (
      <Checking posts={current.posts} thumbs={thumbs} control={control} leave={leave} />
    ) : current.phase === 'review' ? (
      <Review
        ws={ws}
        run={run}
        id={current.id}
        posts={current.posts}
        thumbs={thumbs}
        control={control}
      />
    ) : (
      <Sending
        posts={current.posts}
        thumbs={thumbs}
        control={control}
        leave={leave}
        close={current.phase === 'done' ? () => dismiss(current.id) : undefined}
      />
    )
  return (
    <section className="panel connect catchUp" aria-labelledby="catch-all">
      <h3 id="catch-all">Catch up on everything</h3>
      <p>
        Answer comments that were missed on every post an automation covers. Nothing is sent until you
        confirm.
      </p>
      {body}
    </section>
  )
}

function Start({
  ws,
  run,
  posts,
  loadPosts,
}: {
  ws: Workspace
  run: Task
  posts: Post[]
  loadPosts: () => void
}) {
  const [range, setRange] = useState(30)
  if (!posts.length)
    return (
      <div className="line wrap">
        <button className="primary" onClick={loadPosts}>
          Find posts with comments
        </button>
        <small>Reads your 50 most recent posts and Reels. Sends nothing.</small>
      </div>
    )
  const from = Date.now() - range * 86400000
  const recent = posts.filter((p) => (p.comments ?? 0) > 0 && Date.parse(p.date) >= from)
  const busy = new Set((ws.batches ?? []).filter((b) => OPEN.includes(b.status)).map((b) => b.media))
  const covered = recent.filter((p) => !busy.has(p.id) && coverFor(ws.rules, p.id))
  const uncovered = recent.filter((p) => !busy.has(p.id) && !coverFor(ws.rules, p.id))
  const open = recent.filter((p) => busy.has(p.id))
  const comments = covered.reduce((s, p) => s + (p.comments ?? 0), 0)
  return (
    <div className="stack">
      <Steps at={0} />
      <label className="line wrap">
        Posts from
        <select value={range} onChange={(e) => setRange(Number(e.target.value))}>
          {RANGES.map((d) => (
            <option key={d} value={d}>
              the last {d} days
            </option>
          ))}
        </select>
      </label>
      <dl className="tallies">
        <div>
          <dt>Posts with comments</dt>
          <dd>{n(recent.length)}</dd>
        </div>
        <div>
          <dt>Covered by an automation</dt>
          <dd>{n(covered.length)}</dd>
        </div>
        <div>
          <dt>Comments to check</dt>
          <dd>{n(comments)}</dd>
        </div>
      </dl>
      {covered.length > 0 && (
        <div className="runPosts">
          {covered.map((p) => (
            <PostLine
              key={p.id}
              caption={p.caption}
              thumb={p.thumbnail}
              meta={`${day(p.date)} · ${n(p.comments ?? 0)} comments · ${namesFor(ws.rules, p.id)}`}
            />
          ))}
        </div>
      )}
      {uncovered.length > 0 && (
        <div className="runWarn">
          <b>
            {uncovered.length === 1
              ? '1 post has no automation, so it’s left out'
              : `${uncovered.length} posts have no automation, so they’re left out`}
          </b>
          <ul>
            {uncovered.map((p) => (
              <li key={p.id}>
                <bdi>{p.caption || 'Post without a caption'}</bdi> ({day(p.date)})
              </li>
            ))}
          </ul>
          <span>Add an automation for a post, then run this again to include it.</span>
        </div>
      )}
      {open.length > 0 && (
        <small>
          {open.length === 1 ? '1 post already has' : open.length + ' posts already have'} its own
          catch-up open below, so it’s left out.
        </small>
      )}
      <small>
        Each comment gets the automation a live comment would get: one made for that post first, then one
        for any post. Comments older than 7 days can only get a public reply (Instagram’s rule).
      </small>
      <div className="line wrap">
        <button
          className="primary"
          disabled={!covered.length}
          onClick={() =>
            void run(
              async () => {
                await api('run-start', { posts: covered.map((p) => p.id) })
              },
              'Checking ' + postsOf(covered.length) + '. You can close the app, it keeps going.',
            )
          }
        >
          <MessageCircleReply size={17} />
          {covered.length === 1 ? 'Check 1 post' : `Check ${covered.length} posts`}
        </button>
        <small>Reads comments and DM history. Sends nothing.</small>
      </div>
    </div>
  )
}

function Checking({
  posts,
  thumbs,
  control,
  leave,
}: {
  posts: Batch[]
  thumbs: Map<string, string | undefined>
  control: (action: string, message: string) => void
  leave: () => void
}) {
  const done = posts.filter((b) => !READING.includes(b.status)).length
  const pct = (posts.reduce((s, b) => s + readShare(b), 0) / posts.length) * 100
  const state = (b: Batch): [string, string] =>
    b.status === 'waiting'
      ? ['Waiting', 'wait']
      : b.status === 'scanning'
        ? ['Reading comments…', 'now']
        : b.status === 'checking'
          ? [`Checking ${n(b.checked)} of ${n(b.people)}`, 'now']
          : b.status === 'failed'
            ? ['Stopped', 'bad']
            : b.status === 'cancelled'
              ? ['Cancelled', 'wait']
              : ['Checked', 'done']
  return (
    <div className="stack">
      <Steps at={1} />
      <div className="line spread">
        <b>Checking who still needs a reply</b>
        <small>
          {done} of {postsOf(posts.length)}
        </small>
      </div>
      <Bar pct={pct} label="Posts checked" />
      <div className="runPosts">
        {posts.map((b) => {
          const [label, tone] = state(b)
          return (
            <PostLine
              key={b.id}
              caption={b.caption}
              thumb={thumbs.get(b.media)}
              meta={
                b.status === 'failed'
                  ? b.issue || 'Instagram refused the request.'
                  : `${day(b.posted)} · ${n(Math.max(b.total, b.scanned))} comments`
              }
              state={label}
              tone={tone}
            />
          )
        })}
      </div>
      <small>
        A few posts at a time. It runs on the server, so you can close the app: the top of every page
        shows how far it got.
      </small>
      <div className="line wrap">
        <button className="primary" onClick={leave}>
          Close, it keeps going
        </button>
        <button
          className="danger"
          onClick={() => control('run-cancel', 'Catch-up cancelled. Nothing was sent.')}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

function Review({
  ws,
  run,
  id,
  posts,
  thumbs,
  control,
}: {
  ws: Workspace
  run: Task
  id: string
  posts: Batch[]
  thumbs: Map<string, string | undefined>
  control: (action: string, message: string) => void
}) {
  const ready = posts.filter((b) => b.status === 'ready')
  const failed = posts.filter((b) => b.status === 'failed')
  const [dropped, setDropped] = useState<Set<string>>(new Set())
  const [publicOn, setPublic] = useState(true)
  const [text, setText] = useState(DEFAULT_TEXT)
  const [previews, setPreviews] = useState<Record<string, Preview>>()
  const [problem, setProblem] = useState('')
  const rules = new Map(ready.map((b) => [b.id, coverFor(ws.rules, b.media)]))
  // A post whose automation was switched off or deleted since the check is left out.
  const usable = ready.filter((b) => rules.get(b.id))
  const lost = ready.filter((b) => !rules.get(b.id))
  const textFor = (b: Batch) => text.trim().replaceAll('{word}', wordOf(rules.get(b.id)))
  const writing = publicOn && !text.trim()
  const tooLong = publicOn ? usable.find((b) => textFor(b).length > 300) : undefined
  const itemFor = (b: Batch) => ({
    id: b.id,
    public_enabled: publicOn && !writing,
    public_texts: publicOn && !writing ? [textFor(b)] : [],
  })
  const items = usable.map(itemFor)
  // The text never changes who gets what: typing doesn't check every post again. Dropped
  // posts, automation edits and the clock (comments turn 7 days old) do.
  const rulesSeen = ws.rules.map((r) => r.id + (r.revision ?? '') + r.enabled).join()
  const key = JSON.stringify([
    usable.map((b) => b.id),
    [...dropped].sort(),
    publicOn,
    rulesSeen,
    Math.floor(Date.now() / 600000),
  ])
  useEffect(() => {
    if (!items.length) return
    let live = true
    const timer = setTimeout(() => {
      api<{ previews: Record<string, Preview> }>('run-preview', {
        run: id,
        items: usable.map((b) => ({ id: b.id, public_enabled: publicOn, public_texts: [] })),
        dropped: usable.filter((b) => dropped.has(b.id)).map((b) => b.id),
      })
        .then((p) => live && (setPreviews(p.previews), setProblem('')))
        .catch((e) => live && setProblem(e instanceof Error ? e.message : 'Preview failed.'))
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [key])
  const count = (b: Batch, g: Group) => previews?.[b.id]?.groups[g]?.count ?? 0
  const all = (b: Batch) =>
    Object.values(previews?.[b.id]?.groups ?? {}).reduce((s, g) => s + (g?.count ?? 0), 0)
  const kept = usable.filter((b) => !dropped.has(b.id))
  const sum = (list: Batch[], f: (b: Batch) => number) => list.reduce((s, b) => s + f(b), 0)
  const dm = sum(kept, (b) => count(b, 'send'))
  const pub = publicOn ? sum(kept, (b) => count(b, 'public')) : 0
  const answered = sum(kept, (b) => count(b, 'answered') + count(b, 'publicly'))
  const skipped = sum(kept, all) - dm - pub - answered
  const total = dm + pub
  const hours = Math.max(dm / PRIVATE_PER_HOUR, pub / PUBLIC_PER_HOUR)
  const unreadable = sum(kept, (b) => (b.dm_check === 'ok' ? b.unreadable : 0))
  const blind = kept.filter((b) => b.dm_check === 'unavailable').length
  // Words the public replies ask people to DM, checked against the live DM automations.
  const dmRules = ws.rules.filter((r) => r.trigger === 'dm' && r.channel === 'instagram')
  const asked =
    publicOn && text.includes('{word}') ? [...new Set(kept.map((b) => wordOf(rules.get(b.id))))] : []
  const unanswered = asked.filter(
    (word) =>
      !choose(dmRules, {
        channel: 'instagram',
        account: '',
        person: '',
        destination: '',
        label: '',
        kind: 'dm',
        external: '',
        media: '',
        body: word,
        time: Date.now(),
      }),
  )
  const example = usable[0]
  return (
    <div className="stack">
      <Steps at={2} />
      <p className="runReady">
        <b>Checked.</b> Nothing is sent until you tap Send. It waits here until you send or cancel it.
      </p>
      <dl className="tallies">
        <div className="go">
          <dt>Get a DM</dt>
          <dd>{previews ? n(dm) : '…'}</dd>
        </div>
        <div className="pub">
          <dt>Get a public reply</dt>
          <dd>{previews ? n(pub) : '…'}</dd>
        </div>
        <div>
          <dt>Already answered</dt>
          <dd>{previews ? n(answered) : '…'}</dd>
        </div>
        <div>
          <dt>Skipped</dt>
          <dd>{previews ? n(skipped) : '…'}</dd>
        </div>
      </dl>
      {problem && <p className="error">{problem}</p>}
      {unreadable > 0 && (
        <small>{n(unreadable)} people’s DM history couldn’t be read. They count as not answered.</small>
      )}
      {blind > 0 && (
        <small>
          Instagram would not show DM history, so “already answered” only covers MyChats and public
          replies under the comments.
        </small>
      )}
      <div className="runPosts">
        {usable.map((b) => {
          const on = !dropped.has(b.id)
          const groups = previews?.[b.id]?.groups ?? {}
          const samples = (Object.keys(groups) as Group[])
            .filter((g) => publicOn || g !== 'public')
            .flatMap((g) => groups[g]!.sample.slice(0, 2))
            .slice(0, 6)
          const none = all(b) - count(b, 'send') - (publicOn ? count(b, 'public') : 0)
          return (
            <div key={b.id} className={'runPost review' + (on ? '' : ' off')}>
              <label className="pick">
                <input
                  type="checkbox"
                  checked={on}
                  aria-label={'Include ' + (b.caption || 'post from ' + day(b.posted))}
                  onChange={() => {
                    const next = new Set(dropped)
                    if (on) next.add(b.id)
                    else next.delete(b.id)
                    setDropped(next)
                  }}
                />
              </label>
              {thumbs.get(b.media) ? (
                <img src={thumbs.get(b.media)} alt="" />
              ) : (
                <span className="thumb" aria-hidden="true" />
              )}
              <span className="cap">
                <b dir="auto">{b.caption || 'Post without a caption'}</b>
                <small>
                  {day(b.posted)} · {namesFor(ws.rules, b.media)}
                </small>
                {samples.length > 0 && (
                  <details>
                    <summary>Who and why</summary>
                    <ul className="samples">
                      {samples.map((s, i) => (
                        <li key={i}>
                          <span>
                            <b>@{s.label}</b> <bdi>{s.body}</bdi>
                          </span>
                          <small>{s.note}</small>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </span>
              <span className="nums">
                {count(b, 'send') > 0 && <span className="go">{n(count(b, 'send'))} DM</span>}
                {publicOn && count(b, 'public') > 0 && (
                  <span className="pub">{n(count(b, 'public'))} public</span>
                )}
                <span>{previews ? n(none) + ' no reply' : '…'}</span>
              </span>
            </div>
          )
        })}
      </div>
      {(failed.length > 0 || lost.length > 0) && (
        <div className="runWarn">
          <b>Left out</b>
          <ul>
            {failed.map((b) => (
              <li key={b.id}>
                <bdi>{b.caption || 'Post without a caption'}</bdi>: couldn’t be checked.{' '}
                {b.issue || 'Instagram refused the request.'}
              </li>
            ))}
            {lost.map((b) => (
              <li key={b.id}>
                <bdi>{b.caption || 'Post without a caption'}</bdi>: its automation is off now.
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="panel settings">
        <div className="line spread">
          <div>
            <b>Public reply for comments older than 7 days</b>
            <p>
              Instagram only allows a DM within 7 days of a comment. Older ones can get a public reply.
            </p>
          </div>
          <button
            className="switch"
            role="switch"
            aria-checked={publicOn}
            aria-label="Public reply for comments older than 7 days"
            onClick={() => setPublic(!publicOn)}
          >
            <i />
          </button>
        </div>
        {publicOn && (
          <div className="stack">
            <textarea
              rows={2}
              dir="auto"
              maxLength={300}
              aria-label="Public reply text"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <small>
              <code>{'{word}'}</code> becomes each post’s first keyword.
              {example && (
                <>
                  {' '}
                  On the first post: <bdi>{textFor(example)}</bdi>
                </>
              )}
            </small>
            <SavedReplies texts={[text]} set={([t]) => setText(t)} fits={(t) => t.length <= 300} word />
            {writing && pub > 0 && <p className="error">Write the public reply, or turn it off.</p>}
            {tooLong && (
              <p className="error">
                With “{wordOf(rules.get(tooLong.id))}” the reply is over 300 characters. Shorten it.
              </p>
            )}
            {unanswered.map((word) => (
              <p className="note" key={word}>
                No live DM automation answers “{word}”. People who send it won’t get an automatic reply.
                Create one in Automations first.
              </p>
            ))}
          </div>
        )}
      </div>
      <div className="callout">
        <div>
          <strong>
            {replies(total)} on {kept.length} {kept.length === 1 ? 'post' : 'posts'}
          </strong>
          <p>About {duration(hours)}. Live replies always go first.</p>
        </div>
        <div className="line wrap">
          <button
            className="danger"
            onClick={() => control('run-cancel', 'Catch-up cancelled. Nothing was sent.')}
          >
            Cancel
          </button>
          <button
            className="primary"
            disabled={!previews || !total || (writing && pub > 0) || !!tooLong}
            onClick={() =>
              void run(async () => {
                const sending = items.filter((i) => !dropped.has(i.id))
                await api('run-confirm', {
                  run: id,
                  items: sending,
                  // Every other open post is dropped on purpose, so the server can tell.
                  dropped: posts
                    .filter((b) => OPEN.includes(b.status) && !sending.some((i) => i.id === b.id))
                    .map((b) => b.id),
                })
              }, 'Sending. You can close the app, it keeps going.')
            }
          >
            Send {replies(total)}
          </button>
        </div>
      </div>
    </div>
  )
}

function Sending({
  posts,
  thumbs,
  control,
  leave,
  close,
}: {
  posts: Batch[]
  thumbs: Map<string, string | undefined>
  control: (action: string, message: string) => void
  leave: () => void
  close?: () => void
}) {
  const live = posts.filter((b) => plannedOf(b) > 0)
  const sent = live.reduce((s, b) => s + sentOf(b), 0)
  const all = live.reduce((s, b) => s + plannedOf(b), 0)
  const failed = live.reduce((s, b) => s + tally(b, 'failed', 'unknown'), 0)
  const paused = posts.some((b) => b.status === 'paused')
  const sending = posts.some((b) => b.status === 'sending')
  const unsent = live.reduce((s, b) => s + unsentOf(b), 0)
  const stopped = posts.every((b) => b.status === 'failed' || b.status === 'cancelled')
  const left = (action: string) =>
    live.reduce(
      (s, b) => s + (b.counts['queued:' + action] ?? 0) + (b.counts['sending:' + action] ?? 0),
      0,
    )
  const hours = Math.max(left('private') / PRIVATE_PER_HOUR, left('public') / PUBLIC_PER_HOUR)
  const title = close
    ? !all
      ? stopped && posts.some((b) => b.status === 'failed')
        ? 'Couldn’t check these posts. Nothing was sent.'
        : 'Cancelled. Nothing was sent.'
      : unsent
        ? `Cancelled: ${n(sent)} sent, ${n(unsent)} not sent`
        : failed
          ? `Finished: ${n(sent)} sent, ${n(failed)} need a look`
          : sent === 1
            ? 'The reply is sent'
            : `All ${n(sent)} replies sent`
    : paused && !sending
      ? `Paused at ${n(sent)} of ${n(all)}`
      : `Sending ${n(sent)} of ${n(all)}`
  return (
    <div className="stack">
      <Steps at={3} />
      <div className="line spread">
        <b>{title}</b>
        {!close && (
          <small>
            {paused && !sending ? 'Nothing sends while paused' : 'About ' + duration(hours) + ' left'}
          </small>
        )}
      </div>
      <Bar pct={all ? (sent / all) * 100 : 100} label="Replies sent" />
      <div className="runPosts">
        {live.map((b) => {
          const mine = plannedOf(b)
          const done = sentOf(b)
          return (
            <PostLine
              key={b.id}
              caption={b.caption}
              thumb={thumbs.get(b.media)}
              meta={`${n(done)} of ${n(mine)} sent`}
              state={
                b.status === 'paused'
                  ? 'Paused'
                  : b.status === 'sending'
                    ? 'Sending'
                    : b.status === 'cancelled'
                      ? 'Cancelled'
                      : 'Done'
              }
              tone={b.status === 'sending' ? 'now' : b.status === 'done' ? 'done' : 'wait'}
            />
          )
        })}
      </div>
      {failed > 0 && <small>Failed or unsure replies are in Needs review below.</small>}
      {!close ? (
        <>
          <small>
            DMs first, oldest comment first. Catch-up uses at most {PRIVATE_PER_HOUR} DMs and{' '}
            {PUBLIC_PER_HOUR} public replies an hour, and live replies always go first. Paused private
            replies still expire 7 days after the comment.
          </small>
          <div className="line wrap">
            <button className="primary" onClick={leave}>
              Close, it keeps going
            </button>
            <button
              onClick={() =>
                paused && !sending
                  ? control('run-resume', 'Sending again.')
                  : control('run-pause', 'Paused.')
              }
            >
              {paused && !sending ? 'Resume' : 'Pause all'}
            </button>
            <button
              className="danger"
              onClick={() => control('run-cancel', 'Cancelled. The rest is skipped.')}
            >
              Cancel the rest
            </button>
          </div>
        </>
      ) : (
        <div className="line wrap">
          <button className="primary" onClick={close}>
            Start a new catch-up
          </button>
        </div>
      )}
    </div>
  )
}
