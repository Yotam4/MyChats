import { useEffect, useRef, useState } from 'react'
import { Inbox as Tray, Pause, Play, Send, Trash2, Activity as Chart } from 'lucide-react'
import {
  api,
  date,
  Empty,
  Icon,
  inbound,
  names,
  outcomes,
  Status,
  stepLine,
  why,
  type Workspace,
  type Task,
} from './shared'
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
export function Inbox({ ws, run, initial }: { ws: Workspace; run: Task; initial: string }) {
  const [picked, pick] = useState(initial)
  const [drafts, compose] = useState(kept)
  const [channel, change] = useState('')
  const latest = new Map<string, string>()
  for (const item of ws.events)
    // A follow-up that is waiting or was skipped has nothing to show.
    if (!latest.has(item.thread) && !(item.kind === 'followup' && !item.reply))
      latest.set(item.thread, item.body || item.reply || 'Non-text message')
  const [filter, find] = useState('')
  const list = ws.threads.filter(
    (t) => (!channel || t.channel === channel) && t.label.toLowerCase().includes(filter.toLowerCase()),
  )
  const t = picked ? list.find((t) => t.id === picked) : list[0]
  // The first one opens by itself, and stays open when a newer message moves another above it.
  useEffect(() => {
    if (!picked && t) pick(t.id)
  }, [picked, t?.id])
  const body = drafts[t?.id ?? ''] ?? ''
  function set(text: string) {
    if (t) compose((kept = { ...kept, [t.id]: text }))
  }
  // The field grows with the reply.
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const f = field.current
    if (!f) return
    f.style.height = 'auto'
    f.style.height = f.scrollHeight + 2 + 'px'
  }, [body, t?.id])
  const tooLong = new TextEncoder().encode(body).length > 1000
  const open = t?.last_dm && !t.stopped && windowOpen(t.channel, Date.parse(t.last_dm))
  if (!ws.threads.length)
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
            aria-label="Find a contact"
            type="search"
            placeholder="Find a contact"
            value={filter}
            onChange={(e) => {
              pick('')
              find(e.target.value)
            }}
          />
          <select
            aria-label="Inbox channel"
            value={channel}
            onChange={(e) => {
              change(e.target.value)
              pick('')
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
        <div className="contacts">
          {list.map((v) => (
            <button
              className={v.id === t?.id ? 'selected' : ''}
              key={v.id}
              onClick={() => {
                pick(v.id)
              }}
            >
              <Icon channel={v.channel} />
              <span>
                <b dir="auto">{v.label}</b>
                <small className="snippet" dir="auto">
                  {latest.get(v.id)}
                </small>
                <small>{v.stopped ? 'Opted out' : v.paused ? 'Paused' : date(v.updated)}</small>
              </span>
            </button>
          ))}
        </div>
      </div>
      {!t && (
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
                    pick(list.find((x) => x.id !== t.id)?.id ?? '')
                  })
              }}
            >
              <Trash2 size={16} />
            </button>
          </header>
          <div className="history">
            {ws.events
              .filter((e) => e.thread === t.id)
              .map((e) => (
                <div key={e.id} className="entry">
                  <small>
                    {date(e.occurred)} · {kind(e)}
                  </small>
                  {!['manual', 'tap', 'followup', 'public'].includes(e.kind) && (
                    <div className="bubble" dir="auto">
                      {e.body || 'Non-text message'}
                    </div>
                  )}
                  {e.reply && (
                    <div className="bubble sent" dir="auto">
                      {e.reply}
                    </div>
                  )}
                  <small>
                    {(e.kind === 'followup' && e.status === 'skipped'
                      ? [stepLine(e)]
                      : [stepLine(e), outcomes[e.status] ?? e.status, why(e.reason, e.kind)]
                    )
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </div>
              ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (open && body.trim() && !tooLong)
                void run(async () => {
                  await api('manual', { id: t.id, reply: body, request: crypto.randomUUID() })
                  set('')
                  pick(t.id)
                }, 'Reply queued. Automation paused.')
            }}
          >
            <div className="line">
              <textarea
                ref={field}
                rows={1}
                aria-label="Your reply"
                dir="auto"
                placeholder={open ? 'Write a private message' : 'They need to message you first'}
                disabled={!open}
                value={body}
                // Enter sends where there is a real keyboard; on a phone it is a new line.
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
                  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return
                  e.preventDefault()
                  if (body.trim()) e.currentTarget.form?.requestSubmit()
                }}
                onChange={(e) => {
                  pick(t.id)
                  set(e.target.value)
                }}
              />
              <button
                className="primary"
                aria-label="Send reply"
                disabled={!open || !body.trim() || tooLong}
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
