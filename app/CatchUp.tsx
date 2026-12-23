import { useEffect, useState } from 'react'
import { MessageCircleReply } from 'lucide-react'
import { api, type Batch, type Task, type Workspace } from './shared'
import { SavedReplies } from './SavedReplies'
import { choose, publicOnly } from '../supabase/functions/mychats/engine'

export type Post = { id: string; caption: string; date: string; comments?: number; thumbnail?: string }
type Group = 'send' | 'public' | 'answered' | 'publicly' | 'out' | 'nomatch' | 'repeat' | 'before'
type Sample = { label: string; body: string; occurred: string; note: string }
type Preview = { status: string; groups: Partial<Record<Group, { count: number; sample: Sample[] }>> }

const OPEN = ['waiting', 'scanning', 'checking', 'ready', 'sending', 'paused']
const n = (x: number) => x.toLocaleString('en-US')
// Catch-up's share of Meta's hourly limits (see store.ts).
const PRIVATE_PER_HOUR = 700
const PUBLIC_PER_HOUR = 750
function ago(s: string) {
  const minutes = Math.round((Date.now() - Date.parse(s)) / 60000)
  if (minutes < 2) return 'just now'
  if (minutes < 90) return minutes + ' min ago'
  const hours = Math.round(minutes / 60)
  if (hours < 36) return hours + ' hours ago'
  return Math.round(hours / 24) + ' days ago'
}
function duration(hours: number) {
  if (hours <= 0) return 'a few minutes'
  const minutes = Math.ceil(hours * 60)
  if (minutes === 1) return '1 minute'
  if (minutes < 90) return minutes + ' minutes'
  return Math.round(hours * 10) / 10 + ' hours'
}
const tally = (b: Batch, ...keys: string[]) =>
  Object.entries(b.counts).reduce(
    (sum, [k, v]) => (keys.some((key) => k === key || k.startsWith(key + ':')) ? sum + v : sum),
    0,
  )

export default function CatchUp({
  ws,
  run,
  posts,
  loadPosts,
}: {
  ws: Workspace
  run: Task
  posts: Post[]
  loadPosts: () => void
}) {
  // Posts of a "catch up on everything" run are shown there.
  const batches = (ws.batches ?? []).filter((b) => !b.run)
  const [chosen, choosePost] = useState('')
  const [shown, show] = useState<string>()
  const batch =
    batches.find((b) => b.id === shown) ?? batches.find((b) => OPEN.includes(b.status)) ?? batches[0]
  const caption = (media: string) => posts.find((p) => p.id === media)?.caption || 'Post ' + media
  const busy = new Set((ws.batches ?? []).filter((b) => OPEN.includes(b.status)).map((b) => b.media))
  const [picking, setPicking] = useState(false)
  const showPicker = picking || !batch || !OPEN.includes(batch.status)
  return (
    <section className="panel connect catchUp">
      <h3>Catch up on one post</h3>
      <p>Answer comments that were missed on a single post. Nothing is sent until you confirm.</p>
      {batches.length > 1 && (
        <select aria-label="Catch-up" value={batch?.id} onChange={(e) => show(e.target.value)}>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              {caption(b.media)} · {b.status}
            </option>
          ))}
        </select>
      )}
      {batch && (
        <BatchView key={batch.id} batch={batch} ws={ws} run={run} caption={caption(batch.media)} />
      )}
      <div className="line wrap">
        {!showPicker ? (
          <button className="textButton" onClick={() => setPicking(true)}>
            Catch up on another post
          </button>
        ) : !posts.length ? (
          <button onClick={loadPosts}>Choose a post</button>
        ) : (
          <>
            <select
              className="grow"
              aria-label="Post or Reel to catch up on"
              value={chosen}
              onChange={(e) => choosePost(e.target.value)}
            >
              <option value="">Choose a post or Reel</option>
              {posts.map((p) => (
                <option key={p.id} value={p.id} disabled={busy.has(p.id)}>
                  {p.date?.slice(0, 10)} · {p.caption || p.id}
                  {p.comments ? ' · ' + n(p.comments) + ' comments' : ''}
                </option>
              ))}
            </select>
            <button
              className="primary"
              disabled={!chosen}
              onClick={() =>
                void run(async () => {
                  const { id } = await api<{ id: string }>('batch-start', { media: chosen })
                  show(id)
                  choosePost('')
                  setPicking(false)
                }, 'Reading comments. You can leave this page.')
              }
            >
              <MessageCircleReply size={17} /> Check comments
            </button>
          </>
        )}
      </div>
    </section>
  )
}

