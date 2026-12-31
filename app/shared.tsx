import { useRef, useEffect, useLayoutEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CheckCircle2, X } from 'lucide-react'
import type { Rule, Channel } from '../supabase/functions/mychats/engine.ts'

export const endpoint = 'https://dvjqnqmxkwhqnqtoihkd.supabase.co/functions/v1/mychats'
// Webhooks run next to the database (Mumbai), not wherever Meta's servers are.
export const hookUrl = (channel: string) =>
  endpoint + '/hooks/' + channel + '?forceFunctionRegion=ap-south-1'
export const names = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok' }
export type Link = {
  channel: Channel
  label: string
  account: string
  configured: boolean
  connected: boolean
  expires: string | null
  issue: string | null
  instagram_login: 'unified' | 'legacy' | null
  signed_at: string | null
  verified_at: string | null
  received_at: string | null
  fields: string | null
  buttons_rejected: string | null
  follow_issue: string | null
}
export type Thread = {
  id: string
  label: string
  channel: Channel
  last_dm: string | null
  paused: boolean
  stopped: boolean
  updated: string
  // Missing while the server is older than this app.
  // What the owner has dealt with, up to here.
  handled?: string | null
  // The owner is chatting with them until then: automations leave their messages alone.
  quiet_until?: string | null
  // The last thing they wrote that nobody answered, while a reply is still allowed.
  asked?: string | null
  last?: { kind: string; body: string | null; reply: string | null; status: string; at: string } | null
}
export type Item = {
  // 'public': the reply went under the comment, not in a DM.
  action?: string
  id: string
  thread: string
  kind: string
  body: string
  reply: string
  status: string
  reason: string | null
  occurred: string
  created: string
  rule_id: string
  media: string
  outcome: string
  review_note: string | null
  step: 'open' | 'follow' | 'again' | 'final' | 'gate' | 'remind' | 'nudge' | 'other' | 'recheck' | null
  // Someone opened one of this message's tracked links.
  clicked?: boolean
  message?: { buttons?: { title: string }[] } | null
}
// The step a reply belongs to, in the person's path through an automation.
export const stepNames: Record<NonNullable<Item['step']>, string> = {
  open: 'Opening message',
  follow: 'Follow message',
  again: 'Follow message again',
  final: 'Link sent',
  gate: 'Checking follow',
  remind: 'Reminder',
  nudge: 'Nudge',
  other: 'Other comment',
  recheck: 'Follow check',
}
// What came in: a button tap reads as the tap, a follow-up as ours, anything else as its kind.
export const inbound = (e: Item) =>
  e.kind === 'tap'
    ? e.body
      ? 'Tapped “' + e.body + '”'
      : 'Tapped a button'
    : e.kind === 'followup'
      ? 'Follow-up'
      : e.kind === 'public'
        ? 'Public reply'
        : e.kind
// The line under an event: its step, a follow-up that was skipped and why, or a click.
export const stepLine = (e: Item) =>
  e.kind === 'followup' && e.status === 'skipped' && e.step
    ? stepNames[e.step] + ' skipped: ' + (e.reason ?? '').replace(/^./, (c) => c.toLowerCase())
    : [
        e.step && stepNames[e.step],
        // A comment answered in public only: the bubble was not a DM.
        e.kind === 'comment' && e.action === 'public' && e.reply && 'Public reply',
        e.clicked && 'Clicked',
      ]
        .filter(Boolean)
        .join(' · ')
