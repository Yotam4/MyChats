import { usePage } from './Paging'
import { useEffect, useState, useRef } from 'react'
import {
  CirclePlay,
  ChevronRight,
  Plus,
  Search,
  Trash2,
  Workflow,
  ArrowRight,
  SlidersHorizontal,
  Copy,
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
import { FollowCopy, GateSettings, GatePreview, gateLocked, gateTitle, hebrew } from './FollowGate'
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
import { PostPicker, Library, PostHeading, usePost, Conflicts, expirePosts } from './Posts'
import type { Place, Visit } from './navigation'
function Editor({
  initial,
  duplicating,
  ws,
  close,
  run,
}: {
  initial: Rule
  duplicating: boolean
  ws: Workspace
  close: () => void
  run: Task
}) {
  const [r, set] = useState(initial)
  const [keys, setKeys] = useState(initial.keywords.join(', '))
  const [exclude, setExclude] = useState(initial.exclusions.join(', '))
  const [test, setTest] = useState('')
  const account = ws.connections.find((c) => c.channel === r.channel)
  const ready = usable(account)
  const comment = r.trigger === 'comment'
  const gate = comment && r.channel === 'instagram' ? (r.follow_gate ?? 'off') : 'off'
  function patch(d: Partial<Rule>) {
    set({
      ...r,
      ...d,
      ...(d.follow_gate === 'off' && {
        follow_prompt: null,
        after_follow_reply: null,
        still_not_following_prompt: null,
        unlock_title: null,
        unlock_url: null,
      }),
    })
  }
  const rule = { ...r, follow_gate: gate, keywords: split(keys), exclusions: split(exclude) }
  const duplicateBlocked =
    duplicating &&
    (!rule.media ||
      rule.media === initial.media ||
      rule.trigger !== 'comment' ||
      rule.channel !== 'instagram')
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
        expirePosts()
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
    <Dialog
      title={
        duplicating
          ? hebrew
            ? 'שכפול לפוסט אחר'
            : 'Duplicate to another post'
          : r.id
            ? 'Edit automation'
            : 'New automation'
      }
      onClose={close}
      wide
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <div className="builder">
          <div className="stack">
            {duplicateBlocked && (
              <small role="status" dir="auto">
                {hebrew ? 'בחרו פוסט אחר לעותק.' : 'Select a different post for this copy.'}
              </small>
            )}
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
                <PostPicker
                  key={account?.scope}
                  connection={ready ? account : undefined}
                  selected={r.media}
                  change={(media) => patch({ media })}
                />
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
              {comment && <Conflicts rule={rule} />}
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
              {gate !== 'off' ? (
                <FollowCopy
                  lang={gate}
                  rule={rule}
                  change={patch}
                  bytes={bytes}
                  issue={issue}
                  available={!!ws.followWebsiteButton}
                />
              ) : (
                <>
                  <h3>Send a private reply</h3>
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
                </>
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
                          ? 'Post ' + r.media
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
                    <GatePreview
                      key={gate}
                      language={gate}
                      reward={rule}
                      openingButton={!!ws.followOpeningButton}
                    />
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
                    expirePosts()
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
          <button className="primary" disabled={bytes > 1000 || !!issue || duplicateBlocked}>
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
  place,
  visit,
}: {
  ws: Workspace
  run: Task
  setup: (c: Channel) => void
  starter?: Channel
  place: Place
  visit: Visit
}) {
  const [edit, set] = useState<Rule | null>(starter ? draft(starter) : null)
  const ig = ws.connections.find((c) => c.channel === 'instagram')
  const scope = usable(ig) ? ig?.scope : undefined
  const postId = place.kind === 'post' ? place.id : undefined
  const { item: post, error: postError } = usePost(postId, true, scope)
  const ruleId = place.kind === 'automation' ? place.id : undefined
  const [missing, warn] = useState('')
  const [duplicating, copy] = useState(false)
  useEffect(() => {
    warn('')
    if (!ruleId) {
      if (!starter) set(null)
      return
    }
    const c = new AbortController()
    set(null)
    api<Rule>('rule', { id: ruleId }, c.signal)
      .then((r) => {
        if (!c.signal.aborted) set(r)
      })
      .catch((e) => {
        if (!c.signal.aborted) warn(e.message)
      })
    return () => c.abort()
  }, [ruleId, scope])
  const duplicatingRequest = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      duplicatingRequest.current?.abort()
      duplicatingRequest.current = null
    },
    [place, scope],
  )
  const duplicate = async (id: string) => {
    if (duplicatingRequest.current) return
    const c = new AbortController()
    duplicatingRequest.current = c
    try {
      const r = await api<Rule>('rule', { id }, c.signal)
      if (c.signal.aborted) return
      copy(true)
      set({
        ...r,
        id: undefined,
        revision: undefined,
        enabled: false,
        name: r.name.slice(0, 65) + (hebrew ? ' · עותק' : ' · Copy'),
      })
    } catch (e) {
      if (!c.signal.aborted) warn(e instanceof Error ? e.message : 'Unavailable')
    } finally {
      if (duplicatingRequest.current === c) duplicatingRequest.current = null
    }
  }
  const [search, find] = useState('')
  const [filter, select] = useState('')
  const {
    data: { rules: list },
    controls,
    loading,
  } = usePage(
    ws,
    'Automations',
    { media: postId ? post?.id : undefined, query: search, channel: filter },
    place.kind === 'posts' || (!!postId && !post),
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
  const library = place.kind === 'posts'
  const browse = (
    <div className="line wrap">
      <button
        aria-pressed={!library && !postId}
        onClick={() => {
          find('')
          select('')
          visit({ kind: 'list' })
        }}
      >
        {hebrew ? 'כל האוטומציות' : 'All automations'}
      </button>
      <button
        aria-pressed={library || !!postId}
        onClick={() => {
          find('')
          select('')
          visit({ kind: 'posts' })
        }}
      >
        {hebrew ? 'פוסטים ורילים' : 'Browse posts'}
      </button>
    </div>
  )
  if (library || postId) {
    if (!scope)
      return (
        <div className="stack">
          {browse}
          <button onClick={() => setup('instagram')}>
            {hebrew ? 'חיבור אינסטגרם' : 'Connect Instagram'}
          </button>
        </div>
      )
    if (library)
      return (
        <div className="stack">
          {browse}
          <Library key={scope} scope={scope} visit={visit} />
        </div>
      )
    if (postError || !post)
      return (
        <div className="stack">
          {browse}
          {postError ?? <p role="status">Loading…</p>}
        </div>
      )
  }
  return (
    <div className="stack">
      {browse}
      {missing && <p role="alert">{missing}</p>}
      {postId && post && (
        <>
          <PostHeading post={post} />
          <button onClick={() => visit({ kind: 'history', id: postId })}>
            {hebrew ? 'בדיקת תגובות לקריאה בלבד' : 'Review comment history'}
          </button>
        </>
      )}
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
      {!postId && !ws.rules.length && (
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
        <h2>{postId ? (hebrew ? 'כללים לפוסט' : 'Rules for this post') : 'My automations'}</h2>
        <div className="search">
          <Search size={17} />
          <input
            type="search"
            maxLength={120}
            aria-label="Search automations"
            placeholder="Search automations"
            value={search}
            onChange={(e) => find(e.target.value)}
          />
        </div>
        {!postId && (
          <select aria-label="Filter channel" value={filter} onChange={(e) => select(e.target.value)}>
            <option value="">All channels</option>
            {channels.map((c) => (
              <option key={c} value={c}>
                {names[c]}
              </option>
            ))}
          </select>
        )}
        <button
          className={connected.length ? 'primary' : ''}
          onClick={() => set(postId && post ? { ...fresh, media: post.id } : draft(defaultChannel))}
        >
          <Plus size={18} />
          New automation
        </button>
      </div>
      <section className="panel">
        {loading ? null : !list.length ? (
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
              <button className="textButton" onClick={() => visit({ kind: 'automation', id: r.id! })}>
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
              <span className={'ruleState' + (r.enabled && !gateLocked(r, ws) ? ' on' : '')}>
                {gateLocked(r, ws)
                  ? r.enabled
                    ? hebrew
                      ? 'חסום'
                      : 'Blocked'
                    : hebrew
                      ? 'טיוטה'
                      : 'Draft only'
                  : r.enabled
                    ? 'Live'
                    : 'Off'}
              </span>
              {r.channel === 'instagram' && r.trigger === 'comment' && (
                <button
                  aria-label={hebrew ? 'שכפול לפוסט אחר' : 'Duplicate to another post'}
                  className="icon"
                  onClick={() => void duplicate(r.id!)}
                >
                  <Copy size={16} />
                </button>
              )}
              <button
                className="icon"
                aria-label="Edit"
                onClick={() => visit({ kind: 'automation', id: r.id! })}
              >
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
                      expirePosts()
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
      {controls}
      {edit && (
        <Editor
          key={edit.id}
          duplicating={duplicating}
          initial={edit}
          run={run}
          close={() => {
            set(null)
            copy(false)
            if (ruleId) visit({ kind: 'list' }, true)
          }}
          ws={ws}
        />
      )}
    </div>
  )
}
