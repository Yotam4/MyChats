import { useRef, useEffect, type ReactNode } from 'react'
import { CheckCircle2, X } from 'lucide-react'
import type { Rule, Channel, WebsiteButton } from '../supabase/functions/mychats/engine.ts'

export const endpoint = 'https://dvjqnqmxkwhqnqtoihkd.supabase.co/functions/v1/mychats'
export const names = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok' }
export type Link = {
  channel: Channel
  scope?: string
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
}
export type Thread = {
  snippet?: string
  id: string
  label: string
  channel: Channel
  last_dm: string | null
  paused: boolean
  stopped: boolean
  updated: string
}
export type Item = {
  rule_name?: string
  related?: boolean
  id: string
  thread: string
  kind: string
  body: string
  reply: string
  unlock_button?: WebsiteButton | null
  status: string
  reason: string | null
  occurred: string
  rule_id: string
  media: string
  outcome: string
  review_note: string | null
}
export type Boundary = { id: string; time: string; priority?: number }
export type Workspace = {
  view?: string
  next?: Boundary | null
  followUnlock?: boolean
  followOpeningButton?: boolean
  followWebsiteButton?: boolean
  email: string
  rules: (Rule & { accepted: number })[]
  connections: Link[]
  threads: Thread[]
  events: Item[]
}
export type Task = (action: () => Promise<void>, success?: string) => Promise<void>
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
export class ApiError extends Error {
  constructor(
    message: string,
    readonly loginIssue?: unknown,
  ) {
    super(message)
  }
}
export async function api<T = unknown>(
  action: string,
  body: unknown = {},
  signal?: AbortSignal,
): Promise<T> {
  const token =
    action === 'password-request' || action === 'password-reset'
      ? null
      : sessionStorage.getItem('session')
  const r = await fetch(endpoint + '/' + action, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(body),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(25000)])
      : AbortSignal.timeout(action === 'callback' ? 40000 : 25000),
  })
  const data = await r.json()
  if (!r.ok) {
    if ((r.status === 401 || r.status === 403) && token) {
      sessionStorage.removeItem('session')
      window.dispatchEvent(new Event('expired'))
    }
    throw new ApiError(data.error || 'Unable to reach MyChats.', data.loginIssue)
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
  useEffect(() => {
    const dialog = panel.current!
    const before = document.activeElement
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (!dialog.contains(before)) dialog.querySelector('button')?.focus()
    function keepFocus(e: KeyboardEvent) {
      if (e.key !== 'Tab') return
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
      if (e.key === 'Escape') onClose()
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
export function Status({ active, children }: { active?: boolean; children: ReactNode }) {
  return (
    <span className={'status ' + (active ? 'active' : '')}>
      {active ? <CheckCircle2 size={13} /> : <i />}
      {children}
    </span>
  )
}