export type Batch = {
  id: string
  media: string
  // Set when the catch-up is one post of a "catch up on everything" run.
  run: string | null
  caption: string
  // The word its caption asks people to comment, if any.
  asked: string
  posted: string | null
  status:
    | 'waiting'
    | 'scanning'
    | 'checking'
    | 'ready'
    | 'sending'
    | 'paused'
    | 'cancelled'
    | 'done'
    | 'failed'
  total: number
  scanned: number
  people: number
  checked: number
  dm_check: 'ok' | 'unavailable'
  unreadable: number
  issue: string | null
  public_enabled: boolean
  public_texts: string[]
  custom_reply: string | null
  rule_id: string | null
  since: string | null
  created: string
  finished: string | null
  // While the check runs: people who already have an answer, and people with none so far.
  found?: { answered: number; missed: number } | null
  // "status:action" → number of comments, e.g. "accepted:private".
  counts: Record<string, number>
}
export type Workspace = {
  email: string
  rules: (Rule & { id: string; draft?: Rule | null })[]
  connections: Link[]
  threads: Thread[]
  events: Item[]
  // How many people wait for an answer, on every page.
  waiting?: number
  // Missing while the server is older than this app.
  settings?: { reply_window_hours: number }
  batches?: Batch[]
  // Where the next poll picks up; `full` asks for a complete reload.
  cursor?: string
  full?: boolean
}
const newest = (a: string, b: string) => Date.parse(b) - Date.parse(a)
function byId<T extends { id: string }>(old: T[], fresh: T[]) {
  const all = new Map(old.map((x) => [x.id, x]))
  for (const x of fresh) all.set(x.id, x)
  return [...all.values()]
}
// Fold a poll's changes into what is on screen, keeping the same order and cap as a full load.
export function merge(prev: Workspace, next: Workspace): Workspace {
  return {
    ...next,
    events: byId(prev.events, next.events)
      .sort((a, b) => newest(a.created, b.created) || b.id.localeCompare(a.id))
      .slice(0, 500),
    threads: byId(prev.threads, next.threads).sort(
      (a, b) => newest(a.updated, b.updated) || b.id.localeCompare(a.id),
    ),
  }
}
// The words a person reads for how a message went, and why.
export const outcomes: Record<string, string> = {
  accepted: 'Sent',
  failed: 'Not sent',
  skipped: 'No reply',
  queued: 'Waiting to send',
  sending: 'Sending',
  unknown: 'Not confirmed',
}
export const why = (reason: string | null, kind = '') => {
  const code = /^Provider rejected request \((.+?)\)/.exec(reason ?? '')?.[1]
  // 1 is what a second private reply to the same comment gets (a finer code may follow it).
  if (code?.split('/')[0] === '1' && kind === 'comment')
    return 'Refused. Another app may have answered this comment first'
  if (code) return 'Refused (code ' + code + '). If this repeats, check the connection in Channels'
  return reason === 'No matching rule' ? 'No automation for this' : (reason ?? '')
}
// `undo` puts an Undo button on the message.
export type Task = (action: () => Promise<void>, success?: string, undo?: () => void) => Promise<void>
export const date = (s: string) =>
  new Date(s).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
