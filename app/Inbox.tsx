import { useState } from 'react'
import { Inbox as Tray, Pause, Play, Send, Trash2, Activity as Chart } from 'lucide-react'
import { api, date, Empty, Icon, names, Status, type Workspace, type Task } from './shared'
import { windowOpen } from '../supabase/functions/mychats/engine'
export function Activity({ ws }: { ws: Workspace }) {
  const [state, filter] = useState('')
  return (
    <div className="stack">
      <div className="line spread">
        <p>Latest 500 interactions · 30-day retention</p>
        <select aria-label="Filter outcomes" value={state} onChange={(e) => filter(e.target.value)}>
          <option value="">All outcomes</option>
          {['accepted', 'failed', 'skipped', 'queued', 'sending', 'unknown'].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </div>
      <section className="panel">
        {!ws.events.filter((e) => !state || e.status === state).length ? (
          <Empty title="No activity here" icon={<Chart />}>
            <p>Inbound events and their outcomes will appear here.</p>
          </Empty>
        ) : (
          ws.events
            .filter((e) => !state || e.status === state)
            .map((e) => {
              const thread = ws.threads.find((t) => t.id === e.thread)
              return (
                <div className="ruleRow" key={e.id}>
                  {thread && <Icon channel={thread.channel} />}
                  <div className="grow">
                    <b>
                      {thread?.label || 'Contact'} · {e.kind}
                    </b>
                    <small>
                      {e.reason || ws.rules.find((r) => r.id === e.rule_id)?.name || 'Manual response'}
                    </small>
                  </div>
                  <small>{date(e.occurred)}</small>
                  <Status active={e.status === 'accepted'}>{e.status}</Status>
                </div>
              )
            })
        )}
      </section>
    </div>
  )
}
export function Inbox({ ws, run, initial }: { ws: Workspace; run: Task; initial: string }) {
  const [picked, pick] = useState(initial)
  const [body, set] = useState('')
  const [filter, find] = useState('')
  const list = ws.threads.filter((t) => t.label.toLowerCase().includes(filter.toLowerCase()))
  const t = list.find((t) => t.id === picked) ?? list[0]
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
        <input
          type="search"
          placeholder="Find a contact"
          value={filter}
          onChange={(e) => {
            find(e.target.value)
            set('')
          }}
        />
        {list.map((v) => (
          <button
            className={v.id === t.id ? 'selected' : ''}
            key={v.id}
            onClick={() => {
              pick(v.id)
              set('')
            }}
          >
            <Icon channel={v.channel} />
            <span>
              {v.label}
              <small>{v.stopped ? 'Opted out' : v.paused ? 'Manual' : date(v.updated)}</small>
            </span>
          </button>
        ))}
      </div>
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
          </header>
          <div className="history">
            {ws.events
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
                    </div>
                  )}
                  <small>
                    {e.status}
                    {e.reason ? ' · ' + e.reason : ''}
                  </small>
                </div>
              ))}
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
