import { useEffect, useRef, useState } from 'react'
import { Image, ExternalLink, RotateCw } from 'lucide-react'
import { normalize, type Rule } from '../supabase/functions/mychats/engine'
import { api, type Link } from './shared'
import { hebrew as he } from './FollowGate'
import type { Visit } from './navigation'

type Stats = { total: number; live: number }
export type Post = {
  id: string
  date: string
  caption: string
  type: string
  thumbnail?: string
  url?: string
  stats?: Stats
  owned?: boolean
  headline: number | null
}
type Cursor = { after: string; proof: string }
type Result = {
  items: Post[]
  ref?: string
  all?: Stats
  excluded: number
  next: Cursor | null
  issue?: keyof typeof errors
  wait?: number
}
const errors = {
  permission: he
    ? 'בדקו את חיבור אינסטגרם במסך הערוצים.'
    : 'Check Instagram access in Channels and reconnect.',
  missing: he
    ? 'הפוסט נמחק או אינו זמין לחשבון הזה.'
    : 'This post was deleted or isn’t available to this account.',
  cursor: he ? 'רצף העמודים השתנה. טענו מחדש.' : 'The page sequence changed. Refresh the posts.',
  limited: he
    ? 'אינסטגרם הגבילה את הקצב. נסו שוב לאחר ההמתנה.'
    : 'Instagram rate limit reached. Wait before retrying.',
  unavailable: he ? 'הטעינה נכשלה. נסו שוב.' : 'Unable to load posts. Please retry.',
}
type Pages = Result & { seen: Set<string>; omitted: number }
const empty: Pages = { items: [], seen: new Set(), omitted: 0, excluded: 0, next: null }
let cache: { scope: string; at: number; data: Pages } | undefined
let opened: { ref: string; scope: string; result: Result; at: number } | undefined
export function expirePosts() {
  opened = undefined
  cache = undefined
}
window.addEventListener('expired', expirePosts)
function usePosts(scope?: string) {
  const [data, set] = useState<Pages>(empty),
    [error, warn] = useState(''),
    [busy, lock] = useState(false),
    [wait, delay] = useState(0)
  const active = useRef<AbortController | null>(null)
  const [query, find] = useState(''),
    [offset, move] = useState(0)
  const latestQuery = useRef('')
  const size = 20
  useEffect(() => {
    if (wait > 0) {
      const timer = setTimeout(() => delay(wait - 1), 1000)
      return () => clearTimeout(timer)
    }
  }, [wait])
  async function load(prior = empty) {
    if (!scope || wait || active.current) return
    const controller = new AbortController()
    active.current = controller
    lock(true)
    warn('')
    try {
      const res = await api<Result>('catalogue', { cursor: prior.next ?? undefined }, controller.signal)
      if (controller.signal.aborted) return
      if (res.issue) {
        if (res.issue === 'permission') {
          set(empty)
          expirePosts()
        }
        delay(res.wait ?? 0)
        throw Error(errors[res.issue])
      }
      const seen = new Set(prior.seen)
      if (res.next && seen.has(res.next.proof)) throw Error(errors.cursor)
      if (res.next) seen.add(res.next.proof)
      const unique = new Map([...prior.items, ...res.items].map((p) => [p.id, p]))
      const evicted = Math.max(0, unique.size - 2500)
      const next = {
        ...res,
        seen,
        excluded: prior.excluded + res.excluded,
        omitted: prior.omitted + evicted,
        items: [...unique.values()].slice(-2500),
      }
      cache = { scope, at: Date.now(), data: next }
      set(next)
      if (prior === empty) move(0)
      else if (unique.size > prior.items.length && !normalize(latestQuery.current))
        move(Math.floor(Math.max(0, prior.items.length - evicted) / size) * size)
    } catch (e) {
      if (!controller.signal.aborted) warn(e instanceof Error ? e.message : errors.unavailable)
    } finally {
      if (active.current === controller) {
        lock(false)
        active.current = null
      }
    }
  }
  useEffect(() => {
    set(empty)
    warn('')
    move(0)
    lock(false)
    if (scope && cache?.scope === scope && Date.now() - cache.at < 60000) set(cache.data)
    else if (scope) void load()
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [scope])
  const term = normalize(query)
  const filtered = term
    ? data.items.filter((p) => normalize([p.caption, p.date, p.type, p.id].join(' ')).includes(term))
    : data.items
  const at = Math.min(offset, Math.max(0, Math.floor((filtered.length - 1) / size) * size))
  const items = filtered.slice(at, at + size)
  const controls = (
    <div className="postControls" dir={he ? 'rtl' : 'ltr'}>
      <div className="line wrap">
        <input
          className="grow"
          type="search"
          dir="auto"
          value={query}
          placeholder={he ? 'חיפוש בפוסטים שנטענו' : 'Search loaded posts'}
          aria-label={he ? 'חיפוש בפוסטים שנטענו' : 'Search loaded posts'}
          onChange={(e) => {
            latestQuery.current = e.target.value
            find(e.target.value)
            move(0)
          }}
        />
        <button
          type="button"
          disabled={busy || !!wait}
          onClick={() => void load()}
          aria-label={he ? 'רענון פוסטים' : 'Refresh posts'}
        >
          <RotateCw size={16} />
        </button>
      </div>
      <small>
        {he
          ? 'החיפוש בתאריך, בסוג וב־160 התווים הראשונים של הפוסטים שנטענו בלבד.'
          : 'Search checks dates, types and the first 160 caption characters of loaded posts only.'}
      </small>
      <small role="status">
        {he ? 'נטענו' : 'Loaded'} {data.items.length} · {filtered.length ? at + 1 : 0}–
        {at + items.length} / {filtered.length}
        {data.next
          ? he
            ? ' · יש עוד באינסטגרם'
            : ' · More available on Instagram'
          : data.items.length > 0 && !error
            ? he
              ? ' · סוף התוצאות הזמינות'
              : ' · End of available pages'
            : ''}
        {data.excluded > 0 &&
          ' · ' + data.excluded + (he ? ' ללא אימות בעלות' : ' ownership unverified')}
        {data.omitted > 0 &&
          ' · ' + data.omitted + (he ? ' הוסרו מהזיכרון' : ' earlier results evicted')}
      </small>
      {error && (
        <small role="alert" className="error">
          {error} {wait > 0 && wait + 's'}
        </small>
      )}
      <div className="line wrap">
        {filtered.length > size && (
          <>
            <button type="button" disabled={!at} onClick={() => move(at - size)}>
              {he ? 'הקודם' : 'Previous posts'}
            </button>
            <button
              type="button"
              disabled={at + size >= filtered.length}
              onClick={() => move(at + size)}
            >
              {he ? 'הבא' : 'Next posts'}
            </button>
          </>
        )}
        {(data.next || busy || error) && (
          <button
            type="button"
            disabled={busy || !!wait}
            onClick={() => void load(data.next ? data : empty)}
          >
            {busy
              ? he
                ? 'בטעינה…'
                : 'Loading…'
              : error
                ? he
                  ? 'נסו שוב'
                  : 'Retry posts'
                : he
                  ? 'טעינת פוסטים ישנים'
                  : 'Load older posts'}
          </button>
        )}
      </div>
    </div>
  )
  return { items, controls, all: data.all, busy, allItems: data.items }
}
function Thumb({ post }: { post: Post }) {
  const [broken, fail] = useState(false)
  return post.thumbnail && !broken ? (
    <img
      loading="lazy"
      referrerPolicy="no-referrer"
      src={post.thumbnail}
      alt=""
      onError={() => fail(true)}
    />
  ) : (
    <span className="postPlaceholder">
      <Image size={21} aria-hidden />
    </span>
  )
}
function caption(p: Post) {
  return [p.date?.slice(0, 10), p.type, p.caption || p.id].filter(Boolean).join(' · ')
}
function external(p: Post) {
  return (
    p.url && (
      <a className="line" href={p.url} target="_blank" rel="noreferrer">
        {he ? 'פתיחה באינסטגרם' : 'View on Instagram'} <ExternalLink size={14} />
      </a>
    )
  )
}
export function usePost(key: string | undefined, byRef: boolean, scope?: string) {
  const [response, store] = useState<{ token: string; result: Result }>(),
    [version, retry] = useState(0)
  const token = JSON.stringify([key, scope, byRef, version])
  const result = response?.token === token ? response.result : undefined
  useEffect(() => {
    if (!key || !scope) return
    const set = (result: Result) => store({ token, result })
    if (byRef && opened?.ref === key && opened.scope === scope && Date.now() - opened.at < 5000) {
      set(opened.result)
      opened = undefined
      return
    }
    const c = new AbortController()
    api<Result>('catalogue', byRef ? { ref: key } : { media: key }, c.signal)
      .then((v) => {
        if (!c.signal.aborted) set(v)
      })
      .catch(() => {
        if (!c.signal.aborted) set({ ...empty, issue: 'unavailable' })
      })
    return () => c.abort()
  }, [key, byRef, scope, version])
  const item = result?.items?.[0]
  return {
    item,
    error: result?.issue ? (
      <div role="alert">
        {errors[result.issue]}{' '}
        <button type="button" onClick={() => retry(version + 1)}>
          {he ? 'ניסיון חוזר' : 'Retry'}
        </button>
      </div>
    ) : null,
  }
}
export function PostPicker({
  connection,
  selected,
  change,
}: {
  connection?: Link
  selected: string
  change: (id: string) => void
}) {
  const { items, controls, allItems } = usePosts(connection?.scope)
  const { item, error } = usePost(selected, false, connection?.scope)
  const pinned = allItems.find((p) => p.id === selected) ?? item
  return (
    <>
      <label>
        {he ? 'פוסט או ריל' : 'Post or Reel'}
        <select
          aria-label={he ? 'פוסט או ריל' : 'Post or Reel'}
          value={selected}
          onChange={(e) => change(e.target.value)}
        >
          <option value="">{he ? 'כל הפוסטים והרילים' : 'All eligible posts and Reels'}</option>
          {selected && !items.some((p) => p.id === selected) && (
            <option value={selected}>{pinned ? caption(pinned) : selected}</option>
          )}
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {caption(i)}
            </option>
          ))}
        </select>
        <small>
          {!connection
            ? he
              ? 'חברו את אינסטגרם לבחירת פוסט.'
              : 'Connect Instagram to pick a specific post.'
            : selected
              ? he
                ? 'רק תגובות לפוסט שנבחר.'
                : 'Only comments on the selected post will match.'
              : he
                ? 'כולל פוסטים עתידיים.'
                : 'Includes future posts. Select a post to limit the audience.'}
        </small>
      </label>
      {connection && controls}
      <div className="mediaStrip">
        {items.slice(0, 8).map((p) => (
          <button
            type="button"
            key={p.id}
            aria-label={'Choose ' + (p.caption || p.id)}
            aria-pressed={p.id === selected}
            onClick={() => change(p.id)}
          >
            <Thumb key={p.thumbnail} post={p} />
          </button>
        ))}
      </div>
      {selected &&
        connection &&
        (error ??
          (item?.id === selected ? (
            <details className="postDetail">
              <summary>{he ? 'פרטי הפוסט' : 'Selected post details'}</summary>
              <p dir="auto">{item.caption}</p>
              {external(item)}
            </details>
          ) : (
            <small role="status">{he ? 'בודקים את הפוסט…' : 'Checking post…'}</small>
          )))}
    </>
  )
}
export function Library({ scope, visit }: { scope: string; visit: Visit }) {
  const { items, controls, all } = usePosts(scope)
  const [opening, open] = useState(''),
    [issue, warn] = useState('')
  const action = useRef<AbortController | null>(null)
  useEffect(() => () => action.current?.abort(), [])
  async function choose(media: string) {
    if (action.current) return
    const c = new AbortController()
    action.current = c
    open(media)
    warn('')
    try {
      const data = await api<Result>('catalogue', { media, remember: true }, c.signal)
      if (c.signal.aborted) return
      if (!data.ref) warn(errors[data.issue ?? 'missing'])
      else {
        opened = { ref: data.ref, scope, result: data, at: Date.now() }
        visit({ kind: 'post', id: data.ref })
      }
    } catch {
      if (!c.signal.aborted) warn(errors.unavailable)
    } finally {
      action.current = null
      open('')
    }
  }
  return (
    <section className="stack" dir={he ? 'rtl' : 'ltr'}>
      <h2>{he ? 'פוסטים ורילים' : 'Posts and Reels'}</h2>
      {controls}
      {all && (
        <small>
          {he ? 'אוטומציות לכל הפוסטים' : 'All-post rules'} · {all.live} / {all.total}{' '}
          {he ? 'מופעלות' : 'enabled'}
        </small>
      )}
      {issue && <p role="alert">{issue}</p>}
      <div className="postGrid">
        {items.map((p) => (
          <button
            key={p.id}
            className="panel postCard"
            disabled={!!opening}
            onClick={() => void choose(p.id)}
          >
            <Thumb post={p} />
            <span>
              <small>
                {p.type} · {p.date?.slice(0, 10)}
              </small>
              <bdi>{p.caption || p.id}</bdi>
              <small>
                {opening === p.id
                  ? '…'
                  : p.stats
                    ? p.stats.live + ' / ' + p.stats.total + (he ? ' מופעלות' : ' enabled')
                    : he
                      ? 'ללא כלל ייעודי'
                      : 'No post rules'}
              </small>
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}
export function PostHeading({ post }: { post: Post }) {
  return (
    <section className="panel stack postDetail" dir={he ? 'rtl' : 'ltr'}>
      <h2>
        {post.type || 'Instagram'} · <bdi>{post.date?.slice(0, 10)}</bdi>
      </h2>
      <p dir="auto">{post.caption || post.id}</p>
      {external(post)}
      <small>
        {he
          ? 'קישור השיתוף הפנימי נמצא בשורת הכתובת. נדרשת כניסה למערכת.'
          : 'Share this MyChats page using the address bar. Operators must sign in.'}
      </small>
    </section>
  )
}
export function Conflicts({ rule }: { rule: Rule }) {
  const [message, set] = useState('')
  const { id, media, channel, trigger, keywords, exclusions, mode } = rule
  const key = JSON.stringify({ id, media, channel, trigger, keywords, exclusions, mode })
  useEffect(() => {
    set('')
    if (!keywords.length) return
    const c = new AbortController()
    const timer = setTimeout(
      () =>
        api<{ items: { name: string; media: string }[]; count: number; partial: boolean }>(
          'conflicts',
          JSON.parse(key),
          c.signal,
        )
          .then((v) => {
            if (c.signal.aborted) return
            if (v.count || v.partial)
              set(
                (he
                  ? 'חפיפה אפשרית. הכלל לפוסט קודם, אחריו עדיפות ואז מזהה. רק כלל אחד יופעל. '
                  : 'Possible overlap. Specific post wins, then priority, then ID. One reply only. ') +
                  v.items
                    .map((i) => i.name + (!i.media ? (he ? ' (כל הפוסטים)' : ' (all posts)') : ''))
                    .join(', ') +
                  (v.partial
                    ? he
                      ? ' · נבדקו 200 כללים בלבד'
                      : ' · Checked the first 200 rules only'
                    : ''),
              )
          })
          .catch(() => {
            if (!c.signal.aborted) set(he ? 'בדיקת החפיפה נכשלה' : 'Overlap check unavailable')
          }),
      300,
    )
    return () => {
      clearTimeout(timer)
      c.abort()
    }
  }, [key])
  return message ? (
    <small className="gateLock" role="status" dir="auto">
      {message}
    </small>
  ) : null
}
