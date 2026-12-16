import { useState, useEffect } from 'react'
import { api, type Workspace, type Boundary } from './shared'
const he = /^he\b/i.test(navigator.language)
type Slice = Pick<Workspace, 'rules' | 'events' | 'threads' | 'next'>
type Filters = { query?: string; media?: string; channel?: string; thread?: string; state?: string }
const empty: Slice = { rules: [], threads: [], events: [] }
// Replace pages, never append an unbounded list. Bind cursors and pending
// responses to the exact active filters, even while typing or navigating back.
export function usePage(ws: Workspace, view: string, filters: Filters = {}, skip = false) {
  const options = Object.fromEntries(Object.entries(filters).filter(([, v]) => !!v))
  if (options.query) options.query = options.query.trim()
  const key = JSON.stringify([view, options, ws.connections.map((c) => c.scope)])
  const [cursor, set] = useState<{ key: string; past: Boundary[] }>({ key, past: [] })
  const past = cursor.key === key ? cursor.past : []
  const local = ws.view === view && !Object.keys(options).length && !past.length
  const [response, store] = useState<{ request: string; data: Slice; error?: string }>()
  const request = JSON.stringify({ view, ...options, after: past.at(-1) })
  const token = key + request
  const [version, retry] = useState(0)
  useEffect(() => {
    if (skip || local) return
    const c = new AbortController()
    const timeout = setTimeout(
      () =>
        api<Slice>('browse', JSON.parse(request), c.signal)
          .then((data) => {
            if (!c.signal.aborted) store({ request: token, data })
          })
          .catch((e) => {
            if (!c.signal.aborted) store({ request: token, data: empty, error: e.message })
          }),
      options.query ? 240 : 0,
    )
    return () => {
      clearTimeout(timeout)
      c.abort()
    }
  }, [token, local, skip, ws, version])
  const result = response?.request === token ? response : undefined
  const data = local ? ws : (result?.data ?? empty)
  const label = he ? 'עמוד' : 'Page'
  const move = (past: Boundary[]) => {
    store(undefined)
    set({ key, past })
  }
  const controls = skip ? null : !local && !result ? (
    <small role="status">{he ? 'טוען…' : 'Loading…'}</small>
  ) : !local && result?.error ? (
    <div role="alert">
      {result.error} <button onClick={() => retry(version + 1)}>{he ? 'ניסיון חוזר' : 'Retry'}</button>
    </div>
  ) : data.next || past.length > 0 ? (
    <div className="line wrap pager" dir={he ? 'rtl' : 'ltr'}>
      <button disabled={!past.length} onClick={() => move(past.slice(0, -1))}>
        {he ? 'הקודם' : 'Previous page'}
      </button>
      <small role="status">
        {label} {past.length + 1}
      </small>
      <button disabled={!data.next} onClick={() => data.next && move([...past, data.next])}>
        {he ? 'הבא' : 'Next page'}
      </button>
    </div>
  ) : null
  return { data, controls, loading: !skip && !local && !result }
}
