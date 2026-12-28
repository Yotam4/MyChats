import { useEffect, useState } from 'react'
import { ChevronRight, Pencil } from 'lucide-react'
import { choicesOf, publicOnly, type Rule } from '../supabase/functions/mychats/engine'
import { api, Icon, Sheet, usable, type Workspace } from './shared'
import { Thumb } from './RecoveryRun'
import type { Overview } from './Stats'

export type Saved = Rule & { id: string; draft?: Rule | null }
// The photos of the posts, asked for once in a while: this page opens often. Per account.
let photos: { account: string; at: number; list: Promise<Record<string, string | undefined>> } | null =
  null
export function usePhotos(ws: Workspace) {
  const [found, set] = useState<Record<string, string | undefined>>({})
  const link = ws.connections.find((c) => c.channel === 'instagram')
  const account = usable(link) && ws.rules.some((r) => r.media) ? (link?.account ?? '') : ''
  useEffect(() => {
    if (!account) return
    if (photos?.account !== account || Date.now() - photos.at > 10 * 60000) {
      const list = api<{ items: { id: string; thumbnail?: string }[] }>('media').then((v) =>
        Object.fromEntries(v.items.map((i) => [i.id, i.thumbnail])),
      )
      const mine = (photos = { account, at: Date.now(), list })
      // Without photos the list still works. The next visit asks again.
      list.catch(() => photos === mine && (photos = null))
    }
    let live = true
    photos.list.then((v) => live && set(v)).catch(() => {})
    return () => {
      live = false
    }
  }, [account])
  return found
}
const hasLinks = (r: Rule) => choicesOf(r).some((c) => c.links.length > 0)
const count = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many)
function Words({ rule: r }: { rule: Rule }) {
  const dm = r.trigger === 'dm'
  const where = dm || r.media ? '' : ' on all posts'
  if (r.mode === 'any') return <>{(dm ? 'Any message' : 'Any comment') + where}</>
  return (
    <>
      {dm ? 'Messages with ' : 'Comments with '}
      <bdi>{r.keywords.join(', ')}</bdi>
      {where && ',' + where}
    </>
  )
}
function facts(r: Rule, o?: Overview | null) {
  if (!o) return '\u00a0'
  const what = r.trigger === 'dm' ? 'message' : 'comment'
  const others = !!o.others && count(o.others, 'reply', 'replies') + ' to other comments'
  if (!o.commented)
    return others ? 'No keyword comments in 30 days, ' + others : 'No ' + what + 's in 30 days'
  return [
    count(o.commented, what),
    publicOnly(r) ? count(o.replied, 'reply', 'replies') : count(o.dm, 'DM'),
    hasLinks(r) && count(o.clicked, 'click'),
    others,
  ]
    .filter(Boolean)
    .join(', ')
}
const Photo = ({ rule, src }: { rule: Rule; src?: string }) =>
  rule.media ? <Thumb src={src} /> : <Icon channel={rule.channel} />

export function RuleRow({
  rule: r,
  o,
  photo,
  open,
  edit,
  toggle,
}: {
  rule: Saved
  o?: Overview | null
  photo?: string
  open: () => void
  edit: () => void
  toggle: () => void
}) {
  return (
    <div className={'ruleRow autoRow' + (r.enabled ? '' : ' off')}>
      <button className="autoOpen" onClick={open} aria-haspopup="dialog">
        <Photo rule={r} src={photo} />
        <span>
          <b>
            <bdi>{r.name}</bdi>
            {r.draft && (
              <span className="chip draft" title="Unpublished changes">
                Draft
              </span>
            )}
          </b>
          <span>
            <Words rule={r} />
          </span>
          <span className="autoFacts">{facts(r, o)}</span>
        </span>
      </button>
      {/* A phone has no room for it: there it is in the panel the row opens. */}
      <button className="icon" aria-label="Edit" onClick={edit}>
        <Pencil size={17} />
      </button>
      <button
        role="switch"
        aria-label={'Enable ' + r.name}
        aria-checked={!!r.enabled}
        className="switch"
        onClick={toggle}
      >
        <i />
      </button>
    </div>
  )
}

// One automation: how it does, and what can be done with it.
export function RuleSheet({
  rule: r,
  o,
  photo,
  close,
  edit,
  stats,
  copy,
  remove,
}: {
  rule: Saved
  o?: Overview | null
  photo?: string
  close: () => void
  edit: () => void
  stats: () => void
  copy: () => void
  remove: () => void
}) {
  const only = publicOnly(r)
  const bars: [string, number][] = o
    ? [
        [r.trigger === 'dm' ? 'Messaged' : 'Commented', o.commented],
        [only ? 'Got a reply' : 'Got the DM', only ? o.replied : o.dm],
        ...(hasLinks(r) ? ([['Clicked the link', o.clicked]] as [string, number][]) : []),
      ]
    : []
  const notes = [
    r.draft && 'It has changes that are not published yet.',
    r.priority !== 50 && 'Priority ' + r.priority + '.',
  ].filter(Boolean)
  return (
    <Sheet title={r.name} close={close} plain>
      <div className="autoWho">
        <Photo rule={r} src={photo} />
        <div>
          <h2>
            <bdi>{r.name}</bdi>
          </h2>
          <p>
            <Words rule={r} />
          </p>
        </div>
      </div>
      {notes.length > 0 && <p>{notes.join(' ')}</p>}
      {!!o?.commented && (
        <dl className="autoBars">
          {bars.map(([name, n]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{n}</dd>
              <i style={{ width: Math.max(1, Math.min(100, (n / o.commented) * 100)) + '%' }} />
            </div>
          ))}
        </dl>
      )}
      {o && !o.commented && <p>{facts(r, o)}.</p>}
      <button className="primary" onClick={edit}>
        Edit
      </button>
      <div className="sheetRows">
        <button onClick={stats}>
          All stats <ChevronRight size={17} aria-hidden />
        </button>
        <button onClick={copy}>Make a copy</button>
        {r.enabled ? (
          <p>To delete it, turn it off first.</p>
        ) : (
          <button className="bad" onClick={remove}>
            Delete
          </button>
        )}
      </div>
    </Sheet>
  )
}
