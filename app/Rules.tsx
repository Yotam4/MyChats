import { useEffect, useState } from 'react'
import {
  CirclePlay,
  MessageCircle,
  Plus,
  Search,
  Trash2,
  Workflow,
  ArrowRight,
  Pencil,
} from 'lucide-react'
import {
  channels,
  matches,
  command,
  normalize,
  type Channel,
  type Rule,
} from '../supabase/functions/mychats/engine'
import { api, Dialog, Empty, Icon, names, usable, type Task, type Workspace } from './shared'
const fresh: Rule = {
  name: '',
  mode: 'phrase',
  channel: 'instagram',
  trigger: 'comment',
  priority: 50,
  keywords: [],
  exclusions: [],
  media: '',
  reply: '',
}
const split = (s: string) =>
  s
    .split(/[,،\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
type Media = { id: string; caption: string; date: string; url: string }
function Editor({
  initial,
  ws,
  close,
  run,
}: {
  initial: Rule
  ws: Workspace
  close: () => void
  run: Task
}) {
  const [r, set] = useState(initial)
  const [keys, setKeys] = useState(initial.keywords.join(', '))
  const [exclude, setExclude] = useState(initial.exclusions.join(', '))
  const [test, setTest] = useState('')
  const [items, setItems] = useState<Media[]>([])
  const [problem, warn] = useState('')
  const ready = usable(ws.connections.find((c) => c.channel === r.channel))
  const comment = r.trigger === 'comment'
  useEffect(() => {
    if (!comment || !ready) return
    api<{ items: Media[] }>('media')
      .then((v) => setItems(v.items))
      .catch((e) => warn(e.message))
  }, [comment, ready])
  function patch(d: Partial<Rule>) {
    set({ ...r, ...d })
  }
  const rule = { ...r, keywords: split(keys), exclusions: split(exclude) }
  const bytes = new TextEncoder().encode(r.reply).length
  const hit = matches(rule, test) && (comment || !command(test))
  function save() {
    void run(async () => {
      if (!rule.keywords.length || ![...rule.keywords, ...rule.exclusions].every((s) => normalize(s)))
        throw Error('Enter at least one valid keyword. Separate phrases with commas.')
      await api('save', { rule })
      close()
    }, 'Rule saved. Enable it when you’re ready.')
  }
  return (
    <Dialog title={r.id ? 'Edit automation' : 'New automation'} onClose={close} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <div className="builder">
          <div className="stack">
            <label>
              Automation name
              <input
                autoFocus
                required
                maxLength={80}
                value={r.name}
                onChange={(e) => patch({ name: e.target.value })}
                placeholder="Give this rule a name"
              />
            </label>
            <div className="pair">
              <label>
                Channel
                <select
                  value={r.channel}
                  onChange={(e) =>
                    patch({
                      channel: e.target.value as Channel,
                      trigger: e.target.value === 'instagram' ? 'comment' : 'dm',
                      media: '',
                    })
                  }
                >
                  {channels.map((k) => (
                    <option key={k} value={k}>
                      {names[k]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                When someone
                <select
                  value={r.trigger}
                  onChange={(e) => patch({ trigger: e.target.value as Rule['trigger'], media: '' })}
                >
                  {r.channel === 'instagram' && <option value="comment">Comments on media</option>}
                  <option value="dm">Sends a DM</option>
                </select>
              </label>
            </div>
            {comment && (
              <label>
                Post or Reel
                <select value={r.media} onChange={(e) => patch({ media: e.target.value })}>
                  <option value="">All eligible posts and Reels</option>
                  {r.media && !items.some((i) => i.id === r.media) && (
                    <option value={r.media}>{r.media}</option>
                  )}
                  {items.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.date?.slice(0, 10)} · {i.caption || i.id}
                    </option>
                  ))}
                </select>
                <small>
                  {problem ||
                    (!ready
                      ? 'Connect Instagram to pick a specific post.'
                      : 'Your 50 most recent media items appear here.')}
                </small>
              </label>
            )}
            <div className="pair">
              <label>
                Match
                <select value={r.mode} onChange={(e) => patch({ mode: e.target.value as Rule['mode'] })}>
                  <option value="phrase">Whole word or phrase</option>
                  <option value="exact">Exact text</option>
                </select>
              </label>
              <label>
                Priority · highest wins
                <input
                  required
                  type="number"
                  min={0}
                  max={100}
                  value={r.priority}
                  onChange={(e) => patch({ priority: Number(e.target.value) })}
                />
              </label>
            </div>
            <label>
              Keywords
              <input
                required
                dir="auto"
                value={keys}
                onChange={(e) => setKeys(e.target.value)}
                placeholder="Separate words or phrases with commas"
              />
            </label>
            <label>
              Exclude words or phrases
              <input
                dir="auto"
                value={exclude}
                onChange={(e) => setExclude(e.target.value)}
                placeholder="Optional"
              />
            </label>
            <label>
              Private reply
              <textarea
                required
                rows={4}
                dir="auto"
                placeholder="Write the message to send"
                value={r.reply}
                onChange={(e) => patch({ reply: e.target.value })}
              />
              <small className={bytes > 1000 ? 'error' : ''}>{bytes} / 1,000 UTF-8 bytes</small>
            </label>
          </div>
          <aside className="preview stack">
            <div className="line">
              <CirclePlay size={19} />
              <h3>Test this rule</h3>
            </div>
            <p>Check the wording on this trigger without sending a message.</p>
            <input
              aria-label="Test input"
              placeholder={comment ? 'Type a comment' : 'Type a DM'}
              dir="auto"
              value={test}
              onChange={(e) => setTest(e.target.value)}
            />
            {test && (
              <>
                <small>
                  {hit
                    ? 'Matches this rule'
                    : !comment && command(test)
                      ? 'Inbox command takes priority'
                      : 'No match'}
                </small>
                {hit && (
                  <div className="bubble sent" dir="auto">
                    {r.reply || 'Enter a private reply'}
                  </div>
                )}
              </>
            )}
            <p className="note">
              {comment
                ? 'One private reply per person and post. Further DMs require a response.'
                : 'Only eligible inbound messages can trigger a reply. Handled or opted-out contacts stay paused.'}
            </p>
          </aside>
        </div>
        <footer>
          {r.id && !r.enabled && (
            <button
              type="button"
              className="danger"
              onClick={() => {
                if (confirm('Delete this rule?'))
                  void run(async () => {
                    await api('delete', r)
                    close()
                  }, 'Rule deleted.')
              }}
            >
              <Trash2 size={16} /> Delete
            </button>
          )}
          <span>{r.enabled ? 'Saving pauses this rule.' : 'Saved rules start off.'}</span>
          <button className="primary" disabled={bytes > 1000}>
            Save rule
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
export default function Rules({ ws, run, setup }: { ws: Workspace; run: Task; setup: () => void }) {
  const [edit, set] = useState<Rule | null>(null)
  const [search, find] = useState('')
  const [filter, select] = useState('')
  const list = ws.rules.filter(
    (r) =>
      (!filter || r.channel === filter) &&
      [r.name, ...r.keywords].join(' ').toLowerCase().includes(search.toLowerCase()),
  )
  const connected = ws.connections.some((c) => usable(c))
  return (
    <div className="stack">
      {!connected && (
        <div className="callout">
          <div>
            <strong>Connect your first account</strong>
            <p>Authorize a channel to start receiving comments and messages.</p>
          </div>
          <button onClick={setup}>
            Set up channels <ArrowRight size={16} />
          </button>
        </div>
      )}
      <div className="line toolbar">
        <div className="search">
          <Search size={17} />
          <input
            type="search"
            aria-label="Search automations"
            placeholder="Search automations"
            value={search}
            onChange={(e) => find(e.target.value)}
          />
        </div>
        <select aria-label="Filter channel" value={filter} onChange={(e) => select(e.target.value)}>
          <option value="">All channels</option>
          {channels.map((c) => (
            <option key={c} value={c}>
              {names[c]}
            </option>
          ))}
        </select>
        <button className="primary" onClick={() => set(fresh)}>
          <Plus size={18} /> New automation
        </button>
      </div>
      <section className="panel">
        {list.length === 0 ? (
          <Empty
            icon={<Workflow />}
            title={ws.rules.length ? 'No matching rules' : 'Create your first automation'}
          >
            <p>
              {ws.rules.length
                ? 'Try another search or channel.'
                : 'Choose a trigger, add keywords and test your private reply before enabling it.'}
            </p>
            {!ws.rules.length && (
              <button onClick={() => set(fresh)}>
                <MessageCircle size={16} /> Start with a comment
              </button>
            )}
          </Empty>
        ) : (
          list.map((r) => (
            <div key={r.id} className="ruleRow">
              <Icon channel={r.channel} />
              <button className="textButton" onClick={() => set(r)}>
                <b>{r.name}</b>
                <small>
                  {r.trigger === 'dm'
                    ? 'Direct message'
                    : r.media
                      ? 'One post or Reel'
                      : 'All posts and Reels'}{' '}
                  · Priority {r.priority}
                </small>
              </button>
              <div className="tags">
                {r.keywords.slice(0, 3).map((k, i) => (
                  <span key={i} dir="auto">
                    {k}
                  </span>
                ))}
              </div>
              <small>{r.accepted} accepted</small>
              <button className="icon" aria-label="Edit" onClick={() => set(r)}>
                <Pencil size={16} />
              </button>
              <button
                role="switch"
                aria-label={'Enable ' + r.name}
                aria-checked={!!r.enabled}
                className="switch"
                onClick={() => {
                  if (
                    !r.enabled &&
                    !confirm(
                      'Enable ' +
                        r.name +
                        '? Matching events will send real private replies on ' +
                        names[r.channel] +
                        '.',
                    )
                  )
                    return
                  void run(
                    async () => {
                      await api('toggle', { id: r.id, revision: r.revision, enabled: !r.enabled })
                    },
                    r.enabled ? 'Automation paused.' : 'Automation enabled.',
                  )
                }}
              >
                <i />
              </button>
            </div>
          ))
        )}
      </section>
      {edit && <Editor initial={edit} run={run} close={() => set(null)} ws={ws} />}
    </div>
  )
}
