import { useEffect, useState } from 'react'
import {
  CirclePlay,
  ChevronRight,
  Plus,
  Search,
  Trash2,
  Workflow,
  ArrowRight,
  SlidersHorizontal,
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
import {
  FinalLinkSettings,
  FollowCopy,
  GateSettings,
  GatePreview,
  gateLocked,
  gateTitle,
  hebrew,
} from './FollowGate'
import { finalIssue, finalText } from '../supabase/functions/mychats/unlock'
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
type Media = { id: string; caption: string; date: string; url: string; thumbnail?: string }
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
  const account = ws.connections.find((c) => c.channel === r.channel)
  const ready = usable(account)
  const selected = items.find((i) => i.id === r.media)
  const comment = r.trigger === 'comment'
  const gate = comment && r.channel === 'instagram' ? (r.follow_gate ?? 'off') : 'off'
  useEffect(() => {
    if (!comment || !ready) return
    let current = true
    warn('')
    setItems([])
    api<{ items: Media[] }>('media')
      .then((v) => {
        if (current) setItems(v.items)
      })
      .catch((e) => {
        if (current) warn(e.message)
      })
    return () => {
      current = false
    }
  }, [comment, ready, account?.account])
  function patch(d: Partial<Rule>) {
    set({
      ...r,
      ...d,
      ...(d.follow_gate === 'off' && { follow_prompt: null, unlock_title: null, unlock_url: null }),
    })
  }
  const rule = { ...r, follow_gate: gate, keywords: split(keys), exclusions: split(exclude) }
  const issue = finalIssue(rule, hebrew)
  const bytes = new TextEncoder().encode(finalText(rule)).length
  const sample = test || rule.keywords[0] || ''
  const hit = matches(rule, sample) && (comment || !command(sample))
  function save() {
    void run(
      async () => {
        if (!rule.keywords.length || ![...rule.keywords, ...rule.exclusions].every((s) => normalize(s)))
          throw Error('Enter at least one valid keyword. Separate phrases with commas.')
        await api('save', { rule })
        close()
      },
      gateLocked(rule, ws)
        ? hebrew
          ? 'הטיוטה נשמרה. ההפעלה נעולה.'
          : 'Draft saved. Activation is locked.'
        : 'Rule saved. Enable it when you’re ready.',
    )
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
            <section className="step">
              <h3>Choose a trigger</h3>
              <div className="pair">
                <label>
                  Channel
                  <select
                    aria-label="Channel"
                    value={r.channel}
                    onChange={(e) =>
                      patch({
                        channel: e.target.value as Channel,
                        trigger: e.target.value === 'instagram' ? 'comment' : 'dm',
                        follow_gate: 'off',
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
                    aria-label="When someone"
                    value={r.trigger}
                    onChange={(e) =>
                      patch({
                        trigger: e.target.value as Rule['trigger'],
                        media: '',
                        follow_gate: 'off',
                      })
                    }
                  >
                    {r.channel === 'instagram' && <option value="comment">Comments on media</option>}
                    <option value="dm">Sends a DM</option>
                  </select>
                </label>
              </div>
              {comment && (
                <label>
                  Post or Reel
                  <select
                    aria-label="Post or Reel"
                    value={r.media}
                    onChange={(e) => patch({ media: e.target.value })}
                  >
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
                        : r.media
                          ? 'Only comments on the selected post will match.'
                          : 'This includes future posts. Select a post to limit the audience.')}
                  </small>
                </label>
              )}
              {comment && ready && items.some((i) => i.thumbnail) && (
                <div className="mediaStrip">
                  {items
                    .filter((i) => i.thumbnail)
                    .slice(0, 8)
                    .map((i) => (
                      <button
                        type="button"
                        key={i.id}
                        aria-pressed={r.media === i.id}
                        aria-label={'Choose ' + (i.caption || i.id)}
                        onClick={() => patch({ media: i.id })}
                      >
                        <img
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          src={i.thumbnail}
                          onError={(e) => {
                            e.currentTarget.parentElement!.hidden = true
                          }}
                          alt=""
                        />
                      </button>
                    ))}
                </div>
              )}
            </section>
            <section className="step">
              <h3>{comment ? 'If the comment contains' : 'If the message contains'}</h3>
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
              <details open={!!r.exclusions.length || r.mode !== 'phrase' || r.priority !== 50}>
                <summary>
                  <SlidersHorizontal size={15} />
                  Matching options
                </summary>
                <div className="pair">
                  <label>
                    Match
                    <select
                      value={r.mode}
                      onChange={(e) => patch({ mode: e.target.value as Rule['mode'] })}
                    >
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
                  Exclude words or phrases
                  <input
                    dir="auto"
                    value={exclude}
                    onChange={(e) => setExclude(e.target.value)}
                    placeholder="Optional"
                  />
                </label>
              </details>
            </section>
            <section className="step">
              {comment && typeof ws.followUnlock === 'boolean' && (
                <GateSettings
                  value={gate}
                  change={(follow_gate) => patch({ follow_gate })}
                  available={ws.followUnlock}
                />
              )}
              {gate !== 'off' && <FollowCopy lang={gate} rule={rule} change={patch} />}
              <h3 dir="auto">
                {gate === 'off'
                  ? 'Send a private reply'
                  : hebrew
                    ? 'הודעה אחרי אימות המעקב'
                    : 'Message after verification'}
              </h3>
              <label>
                <span className="srOnly">Private reply</span>
                <textarea
                  aria-label="Private reply"
                  required
                  rows={4}
                  dir="auto"
                  placeholder="Write the message to send"
                  value={r.reply}
                  onChange={(e) => patch({ reply: e.target.value })}
                />
                <small className={bytes > 1000 ? 'error' : ''}>{bytes} / 1,000 UTF-8 bytes</small>
              </label>
              {gate !== 'off' && typeof ws.followWebsiteButton === 'boolean' && (
                <FinalLinkSettings
                  rule={rule}
                  change={patch}
                  available={ws.followWebsiteButton}
                  issue={issue}
                />
              )}
            </section>
          </div>
          <aside className="preview">
            <div className="testPanel stack">
              <div className="line">
                <CirclePlay size={19} />
                <h3>Live preview</h3>
              </div>
              <div className={gate === 'off' ? 'panel simulator' : 'panel simulator gated'}>
                <header>
                  <Icon channel={r.channel} />
                  <div className="grow">
                    <strong>{account?.label || names[r.channel]}</strong>
                    <small>
                      {comment
                        ? r.media
                          ? selected?.caption || 'Post ' + r.media
                          : 'All posts and Reels'
                        : 'Direct messages'}
                    </small>
                  </div>
                </header>
                <div className="exchange">
                  <small>{comment ? 'Comment' : 'Incoming DM'}</small>
                  <div className="bubble" dir="auto">
                    {sample || 'Add a keyword to try a message'}
                  </div>
                  {gate === 'off' && <small className="right">Private reply</small>}
                  {hit && gate !== 'off' ? (
                    <GatePreview key={gate} language={gate} reward={rule} />
                  ) : hit ? (
                    <div className="bubble sent" dir="auto">
                      {r.reply || 'Write your private reply'}
                    </div>
                  ) : (
                    <p className="right note">
                      {sample ? 'No reply for this message' : 'Waiting for a match'}
                    </p>
                  )}
                </div>
              </div>
              <label>
                Test this rule
                <input
                  aria-label="Test input"
                  placeholder={comment ? 'Type a comment' : 'Type a DM'}
                  dir="auto"
                  value={test}
                  onChange={(e) => setTest(e.target.value)}
                />
                <small aria-live="polite">
                  {sample
                    ? hit
                      ? 'Matches this rule'
                      : !comment && command(sample)
                        ? 'Inbox command takes priority'
                        : 'No match'
                    : 'Nothing is sent during a test.'}
                </small>
              </label>
              <p className="note">
                {gate !== 'off'
                  ? hebrew
                    ? 'התצוגה משתמשת בנתוני דמה בלבד.'
                    : 'This preview uses simulated follow data.'
                  : comment
                    ? 'One private reply per person and post. Further DMs require a response.'
                    : 'Only eligible inbound messages can trigger a reply. Handled or opted-out contacts stay paused.'}
              </p>
            </div>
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
          <span>
            {!ready
              ? 'Connect ' + names[r.channel] + ' before enabling.'
              : r.enabled
                ? 'Saving pauses this rule.'
                : 'Saved rules start off.'}
          </span>
          <button className="primary" disabled={bytes > 1000 || !!issue}>
            Save rule
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
function draft(channel: Channel): Rule {
  return { ...fresh, channel, trigger: channel === 'instagram' ? 'comment' : 'dm' }
}
export default function Rules({
  ws,
  run,
  setup,
  starter,
}: {
  ws: Workspace
  run: Task
  setup: (c: Channel) => void
  starter?: Channel
}) {
  const [edit, set] = useState<Rule | null>(starter ? draft(starter) : null)
  const [search, find] = useState('')
  const [filter, select] = useState('')
  const list = ws.rules.filter(
    (r) =>
      (!filter || r.channel === filter) &&
      [r.name, ...r.keywords].join(' ').toLowerCase().includes(search.toLowerCase()),
  )
  const connected = ws.connections.filter((c) => usable(c))
  const preferred = connected.some((c) => c.channel === 'instagram')
    ? 'instagram'
    : (connected[0]?.channel ?? 'instagram')
  const defaultChannel = (filter as Channel) || preferred
  const templates: [Channel, Rule['trigger'], string, string][] = [
    [
      'instagram',
      'comment',
      'Turn comments into DMs',
      'Send a private reply when someone comments on a post or Reel.',
    ],
    ['instagram', 'dm', 'Reply to Instagram DMs', 'Answer incoming messages that match a keyword.'],
    ['tiktok', 'dm', 'Reply to TikTok DMs', 'Answer questions sent to your Business account.'],
    ['facebook', 'dm', 'Reply on Messenger', 'Respond to incoming messages on your Facebook Page.'],
  ]
  return (
    <div className="stack">
      {!connected.length && (
        <div className="callout">
          <div>
            <strong>Connect your first account</strong>
            <p>You can draft a reply now and enable it once your account is connected.</p>
          </div>
          <button className="primary" onClick={() => setup('instagram')}>
            Set up channels <ArrowRight size={16} />
          </button>
        </div>
      )}
      {!ws.rules.length && (
        <>
          <h2>Start with a trigger</h2>
          <div className="templates">
            {templates.map(([channel, trigger, title, description]) => (
              <button
                className="panel"
                key={channel + trigger}
                onClick={() => set({ ...fresh, channel, trigger })}
              >
                <Icon channel={channel} />
                <span className="grow">
                  <strong>{title}</strong>
                  <small>{description}</small>
                </span>
                <ChevronRight size={17} />
              </button>
            ))}
          </div>
        </>
      )}
      <div className="line toolbar">
        <h2>My automations</h2>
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
        <button className={connected.length ? 'primary' : ''} onClick={() => set(draft(defaultChannel))}>
          <Plus size={18} />
          New automation
        </button>
      </div>
      <section className="panel">
        {!list.length ? (
          <Empty
            icon={<Workflow />}
            title={ws.rules.length ? 'No matching rules' : 'No saved automations'}
          >
            <p>
              {ws.rules.length
                ? 'Try another search or channel.'
                : 'Save a draft to test and enable it here.'}
            </p>
          </Empty>
        ) : (
          list.map((r) => (
            <div key={r.id} className="ruleRow">
              <Icon channel={r.channel} />
              <button className="textButton" onClick={() => set(r)}>
                <b dir="auto">{r.name}</b>
                <small>
                  {r.trigger === 'dm'
                    ? 'Direct message'
                    : r.media
                      ? 'One post or Reel'
                      : 'All posts and Reels'}{' '}
                  · Priority {r.priority}
                  {r.follow_gate && r.follow_gate !== 'off' && ' · ' + gateTitle}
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
              <span className={'ruleState' + (r.enabled ? ' on' : '')}>
                {r.enabled ? 'Live' : gateLocked(r, ws) ? (hebrew ? 'טיוטה' : 'Draft only') : 'Off'}
              </span>
              <button className="icon" aria-label="Edit" onClick={() => set(r)}>
                <Pencil size={16} />
              </button>
              <button
                role="switch"
                aria-label={'Enable ' + r.name}
                disabled={!r.enabled && gateLocked(r, ws)}
                aria-checked={!!r.enabled}
                className="switch"
                onClick={() => {
                  if (!r.enabled && !connected.some((c) => c.channel === r.channel)) {
                    setup(r.channel)
                    return
                  }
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