export function usable(c?: Link) {
  return (
    c?.connected &&
    (c.channel === 'tiktok' || !!c.verified_at || !!c.received_at) &&
    !c.issue &&
    (!c.expires || Date.parse(c.expires) > Date.now())
  )
}
// One sign-in shared by every tab. It lasts until sign-out: an expired access token is
// swapped for a new one with the refresh token, like Supabase's own client does.
// `id` names one sign-in and survives renewals; the tokens rotate.
type Session = { access: string; refresh: string; id: string }
const KEY = 'mychats.session'
export const session = {
  get(): Session | null {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null')
      // `refresh` is empty while the server is older than this app: no silent renewal then.
      return s?.access && s?.id ? { ...s, refresh: s.refresh ?? '' } : null
    } catch {
      return null
    }
  },
  set(s: Session) {
    localStorage.setItem(KEY, JSON.stringify({ access: s.access, refresh: s.refresh, id: s.id }))
  },
  clear() {
    localStorage.removeItem(KEY)
  },
}
async function post(action: string, body: string, token: string | null) {
  const answer = fetch(endpoint + '/' + action, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body,
    signal: AbortSignal.timeout(action === 'callback' ? 40000 : 25000),
  })
  // The browser's own words for this ("Failed to fetch") tell nobody what to do.
  return answer.catch((e) => {
    throw Error(
      e?.name === 'TimeoutError'
        ? 'This is taking too long. Refresh to see if it went through.'
        : 'No connection. Check your internet and try again.',
    )
  })
}
// Renew once for every request and tab that saw the same expired token. Refresh tokens
// rotate, so two tabs renewing the same one at once would sign each other out.
async function renew(expired: string): Promise<string | null> {
  const work = async () => {
    const current = session.get()
    if (!current?.refresh) return null
    if (current.access !== expired) return current.access
    const r = await post('refresh', JSON.stringify({ refresh: current.refresh }), null)
    // A refusal ends the sign-in; an outage or rate limit keeps it for the next try.
    if (r.status === 400 || r.status === 401 || r.status === 403) {
      session.clear()
      return null
    }
    if (!r.ok) throw Error('Unable to reach MyChats.')
    const next = (await r.json()) as Session
    session.set({ ...next, id: current.id })
    return next.access
  }
  return navigator.locks ? navigator.locks.request('mychats-session', work) : work()
}
export async function api<T = unknown>(action: string, body: unknown = {}): Promise<T> {
  const anonymous = action === 'password-request' || action === 'password-reset'
  const payload = JSON.stringify(body)
  let token = anonymous ? null : (session.get()?.access ?? null)
  const signedIn = !!token
  let r = await post(action, payload, token)
  if (r.status === 401 && token) {
    // The request was refused before doing anything, so sending it again is safe.
    token = await renew(token)
    if (token) r = await post(action, payload, token)
  }
  const data = await r.json()
  if (!r.ok) {
    if ((r.status === 401 || r.status === 403) && signedIn) {
      session.clear()
      window.dispatchEvent(new Event('expired'))
    }
    throw Error(data.error || 'Unable to reach MyChats.')
  }
  return data
}
export function Logo() {
  return (
    <div className="brand">
      <img width="36" src="/mark.svg" alt="" />
      MyChats
    </div>
  )
}
export function Icon({ channel }: { channel: Channel }) {
  return (
    <span className={'provider ' + channel} aria-label={names[channel]}>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        {channel === 'instagram' ? (
          <g stroke="white" strokeWidth="2">
            <rect x="3" y="3" width="18" height="18" rx="5" />
            <circle cx="12" cy="12" r="4" />
            <circle cx="17.3" cy="6.8" r=".45" />
          </g>
        ) : channel === 'facebook' ? (
          <path
            fill="white"
            d="M14 23v-9h3l.7-4H14V8c0-1.1.3-2 2-2h2V2.5C12 .8 10 4 10 7.3V10H7v4h3v9z"
          />
        ) : (
          <path fill="white" d="M14 2h3q0 5 5 5v4q-3 0-5-2v7a7 7 0 1 1-8-7v4a3 3 0 1 0 4 3V2z" />
        )}
      </svg>
    </span>
  )
}
export function Empty({
  title,
  children,
  icon,
}: {
  title: string
  children: ReactNode
  icon: ReactNode
}) {
  return (
    <div className="empty">
      <div className="emptyIcon">{icon}</div>
      <h3>{title}</h3>
      {children}
    </div>
  )
}
// The phone's Back button closes what is open on top of a page before it leaves the page. One
// history entry stands for everything open: Back uses it up, closing by hand takes it away.
const layers: { current: () => void }[] = []
// Our own history.back(), not the person's: nothing is to close.
let own = false
const onLayer = () => !!history.state?.layer
export function useBack(open: boolean, close: () => void) {
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!open) return
    const layer = { current: () => latest.current() }
    layers.push(layer)
    if (!onLayer()) history.pushState({ ...history.state, layer: true }, '')
    return () => {
      layers.splice(layers.indexOf(layer), 1)
      // Not when another one opens in its place.
      setTimeout(() => {
        if (own || layers.length || !onLayer()) return
        own = true
        history.back()
      })
    }
  }, [open])
}
// Back was pressed but the page can't follow now: return to where they were.
export function undoBack(address: string) {
  own = true
  history.forward()
  // Nothing was ahead (they had pressed Forward): put the address right instead.
  setTimeout(() => {
    if (!own) return
    own = false
    history.replaceState({}, '', address)
  }, 400)
}
// Back was pressed: true when something open took it. While a request runs, nothing closes:
// "Go live" must not finish behind an editor they think they left.
export function backClosed(busy: boolean) {
  const top = layers.at(-1)
  if (own) {
    own = false
    // Something opened while that was on its way: it needs its entry back.
    if (top && !onLayer()) history.pushState({ ...history.state, layer: true }, '')
    return true
  }
  if (!top || onLayer()) return false
  const modal = document.querySelector<HTMLDialogElement>('dialog[open]')
  if (busy) {
    // Only the entry below comes back.
  } else if (modal) {
    // Like Escape: a sheet with an unsaved edit asks first.
    if (modal.dispatchEvent(new Event('cancel', { cancelable: true }))) modal.close()
  } else top.current()
  // Still something open (an edit they chose to keep, a page under a sheet): Back works again.
  setTimeout(() => {
    if (layers.length && !onLayer()) history.pushState({ ...history.state, layer: true }, '')
  })
  return true
}
// A native modal (Saved replies) is open above: the keys are its own.
const covered = () => !!document.querySelector('dialog[open]')
export function Dialog({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}) {
  const panel = useRef<HTMLDivElement>(null)
  useBack(true, onClose)
  useEffect(() => {
    const dialog = panel.current!
    const before = document.activeElement
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (!dialog.contains(before)) dialog.querySelector('button')?.focus()
    function keepFocus(e: KeyboardEvent) {
      if (e.key !== 'Tab' || covered()) return
      const elements = Array.from(
        dialog.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary'),
      ).filter((node) => !node.matches(':disabled') && node.getClientRects().length)
      const first = elements[0],
        last = elements.at(-1)
      if (
        !dialog.contains(document.activeElement) ||
        document.activeElement === (e.shiftKey ? first : last)
      ) {
        e.preventDefault()
        ;(e.shiftKey ? last : first)?.focus()
      }
    }
    document.addEventListener('keydown', keepFocus)
    return () => {
      document.body.style.overflow = overflow
      document.removeEventListener('keydown', keepFocus)
      if (before instanceof HTMLElement) before.focus()
    }
  }, [])
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !covered()) onClose()
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [onClose])
  return (
    <div className="scrim">
      <div
        className={'dialog ' + (wide ? 'wide' : '')}
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <h2>{title}</h2>
          <button className="icon" onClick={onClose} aria-label="Close">
            <X />
          </button>
        </header>
        {children}
      </div>
    </div>
  )
}
// A panel from the bottom on a phone, in the middle on a computer. `plain`: the content has
// its own heading.
export function Sheet({
  title,
  close,
  plain,
  children,
}: {
  title: string
  close: () => void
  plain?: boolean
  children: ReactNode
}) {
  const box = useRef<HTMLDialogElement>(null)
  useBack(true, close)
  useLayoutEffect(() => {
    const d = box.current
    d?.showModal()
    // Closed before it goes, so focus returns to what opened it.
    return () => d?.close()
  }, [])
  return createPortal(
    <dialog
      ref={box}
      className="savedSheet"
      aria-label={title}
      onClose={close}
      onClick={(e) => e.target === box.current && box.current.close()}
    >
      <div className="savedHead">
        {plain ? <span /> : <h2>{title}</h2>}
        <button className="icon" aria-label="Close" onClick={() => box.current?.close()}>
          <X size={20} />
        </button>
      </div>
      <div className="savedBody">{children}</div>
    </dialog>,
    document.body,
  )
}
export function Status({
  active,
  bad,
  children,
}: {
  active?: boolean
  bad?: boolean
  children: ReactNode
}) {
  return (
    <span className={'status ' + (active ? 'active' : bad ? 'bad' : '')}>
      {active ? <CheckCircle2 size={13} /> : <i />}
      {children}
    </span>
  )
}
