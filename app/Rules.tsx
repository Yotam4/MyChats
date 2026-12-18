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
  explain,
  command,
  normalize,
  type Channel,
  type Rule,
  type Verdict,
} from '../supabase/functions/mychats/engine'
import { api, Dialog, Empty, Icon, names, usable, type Task, type Workspace } from './shared'
import { flowOf, problem as stepsProblem, stepsOf, StepsEditor, StepsPreview, type Flow } from './Steps'
import { publicOf, publicProblem, publicReplies, PublicReplyCard, type Public } from './PublicReply'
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
function describe(v: Verdict) {
  if (v.excludedBy) return 'Blocked by exclusion “' + v.excludedBy + '”'
  if (!v.matched) return 'No match'
  if (v.via === 'any') return 'Matches: this automation replies to everything'
  const how =
    v.via === 'prefix'
      ? ' (with a Hebrew prefix)'
      : v.via === 'ending'
        ? ' (word ending)'
        : v.via === 'exact'
          ? ' (exact)'
          : ''
  return 'Matched “' + v.keyword + '” in “' + v.token + '”' + how
}
type Media = { id: string; caption: string; date: string; url: string; thumbnail?: string }
// Take them to what blocks saving: mark the fields the message is about, then go to the first.
// Works from the message, since "required" lets a field of spaces through and some problems
// (two buttons with the same words) are no field's own.
const words = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
function showProblem(form: HTMLFormElement | null, message: string) {
  if (!form) return
  form.querySelectorAll('[data-bad]').forEach((e) => e.removeAttribute('data-bad'))
  form.classList.add('showErrors')
  // Only the messages and public replies: the name and keywords are checked on their own.
  const fields = [
    ...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('.step input, .step textarea'),
  ].filter((f) => f.getClientRects().length > 0)
  const empty = (f: HTMLInputElement | HTMLTextAreaElement) => !f.value.trim()
  let bad: HTMLElement[] = []
  if (message.startsWith('Give each button different words')) {
    const typed = fields.filter(
      (f) => f.closest('.btnRow') || f.getAttribute('aria-label') === 'Follow button',
    )
    bad = typed.filter(
      (f) => words(f.value) && typed.some((g) => g !== f && words(g.value) === words(f.value)),
    )
  } else if (message.includes('public reply')) {
    bad = fields.filter((f) => f.getAttribute('aria-label')?.startsWith('Public reply ') && empty(f))
  } else if (message.startsWith('Give every button')) {
    bad = fields.filter(
      (f) => f instanceof HTMLInputElement && f.required && f.type !== 'url' && empty(f),
    )
  } else if (message.startsWith('Button labels: up to')) {
    const max = Number(message.match(/\d+/)?.[0] ?? 20)
    bad = fields.filter(
      (f) => f instanceof HTMLInputElement && f.type !== 'url' && [...f.value.trim()].length > max,
    )
  } else if (message.startsWith('Write every message')) {
    bad = fields.filter((f) => f instanceof HTMLTextAreaElement && f.required && empty(f))
  }
  // Otherwise a count or note in red (too long) names it: go to the field it belongs to.
  const line = bad.length ? null : form.querySelector<HTMLElement>('.step small.error')
  const owner = line
    ? (line.id && form.querySelector<HTMLElement>(`[aria-describedby~="${CSS.escape(line.id)}"]`)) ||
      line
        .closest('.msgField, .choice, .part, label, .step')
        ?.querySelector<HTMLElement>('textarea, input')
    : null
  if (!bad.length && !line) bad = fields.filter((f) => f.matches(':invalid') || (f.required && empty(f)))
  bad.forEach((e) => e.setAttribute('data-bad', ''))
  const target = bad[0] ?? owner ?? line
  if (!target) return
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  target.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center' })
  if (target.matches('input, textarea, select')) target.focus({ preventScroll: true })
}

