import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Activity as Chart,
  ChevronLeft,
  CircleCheck,
  Ellipsis,
  Inbox as Tray,
  RefreshCw,
  Search,
  Send,
} from 'lucide-react'
import {
  api,
  date,
  Empty,
  Icon,
  inbound,
  names,
  outcomes,
  Sheet,
  Status,
  stepLine,
  useBack,
  why,
  type Item,
  type Task,
  type Thread,
  type Workspace,
} from './shared'
import { SavedReplies } from './SavedReplies'
import { windowOpen } from '../supabase/functions/mychats/engine'
export function Activity({ ws, open }: { ws: Workspace; open: (thread: string) => void }) {
  const [state, filter] = useState('')
  return (
    <div className="stack">
      <div className="line spread">
        <p>The latest 500, up to 30 days back</p>
        <select aria-label="Filter outcomes" value={state} onChange={(e) => filter(e.target.value)}>
          <option value="">All</option>
          {Object.entries(outcomes).map(([v, name]) => (
            <option key={v} value={v}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <section className="panel">
        {!ws.events.filter((e) => !state || e.status === state).length ? (
          <Empty title="No activity here" icon={<Chart />}>
            <p>Comments, messages and the replies to them show up here.</p>
          </Empty>
        ) : (
          ws.events
            .filter((e) => !state || e.status === state)
            .map((e) => {
              const thread = ws.threads.find((t) => t.id === e.thread)
              return (
                <button
                  className="ruleRow activityRow"
                  key={e.id}
                  disabled={!thread}
                  onClick={() => open(e.thread)}
                >
                  {thread && <Icon channel={thread.channel} />}
                  <span className="grow">
                    <b>
                      <bdi>{thread?.label || 'Removed contact'}</bdi> · {kind(e)}
                    </b>
                    {e.kind !== 'tap' && e.kind !== 'public' && e.body && (
                      <small className="snippet" dir="auto">
                        {e.body}
                      </small>
                    )}
                    <small>
                      {(e.kind === 'followup'
                        ? [
                            stepLine(e),
                            e.status !== 'skipped' && why(e.reason, e.kind),
                            ws.rules.find((r) => r.id === e.rule_id)?.name,
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : why(e.reason, e.kind)) ||
                        [stepLine(e), ws.rules.find((r) => r.id === e.rule_id)?.name]
                          .filter(Boolean)
                          .join(' · ') ||
                        (e.kind === 'manual' ? 'You replied' : 'Automation deleted')}
                    </small>
                    <small>{date(e.occurred)}</small>
                  </span>
                  <Status active={e.status === 'accepted'} bad={e.status === 'failed'}>
                    {outcomes[e.status] ?? e.status}
                  </Status>
                </button>
              )
            })
        )}
      </section>
    </div>
  )
}
// One unsent reply per conversation: another conversation or page keeps it.
let kept: Record<string, string> = {}
// On sign-out: nothing of one owner is left for the next.
export function forget() {
  kept = {}
}
const kinds: Record<string, string> = { comment: 'Comment', dm: 'Message', manual: 'Your reply' }
const kind = (e: Workspace['events'][number]) => kinds[inbound(e)] ?? inbound(e)

const HOUR = 3600000
const bytes = (text: string) => new TextEncoder().encode(text).length
const isOpen = (t: Thread) => !!t.last_dm && !t.stopped && windowOpen(t.channel, Date.parse(t.last_dm))
const waits = (t: Thread) => !!t.asked && isOpen(t)
const closes = (t: Thread) => Date.parse(t.last_dm ?? '') + (t.channel === 'tiktok' ? 48 : 24) * HOUR
const plural = (n: number, what: string) => n + ' ' + what + (n === 1 ? '' : 's')
function timeLeft(t: Thread) {
  const ms = closes(t) - Date.now()
  return (
    (ms >= HOUR
      ? plural(Math.floor(ms / HOUR), 'hour')
      : plural(Math.max(1, Math.floor(ms / 60000)), 'minute')) + ' left to answer'
  )
}
const soon = (t: Thread) => closes(t) - Date.now() < 3 * HOUR
const clock = (s: string) =>
  new Date(s).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
function day(s: string) {
  const d = new Date(s)
  const ago = (n: number) => new Date(Date.now() - n * 24 * HOUR).toDateString()
  if (d.toDateString() === ago(0)) return 'Today'
  if (d.toDateString() === ago(1)) return 'Yesterday'
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}
const when = (s: string) => (day(s) === 'Today' ? clock(s) : day(s))
const wentOut = (status: string) => ['accepted', 'queued', 'sending', 'unknown'].includes(status)
function preview(t: Thread) {
  const l = t.last
  if (!l) return ''
  return (
    (wentOut(l.status) || l.kind === 'manual' ? l.reply : '') ||
    l.body ||
    (l.kind === 'tap' ? 'Tapped a button' : 'Photo or sticker')
  )
}
function state(t: Thread) {
  if (t.stopped) return 'Opted out'
  if (waits(t)) return timeLeft(t)
  if (t.paused) return 'Automations off'
  if (!t.last) return ''
  if (t.last.reply && t.last.status === 'failed') return 'Not sent'
  if (t.last.kind === 'manual') return wentOut(t.last.status) ? 'You answered' : 'Not sent'
  if (t.last.reply && wentOut(t.last.status)) return 'Automation answered'
  if (t.last.kind === 'comment') return 'Commented'
  if (t.last.kind === 'tap') return 'Tapped a button'
  return t.handled ? 'No answer needed' : 'Not answered'
}
const PHONE = '(max-width: 735px)'
function usePhone() {
  const [phone, set] = useState(() => matchMedia(PHONE).matches)
  useEffect(() => {
    const m = matchMedia(PHONE)
    const change = () => set(m.matches)
    m.addEventListener('change', change)
    return () => m.removeEventListener('change', change)
  }, [])
  return phone
}

export function Inbox({
  ws,
  run,
  initial,
  refresh,
}: {
  ws: Workspace
  run: Task
  initial: string
  refresh: () => void
}) {
  const phone = usePhone()
  const [picked, pick] = useState(initial)
  const [everyone, showAll] = useState(!!initial)
  const [filter, find] = useState('')
  const [channel, change] = useState('')
  // The one with the least time left comes first.
  const waiting = ws.threads.filter(waits).sort((a, b) => closes(a) - closes(b))
  const list = everyone
    ? ws.threads.filter(
        (t) =>
          (!channel || t.channel === channel) && t.label.toLowerCase().includes(filter.toLowerCase()),
      )
    : waiting
  const used = [...new Set(ws.threads.map((t) => t.channel))]
  const t = ws.threads.find((x) => x.id === picked)
  // With room for both, the first one opens by itself. It stays open when a newer message
  // moves another above it.
  const first = list[0]?.id
  useEffect(() => {
    if (!phone && !picked && first) pick(first)
  }, [phone, picked, first])
  useBack(phone && !!t, () => pick(''))
  // Back on the list: focus returns to the person, or to the title when they are gone.
  const page = useRef<HTMLDivElement>(null)
  const covered = useRef('')
  useEffect(() => {
    const was = covered.current
    covered.current = phone && t ? t.id : ''
    if (!was || covered.current || !phone) return
    const row = page.current?.querySelector<HTMLElement>(`[data-person="${was}"]`)
    const to = row ?? page.current?.querySelector<HTMLElement>('h1')
    to?.focus({ preventScroll: true })
  }, [phone, t?.id])
  // After the open one is gone from the list.
  function next(id: string) {
    // Their row is about to go, so focus goes to the title.
    if (covered.current) covered.current = 'gone'
    pick(phone ? '' : (list.find((x) => x.id !== id)?.id ?? ''))
  }
  return (
    <div className="stack" ref={page}>
      <div className="line spread pageTop">
        <h1 tabIndex={-1}>Inbox</h1>
        <button className="icon wideOnly" aria-label="Refresh" onClick={refresh}>
          <RefreshCw size={18} />
        </button>
      </div>
      <div className="inbox">
        <div className="people">
          <div className="recSort">
            <button aria-pressed={!everyone} onClick={() => showAll(false)}>
              Waiting for you{waiting.length ? ' ' + waiting.length : ''}
            </button>
            <button aria-pressed={everyone} onClick={() => showAll(true)}>
              Everyone
            </button>
          </div>
          {everyone && ws.threads.length > 6 && (
            <div className="search">
              <Search size={17} />
              <input
                type="search"
                dir="auto"
                aria-label="Find a person"
                placeholder="Find a person"
                value={filter}
                onChange={(e) => find(e.target.value)}
              />
            </div>
          )}
          {everyone && used.length > 1 && (
            <select aria-label="Inbox channel" value={channel} onChange={(e) => change(e.target.value)}>
              <option value="">All channels</option>
              {used.map((c) => (
                <option key={c} value={c}>
                  {names[c]}
                </option>
              ))}
            </select>
          )}
          <div className="contacts">
            {list.map((v) => (
              <button
                className={(v.id === picked ? 'selected ' : '') + (waits(v) ? 'waits' : '')}
                key={v.id}
                data-person={v.id}
                onClick={() => pick(v.id)}
              >
                <b>
                  <bdi>{v.label}</bdi>
                </b>
                <time>{when(v.last?.at ?? v.updated)}</time>
                <span className="snippet" dir="auto">
                  {preview(v)}
                </span>
                <small className={waits(v) && soon(v) ? 'soon' : ''}>
                  {[used.length > 1 && names[v.channel], state(v)].filter(Boolean).join(', ')}
                </small>
              </button>
            ))}
          </div>
          {!list.length &&
            (everyone ? (
              <Empty title={filter || channel ? 'Nobody found' : 'Nobody yet'} icon={<Tray />}>
                <p>
                  {filter || channel
                    ? 'Try another name or channel.'
                    : 'Whoever comments or writes to you shows up here.'}
                </p>
              </Empty>
            ) : (
              <Empty title="Nobody is waiting" icon={<CircleCheck />}>
                <p>When someone writes something your automations don’t answer, they show up here.</p>
              </Empty>
            ))}
        </div>
        {t ? (
          <Chat
            key={t.id}
            t={t}
            ws={ws}
            run={run}
            phone={phone}
            back={() => pick('')}
            next={() => next(t.id)}
          />
        ) : (
          !phone && (
            <Empty title="Select a conversation" icon={<Tray />}>
              <p>Pick someone from the list to read and answer.</p>
            </Empty>
          )
        )}
      </div>
    </div>
  )
}

const going = (e: Item) => e.status === 'queued' || e.status === 'sending'
function Chat({
  t,
  ws,
  run,
  phone,
  back,
  next,
}: {
  t: Thread
  ws: Workspace
  run: Task
  phone: boolean
  back: () => void
  next: () => void
}) {
  const [body, write] = useState(kept[t.id] ?? '')
  function set(text: string) {
    kept = { ...kept, [t.id]: text }
    write(text)
  }
  // The workspace holds the newest messages of everyone: this one's older ones come apart.
  const [own, setOwn] = useState<Item[]>([])
  const events = useMemo(() => {
    const all = new Map(own.map((e) => [e.id, e]))
    for (const e of ws.events) {
      const mine = all.get(e.id)
      // Two answers can cross: one that is already sent is the newer.
      if (e.thread === t.id && !(mine && going(e) && !going(mine))) all.set(e.id, e)
    }
    return [...all.values()].sort(
      (a, b) =>
        Date.parse(a.created) - Date.parse(b.created) ||
        Number(a.kind === 'public') - Number(b.kind === 'public') ||
        a.id.localeCompare(b.id),
    )
  }, [own, ws.events, t.id])
  const load = () =>
    api<{ events: Item[] }>('thread', { id: t.id })
      .then((v) => alive.current && setOwn(v.events))
      .catch(() => {})
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
    }
  }, [])
  // A message on its way: look again soon, so it says "Sent" or why not.
  const pending = events.some((e) => going(e) && Date.now() - Date.parse(e.created) < 60000)
  useEffect(() => {
    if (!pending) return
    const id = setInterval(() => void load(), 2000)
    return () => clearInterval(id)
  }, [pending])
  // The newest message is at the bottom, in view.
  const log = useRef<HTMLDivElement>(null)
  const newest = events.at(-1)?.id
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [newest, own.length])
  // An iPhone's keyboard covers the page instead of shrinking it: fit what is left in view.
  const frame = useRef<HTMLElement>(null)
  // It covers the list: focus moves with it.
  useEffect(() => {
    if (phone) frame.current?.focus({ preventScroll: true })
  }, [phone])
  useEffect(() => {
    const seen = window.visualViewport
    if (!phone || !seen) return
    const fit = () => {
      const f = frame.current
      if (!f || seen.scale > 1.01) return
      f.style.top = seen.offsetTop + 'px'
      f.style.height = seen.height + 'px'
      if (log.current) log.current.scrollTop = log.current.scrollHeight
    }
    seen.addEventListener('resize', fit)
    seen.addEventListener('scroll', fit)
    return () => {
      seen.removeEventListener('resize', fit)
      seen.removeEventListener('scroll', fit)
      frame.current?.removeAttribute('style')
    }
  }, [phone])
  // The field grows with the reply.
  const field = useRef<HTMLTextAreaElement>(null)
  const open = isOpen(t)
  useEffect(() => {
    const f = field.current
    if (!f) return
    f.style.height = 'auto'
    f.style.height = f.scrollHeight + 2 + 'px'
  }, [body, open])
  const [menu, showMenu] = useState(false)
  const tooLong = bytes(body) > 1000
  const waiting = waits(t)
  const quiet = Math.ceil((Date.parse(t.quiet_until ?? '') - Date.now()) / 60000)
  const pause = (paused: boolean) =>
    void run(async () => {
      await api('pause', { id: t.id, paused })
    })
  // What they wrote and was on screen: a message that comes in meanwhile still waits.
  const seen = [
    t.asked,
    t.last_dm,
    ...events
      .filter((e) => e.kind === 'dm' || (e.kind === 'manual' && !wentOut(e.status)))
      .map((e) => e.occurred),
  ].reduce<string | undefined>(
    (a, b) => (b && (!a || Date.parse(b) >= Date.parse(a)) ? b : a),
    undefined,
  )
  return (
    <section
      ref={frame}
      tabIndex={-1}
      className={'thread' + (phone ? ' full' : '')}
      aria-label={'Chat with ' + t.label}
    >
      <header>
        {phone && (
          <button className="icon" aria-label="Back to inbox" onClick={back}>
            <ChevronLeft size={22} />
          </button>
        )}
        <div className="grow">
          <strong>{t.label}</strong>
          <small className={waiting && soon(t) ? 'soon' : ''}>
            {t.stopped
              ? 'Opted out'
              : waiting
                ? timeLeft(t)
                : t.paused
                  ? 'Automations off'
                  : open
                    ? names[t.channel]
                    : 'Can’t write until they message you'}
          </small>
        </div>
        <button className="icon" aria-label="More" onClick={() => showMenu(true)}>
          <Ellipsis size={20} />
        </button>
      </header>
      <div className="history" ref={log} tabIndex={0} aria-label="Messages">
        <div>
          {events.map((e, i) => (
            <Fragment key={e.id}>
              {(!i || day(events[i - 1].occurred) !== day(e.occurred)) && (
                <p className="chatNote">{day(e.occurred)}</p>
              )}
              <Line e={e} rule={ws.rules.find((r) => r.id === e.rule_id)?.name} />
            </Fragment>
          ))}
        </div>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!open || !body.trim() || tooLong) return
          void run(async () => {
            await api('manual', { id: t.id, reply: body, request: crypto.randomUUID(), seen })
            // What they typed while it was going out stays.
            if (kept[t.id] === body) set('')
            void load()
          })
        }}
      >
        {!open ? (
          <p>
            {t.stopped
              ? 'They asked to stop getting messages. You can write again after they send START.'
              : t.last_dm
                ? `Instagram lets you write for ${t.channel === 'tiktok' ? 48 : 24} hours after their last message. If they write again, they show up under Waiting for you.`.replace(
                    'Instagram',
                    names[t.channel],
                  )
                : 'They only commented. You can write here once they send you a message.'}
          </p>
        ) : (
          <>
            {waiting ? (
              <div className="line spread">
                <small>Nothing to say?</small>
                <button
                  type="button"
                  className="text"
                  onClick={() => {
                    const before = t.handled ?? null
                    void run(
                      async () => {
                        await api('handled', { id: t.id, at: seen })
                        next()
                      },
                      'Removed from Waiting for you.',
                      () =>
                        void run(async () => {
                          await api('handled', { id: t.id, at: before })
                        }),
                    )
                  }}
                >
                  No answer needed
                </button>
              </div>
            ) : t.paused ? (
              <div className="line spread">
                <small>Automations are off for this person.</small>
                <button type="button" className="text" onClick={() => pause(false)}>
                  Turn on
                </button>
              </div>
            ) : (
              quiet > 0 && (
                <div className="line spread">
                  <small>
                    Automations won’t answer their messages for {plural(Math.min(quiet, 30), 'minute')}.
                  </small>
                  <button type="button" className="text" onClick={() => pause(true)}>
                    Keep off
                  </button>
                </div>
              )
            )}
            <div className="write">
              <SavedReplies
                icon
                texts={['']}
                fits={(s) => bytes(body.trim() + '\n' + s) <= 1000}
                set={([s]) => {
                  set(body.trim() ? body.trimEnd() + '\n' + s : s)
                  field.current?.focus()
                }}
              />
              <textarea
                ref={field}
                rows={1}
                aria-label="Your reply"
                aria-invalid={tooLong}
                dir="auto"
                placeholder="Write an answer"
                value={body}
                // Enter sends where there is a real keyboard; on a phone it is a new line.
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
                  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return
                  e.preventDefault()
                  if (body.trim()) e.currentTarget.form?.requestSubmit()
                }}
                onChange={(e) => set(e.target.value)}
              />
              <button className="primary" aria-label="Send reply" disabled={!body.trim() || tooLong}>
                <Send size={18} />
              </button>
            </div>
            {tooLong && <small className="soon">Too long to send. Shorten it a little.</small>}
          </>
        )}
      </form>
      {menu && (
        <Sheet title={t.label} close={() => showMenu(false)}>
          <div className="sheetRows">
            <button
              onClick={() => {
                showMenu(false)
                pause(!t.paused)
              }}
            >
              {t.paused ? 'Turn automations on for them' : 'Turn automations off for them'}
            </button>
            <button
              className="bad"
              onClick={() => {
                if (
                  !confirm(
                    'Erase history and preferences for this contact, including any opt-out? This cannot be undone.',
                  )
                )
                  return
                showMenu(false)
                void run(async () => {
                  await api('erase', { id: t.id })
                  set('')
                  next()
                })
              }}
            >
              Erase this chat
            </button>
          </div>
        </Sheet>
      )}
    </section>
  )
}
// One event as a chat shows it: what they wrote, and what went back.
function Line({ e, rule }: { e: Item; rule?: string }) {
  const ours = ['manual', 'followup', 'public'].includes(e.kind)
  const hand = e.kind === 'manual'
  // A reply that was never sent is no part of the chat, unless the owner wrote it.
  const shown = !!e.reply && (hand || e.status !== 'skipped')
  // Why nothing went back, unless no automation was meant to answer it.
  const silent = !ours && !shown && !['No matching rule', 'Non-text message'].includes(e.reason ?? '')
  const caption = [
    hand ? '' : (e.action === 'public' ? 'Public reply, ' : '') + (rule ?? 'Automation deleted'),
    e.clicked && 'link opened',
    going(e)
      ? 'Sending…'
      : e.status === 'accepted'
        ? hand && 'Sent ' + clock(e.occurred)
        : [outcomes[e.status] ?? e.status, why(e.reason, e.kind)].filter(Boolean).join('. '),
  ]
    .filter(Boolean)
    .join(', ')
  return (
    <>
      {e.kind === 'tap' ? (
        <p className="chatNote">{inbound(e)}</p>
      ) : (
        !ours && (
          <>
            <div className="bubble" dir="auto">
              {e.body || 'Photo or sticker'}
            </div>
            <small>{(e.kind === 'comment' ? 'Comment, ' : '') + clock(e.occurred)}</small>
          </>
        )
      )}
      {silent && e.reason && <small className="ours">{why(e.reason, e.kind)}</small>}
      {shown && (
        <>
          <div className={'bubble ' + (hand ? 'sent' : 'auto')} dir="auto">
            {e.reply}
            {e.message?.buttons?.map((b, i) => (
              <span key={i} className="bubbleButton">
                {b.title}
              </span>
            ))}
          </div>
          <small
            className={
              'ours' + (e.status === 'failed' || (hand && e.status === 'skipped') ? ' soon' : '')
            }
          >
            {caption}
          </small>
        </>
      )}
    </>
  )
}
