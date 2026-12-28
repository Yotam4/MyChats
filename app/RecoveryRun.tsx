import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, CircleCheck } from 'lucide-react'
import { api, Dialog, useBack, type Batch, type Task, type Workspace } from './shared'
import { Back } from './Recovery'
import { Chips } from './Chips'
import { SavedReplies } from './SavedReplies'
import { Switch } from './Steps'
import { matches, type Rule } from '../supabase/functions/mychats/engine'
import {
  day,
  dismiss,
  duration,
  drawn,
  firstText,
  fits,
  itemFor,
  keep,
  ownHere,
  minutesLeft,
  n,
  people,
  planFor,
  postsOf,
  readShare,
  type Plan,
  type Post,
  type Preview,
  type Run,
  type Sample,
  type Setup,
} from './recoveryData'

// Catch-up's share of Meta's hourly limits (see store.ts).
const PRIVATE_PER_HOUR = 700
const PUBLIC_PER_HOUR = 750
// What the owner prepared, per checked post: still there after a look at another page.
const drafts = new Map<string, Setup>()
const left = new Map<string, string[]>()
export function forget() {
  drafts.clear()
  left.clear()
}

export function Bar({ children }: { children: ReactNode }) {
  return <div className="recBar">{children}</div>
}
export function Thumb({ src, children }: { src?: string; children?: ReactNode }) {
  return (
    <span className="recPhoto">
      {src && <img src={src} alt="" loading="lazy" onError={(e) => e.currentTarget.remove()} />}
      {children}
    </span>
  )
}
function Progress({ pct, label }: { pct: number; label: string }) {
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
function Which({ b, post }: { b: Batch; post?: Post }) {
  return (
    <div className="recWhich">
      <Thumb src={post?.thumbnail} />
      <span className="grow">
        <b className="recCap" dir="auto">
          {b.caption || 'Post without a caption'}
        </b>
        <small>
          {day(b.posted)} · {n(post?.comments ?? b.total)} comments
        </small>
      </span>
    </div>
  )
}
type Props = {
  ws: Workspace
  task: Task
  run: Run
  posts: Post[]
  back: () => void
  tools: ReactNode
  edit: (rule?: string) => void
  unsent: () => void
}
export default function RecoveryRun(props: Props) {
  const { run } = props
  // Each step starts at its top.
  useEffect(() => {
    // Newer browsers return a promise here, which must not become the effect's clean-up.
    window.scrollTo(0, 0)
  }, [run.phase])
  return (
    <div className="rec narrow">
      {run.phase === 'check' ? (
        <Checking {...props} />
      ) : run.phase === 'review' ? (
        <Result {...props} />
      ) : (
        <Sending {...props} />
      )}
    </div>
  )
}

function Checking({ run, posts, task, back, tools }: Props) {
  const found = run.posts.reduce(
    (s, b) => ({
      answered: s.answered + (b.found?.answered ?? 0),
      missed: s.missed + (b.found?.missed ?? 0),
    }),
    { answered: 0, missed: 0 },
  )
  const sum = (f: (b: Batch) => number) => run.posts.reduce((s, b) => s + f(b), 0)
  const reading = run.posts.some((b) => b.status === 'waiting' || b.status === 'scanning')
  const left = minutesLeft(run)
  return (
    <>
      <Back to="Recovery" go={back} tools={tools} />
      {run.posts.length === 1 && (
        <Which b={run.posts[0]} post={posts.find((p) => p.id === run.posts[0].media)} />
      )}
      <div>
        <h2>Checking who’s still waiting</h2>
        <p>Nothing is sent. You can close the app.</p>
      </div>
      <div className="recMeter">
        <Progress pct={(sum(readShare) / run.posts.length) * 100} label="Checked" />
        <div className="line spread">
          <b>
            {reading
              ? `${n(sum((b) => b.scanned))} comments read`
              : `${n(sum((b) => Math.min(b.checked, b.people)))} of ${people(sum((b) => b.people))}`}
          </b>
          <small>
            {reading ? '' : left === null ? 'Working out the time left' : `About ${duration(left)} left`}
          </small>
        </div>
      </div>
      {!reading && (
        <dl className="recFacts">
          <div>
            <dt>Already answered</dt>
            <dd>{n(found.answered)}</dd>
          </div>
          <div>
            <dt>No answer found so far</dt>
            <dd>{n(found.missed)}</dd>
          </div>
        </dl>
      )}
      <button
        className="text danger"
        onClick={() => {
          if (!confirm('Stop checking? The next check starts from the beginning.')) return
          void task(async () => {
            await api('run-cancel', { run: run.id })
            dismiss(run.id)
            back()
          }, 'Stopped. Nothing was sent.')
        }}
      >
        Stop checking
      </button>
    </>
  )
}

function Result({ ws, run, posts, task, back, tools, edit }: Props) {
  const ready = run.posts.filter((b) => b.status === 'ready')
  const broken = run.posts.filter((b) => b.status === 'failed')
  const [at, show] = useState<string | undefined>(run.posts.length === 1 ? ready[0]?.id : undefined)
  useBack(!!at && run.posts.length > 1, () => (show(undefined), window.scrollTo(0, 0)))
  const [, redraw] = useState(0)
  const skipped = left.get(run.id) ?? []
  const skip = (ids: string[]) => {
    left.set(run.id, ids)
    redraw((x) => x + 1)
  }
  const [previews, setPreviews] = useState<Record<string, Preview>>()
  const [seenAt, setSeenAt] = useState('')
  // The words each post's preview was made for.
  const [madeFor, setMadeFor] = useState<Record<string, string>>({})
  const [stale, setStale] = useState(true)
  const [problem, setProblem] = useState('')
  const [tries, retry] = useState(0)
  const setups = new Map(
    ready.map((b) => {
      const setup = keep(ws.rules, b, drafts.get(b.id))
      drafts.set(b.id, setup)
      return [b.id, setup]
    }),
  )
  const plans = new Map(ready.map((b) => [b.id, planFor(ws.rules, b, setups.get(b.id)!)]))
  const change = (b: Batch, part: Partial<Setup>) => {
    drafts.set(b.id, { ...setups.get(b.id)!, ...part })
    redraw((x) => x + 1)
  }
  // Posts that can't be sent yet, because nobody wrote their DM: planned apart, as the send leaves
  // them out.
  // Kept until its words or comments change: planning it apart can change who it answers.
  const known = useRef(new Map<string, string>())
  const words = (b: Batch) => {
    const { keywords, exclusions, mode, endings } = plans.get(b.id)!.rule
    return JSON.stringify([keywords, exclusions, mode, endings, b.found, skipped])
  }
  const blank = ready
    .filter((b) => {
      const plan = plans.get(b.id)!
      if (plan.ready || skipped.includes(b.id)) return false
      const now = words(b)
      if (madeFor[b.id] === now && ownHere(b, plan, previews?.[b.id])) known.current.set(b.id, now)
      return known.current.get(b.id) === now
    })
    .map((b) => b.id)
  // Only the posts, the words and the clock (comments turn 7 days old) change who gets what.
  const key = JSON.stringify([
    ready.map((b) => {
      const { rule } = plans.get(b.id)!
      return [b.id, b.found, rule.id, rule.keywords, rule.exclusions, rule.mode, rule.endings]
    }),
    [...skipped, ...blank].sort(),
    ws.rules.map((r) => r.id + r.revision + r.enabled),
    Math.floor(Date.now() / 600000),
    tries,
  ])
  useEffect(() => {
    if (!ready.length) return
    let live = true
    setStale(true)
    const made = Object.fromEntries(ready.map((b) => [b.id, words(b)]))
    const timer = setTimeout(() => {
      api<{ previews: Record<string, Preview>; at: string }>('run-preview', {
        run: run.id,
        items: ready.map((b) => itemFor(b, plans.get(b.id)!, null)),
        dropped: [...skipped, ...blank],
      })
        .then(
          (p) =>
            live &&
            (setPreviews(p.previews),
            setSeenAt(p.at),
            setMadeFor(made),
            setProblem(''),
            setStale(false)),
        )
        .catch((e) => live && setProblem(e instanceof Error ? e.message : 'Could not load the result.'))
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [key])
  const count = (b: Batch, g: 'send' | 'public') => previews?.[b.id]?.groups[g]?.count ?? 0
  const missed = (b: Batch) => previews?.[b.id]?.people.missed ?? 0
  const old = (b: Batch) => previews?.[b.id]?.groups.late?.count ?? 0
  // Paused or opted out: nobody checked what they wrote, so don't say what they want.
  const aside = (b: Batch) => (previews?.[b.id]?.groups.out?.count ?? 0) > 0
  // Nobody missed, but some wrote something else: "everyone got an answer" would not be true.
  const others = (b: Batch) => (previews?.[b.id]?.people.other ?? 0) > 0
  const gets = (b: Batch) => count(b, 'send') + (plans.get(b.id)!.publicOn ? count(b, 'public') : 0)
  const kept = ready.filter((b) => !skipped.includes(b.id))
  // A post whose message isn't written yet cannot be sent: it is left out, and says so.
  const unwritten = kept.filter((b) => blank.includes(b.id))
  const going = kept.filter((b) => !unwritten.includes(b))
  const total = going.reduce((s, b) => s + gets(b), 0)
  const empty = going.some(
    (b) =>
      count(b, 'public') > 0 &&
      plans.get(b.id)!.publicOn &&
      (!plans.get(b.id)!.texts.length ||
        plans.get(b.id)!.texts.some((t) => !t.trim() || t.length > 300)),
  )
  const send = (list: Batch[], done: string) =>
    void task(async () => {
      await api('run-confirm', {
        run: run.id,
        items: list.map((b) =>
          itemFor(b, plans.get(b.id)!, {
            send: count(b, 'send'),
            public: count(b, 'public'),
            at: seenAt,
            rules: previews![b.id].rules,
          }),
        ),
        dropped: ready.filter((b) => !list.includes(b)).map((b) => b.id),
      }).catch((e) => {
        // Something changed meanwhile: look again before the next try.
        retry((x) => x + 1)
        throw e
      })
      ready.forEach((b) => drafts.delete(b.id))
    }, done)
  const discard = () => {
    if (!confirm('Discard this check? You would have to check again to send.')) return
    void task(async () => {
      await api('run-cancel', { run: run.id })
      dismiss(run.id)
      back()
    }, 'Discarded. Nothing was sent.')
  }
  const close = () =>
    void task(async () => {
      await api('run-cancel', { run: run.id })
      dismiss(run.id)
      back()
    })
  const post = ready.find((b) => b.id === at)
  // Every message to send is on the screen, as it is now. Otherwise the next refresh brings it.
  const current = ready.every((b) => drawn(ws.rules, plans.get(b.id)!, previews?.[b.id]))
  const wait = !previews || stale || !current
  const footer = (
    <button className="text danger" onClick={discard}>
      Discard this check
    </button>
  )
  if (problem && !previews)
    return (
      <>
        <Back to="Recovery" go={back} tools={tools} />
        <div className="recNote" role="alert">
          <p>{problem}</p>
          <button onClick={() => retry(tries + 1)}>Try again</button>
        </div>
        {footer}
      </>
    )
  if (!previews)
    return (
      <>
        <Back to="Recovery" go={back} tools={tools} />
        <p role="status">Loading the result…</p>
      </>
    )
  const failure = problem && (
    <div className="recNote" role="alert">
      <p className="error">{problem}</p>
      <button onClick={() => retry(tries + 1)}>Try again</button>
    </div>
  )
  if (post) {
    const one = run.posts.length === 1
    return (
      <>
        <Back
          to={one ? 'Recovery' : 'All posts'}
          go={() => (one ? back() : (show(undefined), window.scrollTo(0, 0)))}
          tools={tools}
        />
        <Which b={post} post={posts.find((p) => p.id === post.media)} />
        {failure}
        <PostResult
          b={post}
          plan={plans.get(post.id)!}
          setup={setups.get(post.id)!}
          preview={previews[post.id]}
          blank={blank.includes(post.id)}
          idle={!gets(post)}
          change={(part) => change(post, part)}
          edit={edit}
          rules={ws.rules}
          us={ws.connections.find((c) => c.channel === 'instagram')?.label ?? ''}
          turnOn={() =>
            void task(async () => {
              const { rule } = plans.get(post.id)!
              const saved = await api<{ id: string; revision: string }>('save', { rule })
              // Saved but not on yet: a second try turns this one on.
              change(post, { draft: { ...rule, ...saved } })
              await api('toggle', { ...saved, enabled: true })
            }, 'On. New comments on this post get the DM.')
          }
        />
        {one ? (
          <>
            {footer}
            <Bar>
              {missed(post) > 0 ? (
                <button
                  className="primary"
                  disabled={wait || !total || empty}
                  onClick={() => send([post], 'Sending. You can close the app.')}
                >
                  {unwritten.length
                    ? 'Write the DM first'
                    : total
                      ? 'Send to ' + people(total)
                      : 'Nothing to send'}
                </button>
              ) : (
                <button className="primary" disabled={wait} onClick={close}>
                  Done
                </button>
              )}
            </Bar>
          </>
        ) : (
          <>
            {missed(post) > 0 && (
              <button
                className="text danger"
                onClick={() => {
                  skip([...skipped, post.id])
                  show(undefined)
                }}
              >
                Leave this post out
              </button>
            )}
            <Bar>
              <button className="primary" onClick={() => (show(undefined), window.scrollTo(0, 0))}>
                Looks good
              </button>
            </Bar>
          </>
        )}
      </>
    )
  }
  const waiting = kept.reduce((s, b) => s + missed(b), 0)
  const hit = kept.filter((b) => missed(b) > 0).length
  return (
    <>
      <Back to="Recovery" go={back} tools={tools} />
      <div>
        <h2>
          {!ready.length
            ? 'Couldn’t check these posts'
            : waiting
              ? people(waiting) + ' never got an answer'
              : kept.some((b) => old(b) > 0 || aside(b))
                ? 'Nothing more to send'
                : kept.some(others)
                  ? 'No one is waiting for a link'
                  : 'Everyone got an answer'}
        </h2>
        <p>
          {waiting
            ? `On ${n(hit)} of the ${postsOf(run.posts.length)} you picked. Open each one to check its messages.`
            : 'Nothing to send.'}
        </p>
      </div>
      {failure}
      <div className="recRows">
        {run.posts.map((b) => {
          const out = skipped.includes(b.id)
          const m = missed(b)
          const cap = (
            <>
              <Thumb src={posts.find((p) => p.id === b.media)?.thumbnail} />
              <span className="grow">
                <b className="recCap one" dir="auto">
                  {b.caption || 'Post without a caption'}
                </b>
                <small className={unwritten.includes(b) ? 'recWarn' : undefined}>
                  {b.status === 'failed'
                    ? 'Couldn’t be checked. ' + (b.issue ?? '')
                    : b.status !== 'ready'
                      ? 'Stopped'
                      : out
                        ? 'Left out'
                        : !m
                          ? old(b) || aside(b)
                            ? 'Nothing more to send'
                            : others(b)
                              ? 'No one is waiting for a link'
                              : 'Everyone got an answer'
                          : unwritten.includes(b)
                            ? `${people(m)} missed. Write its DM first`
                            : `${people(m)} missed`}
                </small>
                {b.status === 'ready' &&
                  !out &&
                  !unwritten.includes(b) &&
                  plans.get(b.id)!.stops &&
                  gets(b) > 0 && (
                    <small className="recWarn">Its automation turns off when you send</small>
                  )}
              </span>
            </>
          )
          return out ? (
            <div className="recRow out" key={b.id}>
              {cap}
              <button className="text" onClick={() => skip(skipped.filter((x) => x !== b.id))}>
                Put back
              </button>
            </div>
          ) : (
            <button
              className="recRow"
              key={b.id}
              disabled={b.status !== 'ready'}
              onClick={() => (show(b.id), window.scrollTo(0, 0))}
            >
              {cap}
              {b.status === 'ready' && <ChevronRight size={20} aria-hidden />}
            </button>
          )
        })}
      </div>
      {unwritten.length > 0 && total > 0 && (
        <p className="recWarn">
          {unwritten.length === 1 ? '1 post has' : n(unwritten.length) + ' posts have'} no DM yet and
          won’t be sent.
        </p>
      )}
      {waiting > 0 || !ready.length || skipped.length ? (
        footer
      ) : (
        <Bar>
          <button className="primary" disabled={wait} onClick={close}>
            Done
          </button>
        </Bar>
      )}
      {total > 0 && (
        <Bar>
          <button
            className="primary"
            disabled={wait || empty}
            onClick={() => send(going, 'Sending. You can close the app.')}
          >
            Send to {people(total)}
          </button>
        </Bar>
      )}
      {broken.length === run.posts.length && <p>Try again in a few minutes.</p>}
    </>
  )
}

function PostResult({
  b,
  plan,
  setup,
  preview,
  blank,
  idle,
  change,
  edit,
  rules,
  us,
  turnOn,
}: {
  b: Batch
  plan: Plan
  setup: Setup
  preview?: Preview
  blank: boolean
  // Nobody on this post gets anything, so its automation stays as it is.
  idle: boolean
  change: (part: Partial<Setup>) => void
  edit: (rule?: string) => void
  rules: Workspace['rules']
  us: string
  turnOn: () => void
}) {
  const [sheet, open] = useState<'dm' | 'public' | { title: string; list: Sample[]; all: number }>()
  const { live, rule, word } = plan
  const groups = preview?.groups ?? {}
  const count = preview?.people ?? { missed: 0, answered: 0, other: 0 }
  const recent = groups.send?.count ?? 0
  const old = groups.public?.count ?? 0
  const first = firstText(rule)
  // Buttons that open steps, or several links: that is the full editor's job.
  const simple = !live && !rule.steps?.open && (rule.steps?.final.links.length ?? 0) < 2
  const who = (title: string, g: 'send' | 'public' | 'late') =>
    open({ title, list: groups[g]?.sample ?? [], all: groups[g]?.count ?? 0 })
  const example = groups.public?.sample[0]
  const dm = first.text ? (
    <Bubble rule={rule} />
  ) : (
    <p className="recWarn">Write what the DM says before sending.</p>
  )
  // Some comments here ask for another live automation's word: they get that one's DM.
  const extra = (preview?.rules ?? []).flatMap((r) => {
    const other = r.send > 0 && r.id !== live?.id && r.revision ? rules.find((x) => x.id === r.id) : null
    return other && other.id !== rule.id ? [{ rule: other, send: r.send }] : []
  })
  const message = live ? (
    <button className="text" onClick={() => edit(live?.id)}>
      Edit in Automations
    </button>
  ) : simple ? (
    <button className="text" onClick={() => open('dm')}>
      {first.text ? 'Edit message' : 'Write the DM'}
    </button>
  ) : (
    <button className="text" onClick={() => edit(rule.id)}>
      Edit in Automations
    </button>
  )
  const words = !live && rule.mode !== 'any' && (
    <Chips
      label="They comment"
      values={rule.keywords}
      change={(keywords) => change({ draft: { ...rule, keywords } })}
      placeholder="Add a word"
      empty="Only people who wrote one of these words get a message."
    />
  )
  const sheets = (
    <>
      {sheet === 'dm' && (
        <MessageSheet
          rule={rule}
          close={() => open(undefined)}
          save={(draft) => (change({ draft }), open(undefined))}
        />
      )}
      {sheet === 'public' && (
        <PublicSheet
          rule={rule}
          texts={plan.texts}
          close={() => open(undefined)}
          save={(texts) => (change({ texts }), open(undefined))}
        />
      )}
      {typeof sheet === 'object' && (
        <Dialog title={sheet.title} onClose={() => open(undefined)}>
          <div className="stack recSheet">
            <div className="recRows">
              {sheet.list.map((s, i) => (
                <div className="recRow" key={i}>
                  <span className="grow">
                    <b>@{s.label}</b>
                    <small>
                      <bdi>{s.body || 'No text'}</bdi> · {day(s.occurred)}
                      {'why' in s && ' · ' + s.why}
                    </small>
                  </span>
                </div>
              ))}
            </div>
            {sheet.all > sheet.list.length && <p>and {n(sheet.all - sheet.list.length)} more</p>}
          </div>
        </Dialog>
      )}
    </>
  )
  const mine = !!live || plan.ready || blank
  const late = groups.late?.count ?? 0
  const lateLine = late > 0 && (
    <div className="line spread recOthers">
      <small>
        {n(late)} older {late === 1 ? 'comment asks' : 'comments ask'} for another automation’s word. A
        DM isn’t allowed any more, so nothing is sent.
      </small>
      <button className="text" onClick={() => who('Asked for something else', 'late')}>
        See who
      </button>
    </div>
  )
  const out = groups.out?.count ?? 0
  const others = count.other > 0 && (
    <div className="line spread recOthers">
      <small>
        {out
          ? `${people(count.other)} get${count.other === 1 ? 's' : ''} nothing: they wrote something else, opted out, or are paused because you’re talking to them.`
          : `${people(count.other)} wrote something else, so nothing is sent to them.`}
      </small>
      {!!(groups.nomatch?.count || out) && (
        <button
          className="text"
          onClick={() =>
            open({
              title: out ? 'Get nothing' : 'Wrote something else',
              // The few who are paused or opted out first: that is why someone looks here.
              list: [
                ...(groups.out?.sample ?? []).map((s) => ({
                  ...s,
                  why: s.note === 'With a person' ? 'Paused in the Inbox' : s.note,
                })),
                ...(groups.nomatch?.sample ?? []),
              ],
              all: count.other,
            })
          }
        >
          See who
        </button>
      )}
    </div>
  )
  if (!count.missed)
    return (
      <>
        <div className="recDone">
          <CircleCheck size={44} aria-hidden />
          <h2>
            {late || out
              ? 'Nothing more to send'
              : count.other
                ? 'No one is waiting for a link'
                : 'Everyone got an answer'}
          </h2>
          <p>
            {count.answered
              ? `${people(count.answered)} already ${count.answered === 1 ? 'has' : 'have'} a reply or a DM from you.`
              : !late && !out && 'Nobody here is waiting for one.'}
          </p>
        </div>
        {others}
        {lateLine}
        {!live && (
          <section className="recPart">
            <div>
              <h3>Answer new comments</h3>
              <p>This post has no automation on. Turn one on and the next people get a DM by itself.</p>
            </div>
            {words}
            {dm}
            {message}
            <button
              className="primary"
              disabled={!plan.ready || (!rule.keywords.length && rule.mode !== 'any')}
              onClick={turnOn}
            >
              Turn on
            </button>
          </section>
        )}
        {sheets}
      </>
    )
  return (
    <>
      <div>
        <h2>{people(count.missed)} never got an answer</h2>
        {count.answered > 0 && <p>The other {n(count.answered)} already did.</p>}
        {b.unreadable > 0 && b.dm_check === 'ok' && (
          <p>We couldn’t read the DM history of {people(b.unreadable)}, so they count as missed.</p>
        )}
        {b.dm_check === 'unavailable' && (
          <p>Instagram didn’t show us DMs sent by hand, so some of them may have an answer.</p>
        )}
      </div>
      {words && <section className="recPart">{words}</section>}
      {others}
      {lateLine}
      <section className="recPart">
        <div>
          <h3>{recent === 1 ? '1 gets a DM' : n(recent) + ' get a DM'}</h3>
          <p>
            {recent ? 'They commented in the last 7 days.' : 'Nobody missed is from the last 7 days.'}
          </p>
        </div>
        {!recent && old > 0 && <p>This is what people get when they comment again:</p>}
        {mine && dm}
        {extra.map(({ rule, send }) => (
          <div className="recExtra" key={rule.id}>
            <small>
              {people(send)} {send === 1 ? 'gets' : 'get'} “<bdi>{rule.name}</bdi>”:
            </small>
            <Bubble rule={rule} />
          </div>
        ))}
        <div className="line spread">
          {message}
          {recent > 0 && (
            <button className="text" onClick={() => who('Get a DM', 'send')}>
              See who
            </button>
          )}
        </div>
      </section>
      {plan.lock ? (
        <section className="recPart">
          <div>
            <h3>New comments are answered</h3>
            <p>
              “<bdi>{live!.name}</bdi>” sends the DM by itself. {plan.lock}
            </p>
          </div>
        </section>
      ) : !mine ? null : (
        <section className="recPart">
          <div className="line spread">
            <div>
              <h3>Answer new comments too</h3>
              {plan.answer && !!plan.rule.other_replies?.length && (
                <p>Comments without its words get a public reply.</p>
              )}
              <p>
                {idle && (plan.stops || (!live && plan.answer)) ? (
                  live ? (
                    'Nobody here gets a message, so your automation stays on.'
                  ) : (
                    'Nobody here gets a message, so this isn’t turned on.'
                  )
                ) : !plan.answer ? (
                  plan.others ? (
                    'This automation won’t answer new comments. Your automation for all posts still answers its own words.'
                  ) : (
                    'Only the people you missed get a message.'
                  )
                ) : word ? (
                  <>
                    Anyone who comments “<bdi>{word}</bdi>” from now on gets the DM by itself.
                  </>
                ) : rule.mode === 'any' ? (
                  'Anyone who comments from now on gets the DM by itself.'
                ) : (
                  'Add the word people comment, above.'
                )}
              </p>
            </div>
            <Switch
              on={plan.answer}
              label="Answer new comments too"
              disabled={!live && !!rule.steps?.open}
              why="rec-taps"
              // Asking people to comment again follows it, and can be turned back on by itself.
              toggle={() => change({ answer: !plan.answer, publicOn: !plan.answer })}
            />
          </div>
          <div role="status">
            {plan.stops && !idle && (
              <p className="recWarn">Your automation on this post turns off when you send.</p>
            )}
          </div>
          {!live && !!rule.steps?.open && (
            <p id="rec-taps">
              People need to tap this automation’s button{idle ? '.' : ', so sending turns it on.'}
            </p>
          )}
        </section>
      )}
      {old > 0 && (
        <section className="recPart">
          <div className="line spread">
            <div>
              <h3>
                {plan.publicOn
                  ? old === 1
                    ? '1 gets a public reply'
                    : n(old) + ' get a public reply'
                  : n(old) + (old === 1 ? ' is' : ' are') + ' over 7 days old'}
              </h3>
              <p>
                {plan.publicOn
                  ? 'Too old for a DM, so we ask them to comment again.'
                  : 'Too old for a DM. You can ask them publicly to comment again.'}
              </p>
            </div>
            <Switch
              on={plan.publicOn}
              label="Reply publicly to older comments"
              toggle={() => change({ publicOn: !plan.publicOn })}
            />
          </div>
          <div role="status">
            {plan.publicOn && !plan.answer && (
              <p className="recWarn">
                MyChats won’t answer when they comment again, so another app needs to.
              </p>
            )}
          </div>
          {plan.publicOn && (
            <>
              <div className="recThread">
                <div>
                  <span className="recFace" />
                  <span>
                    <b>{example?.label ?? 'someone'}</b>
                    <span dir="auto">{example?.body}</span>
                  </span>
                </div>
                <div>
                  <span className="recFace us" />
                  <span>
                    <b>{us.replace(/^@/, '')}</b>
                    <span dir="auto">{plan.texts[0]}</span>
                  </span>
                </div>
              </div>
              <div className="line spread">
                <button className="text" onClick={() => open('public')}>
                  Edit replies ({plan.texts.length})
                </button>
                <button className="text" onClick={() => who('Get a public reply', 'public')}>
                  See who
                </button>
              </div>
            </>
          )}
        </section>
      )}
      {sheets}
    </>
  )
}

function Bubble({ rule }: { rule: Rule }) {
  const { text, buttons } = firstText(rule)
  return (
    <div className="recChat">
      <div className="recMsg" dir="auto">
        {text}
        {buttons.map((t, i) => (
          <span className="recBtn" key={i} dir="auto">
            {t}
          </span>
        ))}
      </div>
    </div>
  )
}

function MessageSheet({
  rule,
  save,
  close,
}: {
  rule: Rule
  save: (r: Rule) => void
  close: () => void
}) {
  const link = rule.steps?.final.links[0]
  const [text, setText] = useState(rule.reply)
  const [label, setLabel] = useState(link?.label ?? '')
  const [url, setUrl] = useState(link?.url ?? '')
  const [problem, setProblem] = useState('')
  return (
    <Dialog title="DM" onClose={close}>
      <form
        className="stack recSheet"
        onSubmit={(e) => {
          e.preventDefault()
          const to = url.trim() && !/^\w+:/.test(url.trim()) ? 'https://' + url.trim() : url.trim()
          if (!text.trim()) return setProblem('Write the message.')
          if ([...text.trim()].length > 640 || !fits(text))
            return setProblem('Keep the message to about 500 letters.')
          if (!label.trim() !== !to) return setProblem('A button needs both a name and a link.')
          if (to && !/^https:\/\/[^\s]+\.[^\s]+$/.test(to))
            return setProblem('Use a full https:// link.')
          const links = to ? [{ label: label.trim(), url: to }] : []
          const final = { ...rule.steps?.final, links }
          save({
            ...rule,
            reply: text.trim(),
            steps: links.length || rule.steps ? { open: null, gate: null, ...rule.steps, final } : null,
          })
        }}
      >
        <label>
          Message
          <textarea rows={4} dir="auto" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <SavedReplies
          texts={[text]}
          set={([t]) => setText(t)}
          fits={(t) => [...t].length <= 640 && fits(t)}
        />
        <label>
          Button (optional)
          <input
            dir="auto"
            maxLength={20}
            placeholder="לאתר"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <label>
          Link
          <input
            dir="ltr"
            inputMode="url"
            autoCapitalize="none"
            placeholder="https://"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
        <button className="primary">Save</button>
      </form>
    </Dialog>
  )
}

function PublicSheet({
  rule,
  texts,
  save,
  close,
}: {
  rule: Rule
  texts: string[]
  save: (t: string[]) => void
  close: () => void
}) {
  const [list, setList] = useState(texts)
  const [problem, setProblem] = useState('')
  // A reply that names no word this automation answers would send people nowhere.
  const vague = rule.mode === 'phrase' && list.some((t) => t.trim() && !matches(rule, t))
  return (
    <Dialog title="Public replies" onClose={close}>
      <form
        className="stack recSheet"
        onSubmit={(e) => {
          e.preventDefault()
          const kept = list.map((t) => t.trim()).filter(Boolean)
          if (!kept.length) return setProblem('Write at least one reply.')
          if (kept.some((t) => t.length > 300)) return setProblem('Keep each reply to 300 characters.')
          save(kept)
        }}
      >
        <p>They take turns, so the comments don’t look copied.</p>
        {list.map((t, i) => (
          <label key={i}>
            Reply {i + 1}
            <textarea
              rows={3}
              dir="auto"
              value={t}
              onChange={(e) => setList(list.map((x, j) => (j === i ? e.target.value : x)))}
            />
          </label>
        ))}
        <div className="line spread">
          {list.length < 4 && (
            <button type="button" className="text" onClick={() => setList([...list, ''])}>
              Add another
            </button>
          )}
          <SavedReplies texts={list} set={setList} versions={4} fits={(t) => t.length <= 300} word />
        </div>
        {vague && (
          <p className="recWarn">
            One reply doesn’t say to write “<bdi>{rule.keywords[0]}</bdi>”. People need that word to get
            the DM.
          </p>
        )}
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
        <button className="primary">Save</button>
      </form>
    </Dialog>
  )
}

function Sending({ run, posts, task, back, tools, unsent }: Props) {
  const over = run.phase === 'done'
  const paused = !over && !run.posts.some((b) => b.status === 'sending')
  const left = (action: string) =>
    run.posts.reduce(
      (s, b) => s + (b.counts['queued:' + action] ?? 0) + (b.counts['sending:' + action] ?? 0),
      0,
    )
  const minutes = Math.max(left('private') / PRIVATE_PER_HOUR, left('public') / PUBLIC_PER_HOUR) * 60
  const sent = (action: string) =>
    run.posts.reduce((s, b) => s + (b.counts['accepted:' + action] ?? 0), 0)
  const control = (action: string, message: string) =>
    void task(async () => {
      await api(action, { run: run.id })
    }, message)
  const one = run.posts.length === 1 && (
    <Which b={run.posts[0]} post={posts.find((p) => p.id === run.posts[0].media)} />
  )
  if (over) {
    const dms = sent('private')
    const pub = sent('public')
    return (
      <>
        <Back to="Recovery" go={back} tools={tools} />
        {one}
        <div className="recDone">
          {run.planned > 0 && !run.failed && !run.unsent && <CircleCheck size={44} aria-hidden />}
          <h2>
            {!run.planned
              ? 'Nothing was sent'
              : run.unsent
                ? `Stopped. ${n(run.unsent)} not sent`
                : run.failed
                  ? `${n(run.sent)} sent, ${n(run.failed)} couldn’t be`
                  : run.sent === 1
                    ? 'Sent'
                    : `All ${n(run.sent)} sent`}
          </h2>
          {run.sent > 0 && (
            <p>
              {[
                dms && n(dms) + (dms === 1 ? ' DM' : ' DMs'),
                pub && n(pub) + (pub === 1 ? ' public reply' : ' public replies'),
              ]
                .filter(Boolean)
                .join(' and ')}
              .
            </p>
          )}
          {!run.planned && run.posts.find((b) => b.issue) && (
            <p>{run.posts.find((b) => b.issue)!.issue}</p>
          )}
        </div>
        {run.failed > 0 && (
          <button className="text" onClick={unsent}>
            See what couldn’t be sent
          </button>
        )}
        <Bar>
          <button className="primary" onClick={() => (dismiss(run.id), back())}>
            Done
          </button>
        </Bar>
      </>
    )
  }
  return (
    <>
      <Back to="Recovery" go={back} tools={tools} />
      {one}
      <div>
        <h2>{paused ? 'Paused' : 'Sending'}</h2>
        <p>
          {paused
            ? 'Nothing goes out while paused. DMs still run out 7 days after the comment.'
            : 'Answers to new comments still go out first. You can close the app.'}
        </p>
      </div>
      <div className="recMeter">
        <Progress pct={run.planned ? (run.sent / run.planned) * 100 : 0} label="Sent" />
        <div className="line spread">
          <b>
            {n(run.sent)} of {n(run.planned)} sent
          </b>
          {!paused && <small>About {duration(minutes)} left</small>}
        </div>
      </div>
      <div className="line spread">
        <button
          className="text"
          onClick={() =>
            paused ? control('run-resume', 'Sending again.') : control('run-pause', 'Paused.')
          }
        >
          {paused ? 'Continue' : 'Pause'}
        </button>
        <button
          className="text danger"
          onClick={() =>
            confirm('Stop sending? What’s left won’t go out.') && control('run-cancel', 'Stopped.')
          }
        >
          Stop
        </button>
      </div>
    </>
  )
}