function Steps({ at }: { at: number }) {
  return (
    <ol className="steps" aria-label="Catch-up steps">
      {['Check', 'Review', 'Send'].map((label, i) => (
        <li
          key={label}
          className={i === at ? 'now' : i < at ? 'past' : ''}
          aria-current={i === at ? 'step' : undefined}
        >
          {i + 1} · {label}
        </li>
      ))}
    </ol>
  )
}
function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0
  return (
    <div
      className="progress"
      role="progressbar"
      aria-label={label}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <i style={{ width: pct + '%' }} />
    </div>
  )
}

function BatchView({
  batch,
  ws,
  run,
  caption,
}: {
  batch: Batch
  ws: Workspace
  run: Task
  caption: string
}) {
  const [peek, setPeek] = useState(false)
  const head = (
    <div className="line spread">
      <div>
        <b dir="auto">{caption}</b>
        <small>
          {n(batch.scanned)} comments read · started {ago(batch.created)}
        </small>
      </div>
    </div>
  )
  const control = (action: string, message: string) =>
    void run(async () => {
      await api(action, { id: batch.id })
    }, message)
  if (batch.status === 'failed')
    return (
      <div className="stack">
        {head}
        <p className="error">Catch-up stopped: {batch.issue || 'Instagram refused the request.'}</p>
      </div>
    )
  if (batch.status === 'scanning' || (batch.status === 'checking' && !peek))
    return (
      <div className="stack">
        <Steps at={0} />
        {head}
        <div>
          <b>Checking who still needs a reply</b>
          <p className="note">
            Reading every comment, then each person’s DM history with your account, including replies
            sent from ManyChat or by hand.
          </p>
        </div>
        <div className="meter">
          <span className="line spread">
            Comments read
            <small>
              {n(batch.scanned)}
              {batch.total ? ' of ' + n(Math.max(batch.total, batch.scanned)) : ''}
            </small>
          </span>
          <Bar
            label="Comments read"
            value={batch.status === 'scanning' ? batch.scanned : 1}
            max={batch.status === 'scanning' ? batch.total : 1}
          />
        </div>
        <div className="meter">
          <span className="line spread">
            DM history checked
            <small>
              {batch.status === 'scanning'
                ? 'waiting'
                : n(batch.checked) + ' of ' + n(batch.people) + ' people'}
            </small>
          </span>
          <Bar label="DM history checked" value={batch.checked} max={batch.people} />
        </div>
        <small>
          MyChats checks about 100 people a minute
          {batch.status === 'checking' && batch.people
            ? ', so this takes around ' + duration((batch.people - batch.checked) / 100 / 60) + ' more'
            : ''}
          . You can leave this page.
        </small>
        <div className="line wrap">
          {batch.status === 'checking' && (
            <button onClick={() => setPeek(true)}>Skip ahead: show the review</button>
          )}
          <button
            className="danger"
            onClick={() => control('batch-cancel', 'Catch-up cancelled. Nothing was sent.')}
          >
            Cancel scan
          </button>
        </div>
      </div>
    )
  if (batch.status === 'checking' || batch.status === 'ready')
    return (
      <div className="stack">
        <Steps at={1} />
        {head}
        <Review batch={batch} ws={ws} run={run} checking={batch.status === 'checking'} />
      </div>
    )
  return (
    <div className="stack">
      <Steps at={2} />
      {head}
      <Sending batch={batch} control={control} />
    </div>
  )
}