function Editor({
  initial,
  hasDraft,
  ws,
  close,
  run,
}: {
  initial: Rule
  hasDraft: boolean
  ws: Workspace
  close: () => void
  run: Task
}) {
  const [r, set] = useState(initial)
  const [flow, setFlow] = useState(() => flowOf(initial.steps))
  const [pub, setPub] = useState<Public>(() => publicOf(initial.public_replies))
  const [keys, setKeys] = useState(initial.keywords.join(', '))
  const [exclude, setExclude] = useState(initial.exclusions.join(', '))
  const [test, setTest] = useState('')
  const [items, setItems] = useState<Media[]>([])
  const [problem, warn] = useState('')
  const account = ws.connections.find((c) => c.channel === r.channel)
  const ready = usable(account)
  const selected = items.find((i) => i.id === r.media)
  const comment = r.trigger === 'comment'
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
    set({ ...r, ...d })
  }
  const rule = {
    ...r,
    keywords: r.mode === 'any' ? [] : split(keys),
    exclusions: split(exclude),
    steps: stepsOf(flow, r.channel),
    public_replies: publicReplies(pub, comment),
  }
  const any = r.mode === 'any'
  const bytes = new TextEncoder().encode(r.reply).length
  const invalid =
    (rule.steps
      ? stepsProblem(rule.steps, r.reply)
      : bytes > 1000
        ? 'The message is too long to send. Shorten it.'
        : '') || publicProblem(pub, comment)
  const sample = test || rule.keywords[0] || ''
  // Nothing blocks saving any more: drop the marks from "Show me".
  useEffect(() => {
    if (invalid) return
    document.querySelectorAll('form.showErrors').forEach((f) => {
      f.classList.remove('showErrors')
      f.querySelectorAll('[data-bad]').forEach((e) => e.removeAttribute('data-bad'))
    })
  }, [invalid])
  const verdict = explain(rule, sample)
  const hit = verdict.matched && (comment || !command(sample))
  const editable = (x: Rule) =>
    JSON.stringify([
      x.name,
      x.channel,
      x.trigger,
      x.media,
      x.mode,
      !!x.endings,
      x.keywords,
      x.exclusions,
      x.reply,
      x.priority,
      // Saved steps come back with their keys reordered: compare them as the editor builds them.
      stepsOf(flowOf(x.steps), x.channel),
      x.trigger === 'comment' ? (x.public_replies ?? []) : [],
    ])
  const dirty = editable(rule) !== editable(initial)
  const live = !!r.enabled
  function leave() {
    if (!dirty || confirm('Discard unsaved changes?')) close()
  }
  type Next = 'stay' | 'publish' | 'live'
  function save(next: Next = 'stay') {
    if (
      next === 'live' &&
      !confirm(
        'Go live with ' +
          (r.name || 'this automation') +
          '? Matching events will send real private replies on ' +
          names[r.channel] +
          '.',
      )
    )
      return
    void run(
      async () => {
        if (!any && !rule.keywords.length)
          throw Error('Enter at least one keyword, or choose any comment.')
        if (![...rule.keywords, ...rule.exclusions].every((s) => normalize(s)))
          throw Error('Enter valid keywords. Separate phrases with commas.')
        const saved = await api<{ id: string; revision: string }>('save', { rule })
        // If the next step fails, a retry must update this saved rule, not insert another.
        patch(saved)
        if (next === 'publish') await api('publish', saved)
        if (next === 'live') await api('toggle', { ...saved, enabled: true })
        close()
      },
      next === 'publish'
        ? 'Changes published. The automation stayed live.'
        : next === 'live'
          ? 'Automation is live.'
          : live
            ? 'Draft saved. The live version keeps running until you publish.'
            : 'Automation saved. Go live when you’re ready.',
    )
  }
  function discard() {
    if (!confirm('Discard the draft? The live version stays as it is.')) return
    void run(async () => {
      await api('discard', { id: r.id, revision: r.revision })
      close()
    }, 'Draft discarded.')
  }
  return (
    <Dialog title={r.id ? 'Edit automation' : 'New automation'} onClose={leave} wide>
      <form
        // A marked field is fixed as soon as they type in it.
        onInput={(e) => (e.target as HTMLElement).removeAttribute('data-bad')}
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
                    disabled={live}
                    title={live ? 'Turn the automation off to change its channel' : undefined}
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
                    aria-label="When someone"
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
              <h3>{comment ? 'Which comments' : 'Which messages'}</h3>
              <label>
                Reply to
                <select
                  aria-describedby={r.mode === 'any' ? 'any-hint' : undefined}
                  value={r.mode}
                  onChange={(e) => patch({ mode: e.target.value as Rule['mode'] })}
                >
                  <option value="phrase">
                    {comment ? 'Comments with keywords' : 'Messages with keywords'}
                  </option>
                  <option value="any">{comment ? 'Any comment' : 'Any message'}</option>
                  <option value="exact">{comment ? 'Exact comment' : 'Exact message'}</option>
                </select>
                {any && (
                  <small id="any-hint">
                    Keyword automations on the same {comment ? 'post' : 'channel'} win over this one.
                  </small>
                )}
              </label>
              {!any && (
                <label>
                  Keywords
                  <input
                    aria-label="Keywords"
                    aria-describedby="keyword-hint"
                    required
                    dir="auto"
                    value={keys}
                    onChange={(e) => setKeys(e.target.value)}
                    placeholder="Separate words or phrases with commas"
                  />
                  <small id="keyword-hint">
                    Hebrew prefixes count: מדריך also matches המדריך and למדריך.
                  </small>
                </label>
              )}
              {r.mode === 'phrase' && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!r.endings}
                    onChange={(e) => patch({ endings: e.target.checked })}
                  />
                  Also match word endings (מעיין → מעיינות, link → links)
                </label>
              )}
              <details open={!!r.exclusions.length || r.priority !== 50}>
                <summary>
                  <SlidersHorizontal size={15} />
                  Matching options
                </summary>
                <div className="pair">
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
            <StepsEditor
              flow={flow}
              change={(d: Partial<Flow>) => setFlow({ ...flow, ...d })}
              channel={r.channel}
              reply={r.reply}
              setReply={(reply) => patch({ reply })}
              account={account}
              comment={comment}
            />
            {comment && <PublicReplyCard value={pub} set={setPub} />}
          </div>
          <aside className="preview">
            <div className="testPanel stack">
              <div className="line">
                <CirclePlay size={19} />
                <h3>Live preview</h3>
              </div>
              <div className="panel simulator">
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
                <StepsPreview
                  flow={flow}
                  channel={r.channel}
                  reply={r.reply}
                  sample={sample}
                  hit={hit}
                  comment={comment}
                  publicReply={rule.public_replies[0]}
                />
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
                    ? !comment && command(sample)
                      ? 'Inbox command takes priority'
                      : describe(verdict)
                    : 'Nothing is sent during a test.'}
                </small>
              </label>
              <p className="note">
                {comment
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
          {hasDraft && (
            <button type="button" onClick={discard}>
              Discard draft
            </button>
          )}
          <span className={invalid ? 'error' : undefined} role={invalid ? 'alert' : undefined}>
            {invalid && (
              <>
                {invalid}{' '}
                <button
                  type="button"
                  className="text showMe"
                  aria-label="Show the problem"
                  onClick={(e) => showProblem(e.currentTarget.form, invalid)}
                >
                  Show me
                </button>
              </>
            )}
            {!invalid &&
              (!ready
                ? 'Connect ' + names[r.channel] + ' before going live.'
                : live
                  ? 'Live. Edits wait as a draft until you publish.'
                  : 'Off. Nothing is sent until it goes live.')}
          </span>
          <button disabled={!!invalid}>{live ? 'Save draft' : 'Save rule'}</button>
          <button
            type="button"
            className="primary"
            disabled={!!invalid || !ready || (live && !dirty && !hasDraft)}
            onClick={(e) => {
              if (!e.currentTarget.form?.reportValidity()) return
              save(live ? 'publish' : 'live')
            }}
          >
            {live ? 'Publish changes' : 'Go live'}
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
              <button className="textButton" onClick={() => set(r.draft ? { ...r, ...r.draft } : r)}>
                <b dir="auto" className="ruleName">
                  {r.name}
                </b>
                <span className="ruleState">
                  <span className={'chip' + (r.enabled ? ' on' : '')}>{r.enabled ? 'Live' : 'Off'}</span>
                  {r.draft && (
                    <span className="chip draft" title="Unpublished changes">
                      Draft
                    </span>
                  )}
                </span>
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
                {r.mode === 'any' && <span>Any {r.trigger === 'dm' ? 'message' : 'comment'}</span>}
                {r.keywords.slice(0, 3).map((k, i) => (
                  <span key={i} dir="auto">
                    {k}
                  </span>
                ))}
              </div>
              <small>{r.accepted} accepted</small>
              <button
                className="icon"
                aria-label="Edit"
                onClick={() => set(r.draft ? { ...r, ...r.draft } : r)}
              >
                <Pencil size={16} />
              </button>
              <button
                role="switch"
                aria-label={'Enable ' + r.name}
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
      {edit && (
        <Editor
          initial={edit}
          hasDraft={!!ws.rules.find((x) => x.id === edit.id)?.draft}
          run={run}
          close={() => set(null)}
          ws={ws}
        />
      )}
    </div>
  )
}
