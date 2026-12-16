import { usePage } from './Paging'
import { useEffect, useState } from 'react'
import { Inbox as Tray, Pause, Play, Send, Trash2, Activity as Chart, RefreshCw } from 'lucide-react'
import { api, date, Empty, Icon, names, Status, usable, type Workspace, type Task } from './shared'
import { windowOpen } from '../supabase/functions/mychats/engine'
import { instagramHandle } from '../supabase/functions/mychats/providers'

function FollowStatus({ id }: { id: string | null }) {
  const he = /^he\b/i.test(navigator.language)
  const labels = he
    ? { yes: 'עוקב', no: 'לא עוקב', unknown: 'לא ניתן לאמת', checking: 'בודק…' }
    : { yes: 'Follows', no: 'Does not follow', unknown: 'Could not verify', checking: 'Checking…' }
  const [attempt, refresh] = useState(0)
  const [state, set] = useState<keyof typeof labels>(id ? 'checking' : 'unknown')
  useEffect(() => {
    if (!id) return
    let current = true
    void api<{ follows: unknown }>('instagram-follow', { id })
      .then((data) => {
        if (current) set(data.follows === true ? 'yes' : data.follows === false ? 'no' : 'unknown')
      })
      .catch(() => {
        if (current) set('unknown')
      })
    return () => {
      current = false
    }
  }, [id, attempt])
  const retry = he ? 'רענון מצב המעקב' : 'Refresh follow status'
  return (
    <div className="followStatus" lang={he ? 'he' : 'en'} dir={he ? 'rtl' : 'ltr'}>
      <span
        role="status"
        aria-label={he ? 'מצב המעקב' : 'Follow status'}
        className={state === 'yes' ? 'status active' : 'status'}
      >
        <i />
        {labels[state]}
      </span>
      <bdi dir="ltr">@{instagramHandle}</bdi>
      {id && (
        <button
          className="icon"
          type="button"
          aria-label={retry}
          title={retry}
          disabled={state === 'checking'}
          onClick={() => {
            set('checking')
            refresh((n) => n + 1)
          }}
        >
          <RefreshCw size={15} />
        </button>
      )}
    </div>
  )
}
export function Activity({ ws }: { ws: Workspace }) {
  const [state, filter] = useState('')
  const { data, controls, loading } = usePage(ws, 'Activity', { state })
  const people = new Map(data.threads.map((t) => [t.id, t]))
  return (
    <div className="stack">
      <div className="line spread">
        <p>Recorded interactions · 30-day retention</p>
        <select aria-label="Filter outcomes" value={state} onChange={(e) => filter(e.target.value)}>
          <option value="">All outcomes</option>
          {['accepted', 'failed', 'skipped', 'queued', 'sending', 'unknown'].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </div>
      <section className="panel">
        {loading ? null : !data.events.length ? (
          <Empty title="No activity here" icon={<Chart />}>
            <p>Inbound events and their outcomes will appear here.</p>
          </Empty>
        ) : (
          data.events.map((e) => {
            const thread = people.get(e.thread)
            return (
              <div className="ruleRow" key={e.id}>
                {thread && <Icon channel={thread.channel} />}
                <div className="grow">
                  <b>
                    {thread?.label || 'Contact'} · {e.kind}
                  </b>
                  <small>{e.reason || e.rule_name || 'Manual response'}</small>
                </div>
                <small>{date(e.occurred)}</small>
                <Status active={e.status === 'accepted'}>{e.status}</Status>
              </div>
            )
          })
        )}
      </section>
      {controls}
    </div>
  )
}
export function Inbox({ ws, run, initial }: { ws: Workspace; run: Task; initial: string }) {
  const [picked, pick] = useState(initial)
  const [draft, compose] = useState({ thread: '', text: '' })
  const [channel, change] = useState('')
  const [filter, find] = useState('')
  const {
    data: { threads: list },
    controls,
    loading,
  } = usePage(ws, 'Inbox', { query: filter, channel })
  const target = picked || list[0]?.id
  const messages = usePage(ws, 'Messages', { thread: target }, !target)
  const t = target
    ? (list.find((v) => v.id === target) ?? messages.data.threads.find((v) => v.id === target))
    : undefined
  const body = draft.thread === t?.id ? draft.text : ''
  function set(text: string) {
    compose({ text, thread: t?.id ?? '' })
  }
  const open = t?.last_dm && !t.stopped && windowOpen(t.channel, Date.parse(t.last_dm))
  const ig = ws.connections.find((c) => c.channel === 'instagram')
  const followId =
    t?.channel === 'instagram' &&
    t.last_dm &&
    !t.stopped &&
    ig?.instagram_login === 'unified' &&
    usable(ig)
      ? t.id
      : null
  if (!ws.threads.length && !picked && ws.view === 'Inbox')
    return (
      <section className="panel">
        <Empty icon={<Tray />} title="Your inbox is clear">
          <p>Comments and messages will appear here when a connected account receives them.</p>
        </Empty>
      </section>
    )
  return (
    <div className="panel inbox">
      <div className="threadList">
        <div className="contactSearch">
          <input
            maxLength={120}
            aria-label="Find a contact"
            type="search"
            placeholder="Find a contact"
            value={filter}
            onChange={(e) => {
              pick('')
              find(e.target.value)
              set('')
            }}
          />
          <select
            aria-label="Inbox channel"
            value={channel}
            onChange={(e) => {
              change(e.target.value)
              pick('')
              set('')
            }}
          >
            <option value="">All channels</option>
            {ws.connections
              .filter((c) => c.connected)
              .map((c) => (
                <option key={c.channel} value={c.channel}>
                  {names[c.channel]}
                </option>
              ))}
          </select>
        </div>
        {controls}
        <div className="contacts">
          {list.map((v) => (
            <button
              className={v.id === t?.id ? 'selected' : ''}
              key={v.id}
              onClick={() => {
                pick(v.id)
                set('')
              }}
            >
              <Icon channel={v.channel} />
              <span>
                <b dir="auto">{v.label}</b>
                <small className="snippet" dir="auto">
                  {v.snippet || 'Non-text message'}
                </small>
                <small>{v.stopped ? 'Opted out' : v.paused ? 'Manual' : date(v.updated)}</small>
              </span>
            </button>
          ))}
        </div>
      </div>
      {!t && !loading && (
        <Empty title={list.length ? 'Select a conversation' : 'No matching contacts'} icon={<Tray />}>
          <p>
            {list.length ? 'The selected conversation is unavailable.' : 'Try another name or channel.'}
          </p>
        </Empty>
      )}
      {t && (
        <div className="thread">
          <header>
            <div className="grow">
              <strong>{t.label}</strong>
              <small>
                {names[t.channel]} ·{' '}
                {t.stopped ? 'Opted out' : open ? 'Reply window open' : 'Waiting for a new DM'}
              </small>
            </div>
            <button
              onClick={() =>
                void run(async () => {
                  await api('pause', { id: t.id, paused: !t.paused })
                })
              }
            >
              {t.paused ? <Play size={14} /> : <Pause size={14} />}
              {t.paused ? 'Resume' : 'Take over'}
            </button>
            <button
              className="icon"
              aria-label="Erase conversation"
              onClick={() => {
                if (
                  confirm(
                    'Erase history and preferences for this contact, including any opt-out? This cannot be undone.',
                  )
                )
                  void run(async () => {
                    await api('erase', { id: t.id })
                    set('')
                    pick('')
                  })
              }}
            >
              <Trash2 size={16} />
            </button>
            {t.channel === 'instagram' && (
              <FollowStatus key={`${t.id}:${t.last_dm}:${!!followId}`} id={followId} />
            )}
          </header>
          <div className="history">
            {messages.data.events
              .filter((e) => e.thread === t.id)
              .map((e) => (
                <div key={e.id} className="entry">
                  <small>
                    {date(e.occurred)} · {e.kind}
                  </small>
                  {e.kind !== 'manual' && (
                    <div className="bubble" dir="auto">
                      {e.body || 'Non-text message'}
                    </div>
                  )}
                  {e.reply && (
                    <div className="bubble sent" dir="auto">
                      {e.reply}
                      {e.unlock_button && (
                        <div className="sentWebsite">
                          <bdi>{e.unlock_button.title}</bdi>
                          <div dir="ltr">{e.unlock_button.url}</div>
                        </div>
                      )}
                    </div>
                  )}
                  <small>
                    {e.status}
                    {e.reason ? ' · ' + e.reason : ''}
                  </small>
                </div>
              ))}
            {messages.controls}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (open && body.trim())
                void run(async () => {
                  await api('manual', { id: t.id, reply: body, request: crypto.randomUUID() })
                  set('')
                  pick(t.id)
                }, 'Reply queued. Automation paused.')
            }}
          >
            <div className="line">
              <input
                dir="auto"
                placeholder={open ? 'Write a private message' : 'Waiting for an eligible DM'}
                disabled={!open}
                value={body}
                onChange={(e) => {
                  pick(t.id)
                  set(e.target.value)
                }}
              />
              <button
                className="primary"
                aria-label="Send reply"
                disabled={!open || !body.trim() || new TextEncoder().encode(body).length > 1000}
              >
                <Send size={17} />
              </button>
            </div>
            <small>Sending a reply pauses automation until you resume it.</small>
          </form>
        </div>
      )}
    </div>
  )
}