const GROUPS: [Group, string, (on: boolean) => string][] = [
  ['send', 'Private reply', () => 'Within 7 days, matched, not answered yet'],
  [
    'public',
    'Older than 7 days',
    (on) => (on ? 'Public reply inviting a DM' : 'Skipped: public reply is off'),
  ],
  ['answered', 'Already answered', () => 'Got a DM from you, any tool'],
  ['publicly', 'Answered publicly', () => 'You already replied under the comment'],
  ['out', 'Opted out or paused', () => 'Sent STOP, or a person took over'],
  ['nomatch', 'No matching words', () => 'The automation would not answer'],
  ['repeat', 'Earlier comments', () => 'Same person: their newer comment gets the reply'],
  ['before', 'Before the start time', () => 'Older than the time you chose'],
]
function defaultTexts(keyword: string) {
  const k = '“' + keyword + '”'
  return [
    'Sorry we missed you! DM us ' + k + ' and we’ll send it right away',
    'Missed you earlier, sorry! Message us ' + k + ' and we’ll send it',
    'Still want it? DM us the word ' + k,
  ]
}
// Words the public reply asks people to DM, in quotes: "link", “link” or «link».
const quoted = (texts: string[]) => [
  ...new Set(texts.flatMap((t) => [...t.matchAll(/["“«]([^"”»]{1,40})["”»]/g)].map((m) => m[1].trim()))),
]

function Review({
  batch,
  ws,
  run,
  checking,
}: {
  batch: Batch
  ws: Workspace
  run: Task
  checking: boolean
}) {
  const rules = ws.rules.filter(
    (r) => r.trigger === 'comment' && r.channel === 'instagram' && !publicOnly(r),
  )
  const initial =
    rules.find((r) => r.enabled && r.media === batch.media) ??
    rules.find((r) => r.enabled && !r.media) ??
    rules[0]
  const [ruleId, setRule] = useState(initial?.id ?? '')
  const [custom, setCustom] = useState(initial ? '' : 'Sorry for the late reply! ')
  const useCustom = !ruleId
  const [since, setSince] = useState('')
  const [publicOn, setPublic] = useState(true)
  const [texts, setTexts] = useState(() => defaultTexts(initial?.keywords[0] ?? 'link'))
  const [group, setGroup] = useState<Group>('send')
  const [preview, setPreview] = useState<Preview>()
  const [problem, setProblem] = useState('')
  const options = {
    rule_id: useCustom ? null : ruleId,
    custom_reply: useCustom ? custom.trim() || null : null,
    since: since ? new Date(since).toISOString() : null,
    public_enabled: publicOn,
    public_texts: publicOn ? texts.map((t) => t.trim()).filter(Boolean) : [],
  }
  const key = JSON.stringify(options) + batch.checked + batch.status
  useEffect(() => {
    if (!options.rule_id && !options.custom_reply) return
    let live = true
    const timer = setTimeout(() => {
      api<Preview>('batch-preview', { id: batch.id, options })
        .then((p) => live && (setPreview(p), setProblem('')))
        .catch((e) => live && setProblem(e instanceof Error ? e.message : 'Preview failed.'))
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [key])
  const count = (g: Group) => preview?.groups[g]?.count ?? 0
  const privateCount = count('send')
  const publicCount = publicOn ? count('public') : 0
  const total = privateCount + publicCount
  const all = GROUPS.reduce((sum, [g]) => sum + count(g), 0)
  const hours = Math.max(privateCount / PRIVATE_PER_HOUR, publicCount / PUBLIC_PER_HOUR)
  const dmRules = ws.rules.filter((r) => r.trigger === 'dm' && r.channel === 'instagram')
  const unanswered = quoted(options.public_texts).filter(
    (word) =>
      !choose(dmRules, {
        channel: 'instagram',
        account: '',
        person: '',
        destination: '',
        label: '',
        kind: 'dm',
        external: '',
        media: '',
        body: word,
        time: Date.now(),
      }),
  )
  const [limit, setLimit] = useState(8)
  const sample = preview?.groups[group]?.sample ?? []
  const rows = sample.slice(0, limit)
  const shownGroups = GROUPS.filter(([g]) => g === 'send' || count(g) > 0)
  return (
    <div className="stack">
      {checking && (
        <p className="note">
          Still checking DM history: {n(batch.people - batch.checked)} people count as not answered until
          then. You can send once the check finishes.
        </p>
      )}
      {batch.unreadable > 0 && batch.dm_check === 'ok' && (
        <p className="note">
          {n(batch.unreadable)} people’s DM history couldn’t be read. They count as not answered.
        </p>
      )}
      {batch.dm_check === 'unavailable' && (
        <p className="note">
          Instagram would not show DM history, so “already answered” only covers MyChats and public
          replies under the comments.
        </p>
      )}
      <div className="pair">
        <label>
          Reply with
          <select value={ruleId} onChange={(e) => setRule(e.target.value)}>
            {rules.map((r) => (
              <option key={r.id} value={r.id}>
                Automation: {r.name}
                {r.enabled ? '' : ' (off)'}
              </option>
            ))}
            <option value="">Any comment, my own reply</option>
          </select>
        </label>
        <label>
          Only comments after <small>(optional)</small>
          <input type="datetime-local" value={since} onChange={(e) => setSince(e.target.value)} />
        </label>
      </div>
      {useCustom && (
        <label>
          Private reply
          <textarea
            rows={3}
            dir="auto"
            maxLength={1000}
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
          />
        </label>
      )}
      {useCustom && <SavedReplies texts={[custom]} set={([t]) => setCustom(t)} />}
      {problem && <p className="error">{problem}</p>}
      <div className="groups">
        {shownGroups.map(([g, label, note]) => (
          <button
            key={g}
            className={'group ' + (g === 'send' ? 'go' : g === 'public' ? 'warn' : '')}
            aria-pressed={group === g}
            onClick={() => {
              setGroup(g)
              setLimit(8)
            }}
          >
            <strong>{preview ? n(count(g)) : '…'}</strong>
            <span>{label}</span>
            <small>{note(publicOn)}</small>
          </button>
        ))}
      </div>
      <div className="tableWrap">
        <small>One reply per person, to their latest matching comment</small>
        <table>
          <thead>
            <tr>
              <th>Person</th>
              <th>Latest comment</th>
              <th>When</th>
              <th>What happens</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>@{r.label}</td>
                <td dir="auto">{r.body}</td>
                <td className="when">{ago(r.occurred)}</td>
                <td>{r.note}</td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={4}>{preview ? 'Nobody in this group.' : 'Loading…'}</td>
              </tr>
            )}
          </tbody>
        </table>
        {count(group) > rows.length && (
          <div className="line spread">
            <small>
              Showing {rows.length} of {n(count(group))}
            </small>
            {sample.length > rows.length && (
              <button className="textButton" onClick={() => setLimit(sample.length)}>
                Show {sample.length - rows.length} more
              </button>
            )}
          </div>
        )}
      </div>
      <div className="panel settings">
        <div className="line spread">
          <div>
            <b>Invite older commenters to DM</b>
            <p>
              Meta only allows a private reply within 7 days of a comment. For the {n(count('public'))}{' '}
              older ones, MyChats can reply publicly under their comment instead.
            </p>
          </div>
          <button
            className="switch"
            role="switch"
            aria-checked={publicOn}
            aria-label="Invite older commenters to DM"
            onClick={() => setPublic(!publicOn)}
          >
            <i />
          </button>
        </div>
        {publicOn && (
          <div className="stack">
            <small>Replies rotate between these versions, so the thread doesn’t look copy-pasted.</small>
            {texts.map((t, i) => (
              <label key={i}>
                <span className="line spread">
                  Version {i + 1}
                  {texts.length > 1 && (
                    <button
                      className="textButton"
                      onClick={() => setTexts(texts.filter((_, k) => k !== i))}
                    >
                      Remove
                    </button>
                  )}
                </span>
                <textarea
                  rows={3}
                  dir="auto"
                  maxLength={300}
                  value={t}
                  onChange={(e) => setTexts(texts.map((x, k) => (k === i ? e.target.value : x)))}
                />
              </label>
            ))}
            <div className="savedRow">
              {texts.length < 4 && (
                <button className="textButton" onClick={() => setTexts([...texts, ''])}>
                  Add a version
                </button>
              )}
              <SavedReplies texts={texts} set={setTexts} versions={4} fits={(t) => t.length <= 300} />
            </div>
            {unanswered.map((word) => (
              <p className="note" key={word}>
                No live DM automation answers “{word}”. People who send it won’t get an automatic reply.
                Create one in Automations first.
              </p>
            ))}
          </div>
        )}
      </div>
      <div className="callout">
        <div>
          <strong>Send {n(total)} replies</strong>
          <p>
            {n(privateCount)} private{publicCount ? ' and ' + n(publicCount) + ' public' : ''} · about{' '}
            {duration(hours)} at the safe pace · {n(all - total)} skipped
          </p>
        </div>
        <button
          className="primary"
          disabled={checking || !preview || !total || (publicOn && !options.public_texts.length)}
          onClick={() =>
            void run(async () => {
              await api('batch-confirm', { id: batch.id, options })
            }, 'Sending. New comments are still answered first.')
          }
        >
          Confirm and send {n(total)}
        </button>
      </div>
    </div>
  )
}

function Sending({
  batch,
  control,
}: {
  batch: Batch
  control: (action: string, message: string) => void
}) {
  const privateSent = batch.counts['accepted:private'] ?? 0
  const publicSent = batch.counts['accepted:public'] ?? 0
  const failed = tally(batch, 'failed', 'unknown')
  const waiting = tally(batch, 'queued', 'sending')
  const cancelled = batch.status === 'cancelled'
  const sent = privateSent + publicSent
  const total = sent + failed + waiting
  const hours = Math.max(
    ((batch.counts['queued:private'] ?? 0) + (batch.counts['sending:private'] ?? 0)) / PRIVATE_PER_HOUR,
    ((batch.counts['queued:public'] ?? 0) + (batch.counts['sending:public'] ?? 0)) / PUBLIC_PER_HOUR,
  )
  const title = cancelled
    ? 'Cancelled: ' + n(sent) + ' sent, the rest skipped'
    : batch.status === 'done'
      ? failed
        ? 'Finished: ' + n(sent) + ' sent, ' + n(failed) + ' need a look'
        : 'All ' + n(sent) + ' replies sent'
      : batch.status === 'paused'
        ? 'Paused at ' + n(sent) + ' of ' + n(total)
        : 'Sending ' + n(sent) + ' of ' + n(total)
  return (
    <div className="stack">
      <div>
        <b>{title}</b>
        <small>
          {batch.status === 'sending'
            ? 'About ' + duration(hours) + ' left'
            : batch.status === 'paused'
              ? 'Nothing sends while paused. Private replies expire 7 days after the comment.'
              : ''}
        </small>
      </div>
      <Bar label="Replies sent" value={sent} max={total} />
      <dl className="tallies">
        <div>
          <dt>Private replies sent</dt>
          <dd>{n(privateSent)}</dd>
        </div>
        <div>
          <dt>Public replies posted</dt>
          <dd>{n(publicSent)}</dd>
        </div>
        <div>
          <dt>Failed or unsure</dt>
          <dd>{n(failed)}</dd>
        </div>
        <div>
          <dt>Waiting</dt>
          <dd>{n(waiting)}</dd>
        </div>
      </dl>
      {failed > 0 && <small>Failed or unsure replies are in Needs review below.</small>}
      <small>
        New comments are always answered first. Catch-up uses at most {PRIVATE_PER_HOUR} of Meta’s 750
        private replies an hour, and up to {PUBLIC_PER_HOUR} public replies an hour. If Meta slows the
        account down, sending pauses and picks up again on its own.
      </small>
      {(batch.status === 'sending' || batch.status === 'paused') && (
        <div className="line wrap">
          <button
            onClick={() =>
              batch.status === 'paused'
                ? control('batch-resume', 'Sending again.')
                : control('batch-pause', 'Paused.')
            }
          >
            {batch.status === 'paused' ? 'Resume' : 'Pause'}
          </button>
          <button
            className="danger"
            onClick={() => control('batch-cancel', 'Cancelled. The rest is skipped.')}
          >
            Cancel the rest
          </button>
        </div>
      )}
    </div>
  )
}
