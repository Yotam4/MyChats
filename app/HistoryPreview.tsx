import { useState, useRef, useEffect, useReducer } from 'react'
import { ChevronDown, ScanSearch } from 'lucide-react'
import { api } from './shared'
import { HistoryScan, dmDeadline, type Page } from '../supabase/functions/mychats/history'

const labels = {
  en: {
    title: 'Instagram comment history',
    help: 'Read-only. Resume here only. Leaving this view or reloading clears the scan.',
    lost: 'Previous scan lost. Coverage is incomplete. Reload posts and select one to restart.',
    reload: 'Reload posts',
    scope: 'Up to 50 recent posts. Only verified account-owned posts can be scanned.',
    excluded: 'Excluded because ownership could not be verified for this account',
    ownership: 'Excluded. This account must own the post.',
    headline: 'Instagram API count',
    replyRows: 'Reply rows read',
    missingAuthor: 'Unknown author',
    coverage:
      'The API count can differ. Each row counts unique top-level comments. Replies are evidence only. Coverage is limited to visible pages and saved receipts.',
    partialHint: 'Only loaded records are shown. More replies may exist.',
    flags: 'Overlapping flags',
    perPage: '20 per page',
    connect: 'Connect Instagram to read history.',
    load: 'Load posts',
    choose: 'Post or Reel',
    empty: 'No recent posts are visible.',
    start: 'Scan comments',
    retry: 'Resume',
    restart: 'Start over',
    pause: 'Pause',
    paused: 'Paused',
    complete: 'Complete',
    partial: 'Partial',
    comments: 'Reading comments',
    replies: 'Checking public replies',
    evidence: 'Checking MyChats records',
    scanned: 'Top-level rows scanned',
    unique: 'Unique top-level comments',
    duplicates: 'Duplicates',
    expired: 'DM window expired',
    missingTime: 'Unknown date',
    hidden: 'Hidden',
    public: 'Public',
    dm: 'DM',
    replied: 'Already replied',
    none: 'Not evidenced',
    unknown: 'Unknown',
    note: '“Not evidenced” means no match in visible replies or saved MyChats receipts. Manual or ManyChat replies may exist. Never assume a request is unanswered or eligible. DM receipts confirm acceptance only.',
    permission: 'Access denied or expired. Check Channels and restart.',
    limited: 'Instagram limited requests. Wait before resuming.',
    cursor: 'Page sequence changed or repeated. Start over.',
    stalled: 'No new comments in 10 consecutive pages. Resume to check the next page.',
    timeout: 'The page timed out. Resume from the last successful page.',
    unavailable: 'Page unavailable. Check the connection and resume.',
    review: 'Inspect comments',
    prev: 'Previous',
    next: 'Next',
  },
  he: {
    title: 'היסטוריית תגובות באינסטגרם',
    help: 'לקריאה בלבד. אפשר להמשיך רק כאן. יציאה מהמסך או רענון ימחקו את הסריקה.',
    lost: 'הסריקה הקודמת אבדה. הכיסוי חלקי. יש לטעון פוסטים ולבחור פוסט כדי להתחיל מחדש.',
    reload: 'טעינה מחדש',
    scope: 'עד 50 פוסטים אחרונים. רק פוסטים שהחשבון הוא הבעלים המאומת שלהם ניתנים לסריקה.',
    excluded: 'הוחרגו כי לא אומתה בעלות של החשבון',
    ownership: 'הפוסט הוחרג. נדרשת בעלות של החשבון על הפוסט.',
    headline: 'הספירה בממשק אינסטגרם',
    replyRows: 'שורות מענה שנקראו',
    missingAuthor: 'מחבר לא ידוע',
    coverage:
      'הספירה באינסטגרם עשויה להיות שונה. כל שורה בטבלה סופרת תגובות ראשיות ייחודיות. תשובות משמשות כעדות בלבד. הסריקה מוגבלת לדפים גלויים ולאישורים שנשמרו.',
    partialHint: 'מוצגות רק הרשומות שנטענו. ייתכנו תשובות נוספות.',
    flags: 'קטגוריות שעשויות לחפוף',
    perPage: '20 בעמוד',
    connect: 'יש לחבר חשבון אינסטגרם כדי לקרוא את ההיסטוריה.',
    load: 'טעינת פוסטים',
    choose: 'פוסט או ריל',
    empty: 'אין פוסטים אחרונים זמינים.',
    start: 'סריקת תגובות',
    retry: 'המשך סריקה',
    restart: 'סריקה מחדש',
    pause: 'השהיה',
    paused: 'מושהה',
    complete: 'הסריקה הושלמה',
    partial: 'סריקה חלקית',
    comments: 'קריאת תגובות',
    replies: 'בדיקת תשובות פומביות',
    evidence: 'בדיקת רשומות במערכת',
    scanned: 'שורות תגובה ראשית שנסרקו',
    unique: 'תגובות ראשיות ייחודיות',
    duplicates: 'כפילויות',
    expired: 'חלון ההודעה הפרטית נסגר',
    missingTime: 'תאריך לא ידוע',
    hidden: 'מוסתרות',
    public: 'פומבי',
    dm: 'פרטי',
    replied: 'כבר נענו',
    none: 'לא נמצאה עדות',
    unknown: 'לא ידוע',
    note: '״לא נמצאה עדות״ פירושו שאין התאמה בשרשורים הגלויים או באישורי המערכת. ייתכנו תשובות ידניות או דרך ManyChat. אין להסיק שלא ניתן מענה או שמותר לשלוח. אישור הודעה פרטית אינו הוכחת מסירה.',
    permission: 'הגישה נדחתה או פגה. בדקו את החיבור והתחילו מחדש.',
    limited: 'אינסטגרם הגבילה את קצב הבקשות. המתינו לפני המשך הסריקה.',
    cursor: 'רצף הדפים השתנה או חזר על עצמו. התחילו מחדש.',
    stalled: 'לא נמצאו תגובות חדשות ב־10 עמודים רצופים. אפשר להמשיך בסריקה מהעמוד הבא.',
    timeout: 'תם הזמן לטעינת הדף. אפשר להמשיך מהדף האחרון שנטען.',
    unavailable: 'הדף לא זמין. בדקו את החיבור והמשיכו.',
    review: 'עיון בתגובות',
    prev: 'הקודם',
    next: 'הבא',
  },
}
type Post = { id: string; caption: string; date: string; owned: boolean; headline: number | null }
const pageSize = 20
export default function HistoryPreview({
  account,
  post,
  pinned,
  select,
}: {
  account?: string
  post: string
  pinned?: Post
  select: (id: string) => void
}) {
  const [lang, language] = useState<'en' | 'he'>(() =>
    localStorage.getItem('history-language') === 'he' ? 'he' : 'en',
  )
  const t = labels[lang]
  const [lost, showLost] = useState(() => sessionStorage.getItem('history-view') === '1')
  const [posts, list] = useState<Post[]>(pinned ? [pinned] : [])
  const [error, warn] = useState<'unavailable' | 'empty'>()
  const [scan, set] = useState<HistoryScan>()
  const [busy, lock] = useState<'posts' | 'scan'>()
  const [offset, move] = useState(0)
  const [, paint] = useReducer((n) => n + 1, 0)
  const pause = useRef(false)
  useEffect(
    () => () => {
      pause.current = true
    },
    [],
  )
  async function load() {
    lock('posts')
    warn(undefined)
    try {
      const { items } = await api<{ items: Post[] }>('media', { readOnly: true })
      list(items)
      const owned = items.filter((p) => p.owned)
      if (!owned.length) warn('empty')
      if (!owned.some((p) => p.id === post)) {
        select('')
        set(undefined)
        if (owned.length) {
          showLost(false)
          sessionStorage.removeItem('history-view')
        } else if (scan) showLost(true)
      }
    } catch {
      warn('unavailable')
    } finally {
      lock(undefined)
    }
  }
  const restart = scan?.restartRequired
  const selected = posts.find((p) => p.id === post && p.owned)
  const excluded = posts.filter((p) => !p.owned).length
  async function start() {
    if (!account || !selected || busy) return
    // A one-bit warning only. No content, identifiers, cursors or results survive reload.
    sessionStorage.setItem('history-view', '1')
    const current = scan && !restart ? scan : new HistoryScan(account, post)
    warn(undefined)
    move(0)
    set(current)
    lock('scan')
    pause.current = false
    do {
      await current.advance((req) => api<Page>('preview', req))
      paint()
    } while (!current.complete && !current.issue && !pause.current)
    lock(undefined)
  }
  const totals = scan?.summary()
  return (
    <section className="panel connect preview" lang={lang} dir={lang === 'he' ? 'rtl' : 'ltr'}>
      <div className="line spread">
        <h3>{t.title}</h3>
        <button
          className="link"
          onClick={() => {
            const next = lang === 'en' ? 'he' : 'en'
            language(next)
            localStorage.setItem('history-language', next)
          }}
        >
          {lang === 'en' ? 'עברית' : 'English'}
        </button>
      </div>
      {!account ? (
        <small>{t.connect}</small>
      ) : (
        <>
          <p>{t.help}</p>
          {lost && <p role="alert">{t.lost}</p>}
          <small>
            {pinned ? (lang === 'he' ? 'הפוסט שנבחר בלבד' : 'Selected post only') : t.scope}{' '}
            {excluded > 0 && (
              <strong>
                {t.excluded} · {excluded}
              </strong>
            )}
          </small>
          <div className="line wrap">
            {!pinned && (
              <button disabled={!!busy} onClick={load}>
                {lost ? t.reload : t.load}
              </button>
            )}
            {posts.length > excluded && (
              <>
                {/* A native select handles touch, keyboard and assistive technology.
                    Its closed label is single-line, so mirror the value in wrapping text. */}
                <div className="historyPicker">
                  <span aria-hidden="true" className="grow">
                    {selected ? (
                      <>
                        {selected.date && (
                          <small>
                            <time dir="ltr">{selected.date.slice(0, 10)}</time>
                          </small>
                        )}
                        <bdi>{selected.caption || selected.id}</bdi>
                      </>
                    ) : (
                      t.choose
                    )}
                  </span>
                  <ChevronDown size={17} aria-hidden="true" />
                  <select
                    aria-label={t.choose}
                    disabled={!!busy || !!pinned}
                    value={post}
                    onChange={(e) => {
                      select(e.target.value)
                      set(undefined)
                      sessionStorage.removeItem('history-view')
                    }}
                  >
                    <option value="">{t.choose}</option>
                    {posts
                      .filter((p) => p.owned)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.date?.slice(0, 10)} · {p.caption || p.id}
                        </option>
                      ))}
                  </select>
                </div>
                {busy === 'scan' ? (
                  <button onClick={() => (pause.current = true)}>{t.pause}</button>
                ) : (
                  <button className="primary" disabled={!!busy || !selected} onClick={start}>
                    <ScanSearch size={17} />
                    {!scan ? t.start : restart ? t.restart : t.retry}
                  </button>
                )}
              </>
            )}
          </div>
          {error && <p role="alert">{t[error]}</p>}
          {scan && totals && (
            <>
              <p role="status" aria-live="polite">
                <strong>{scan.complete ? t.complete : t.partial}</strong> · {t.scanned}{' '}
                {scan.rows.size + scan.duplicates} · {t.unique} {scan.rows.size} · {t.duplicates}{' '}
                {scan.duplicates}
              </p>
              <small>
                {t.replyRows} {scan.replyRows} · {t.headline} {selected?.headline ?? t.unknown}
              </small>
              <small>{t.coverage}</small>
              {!scan.complete && (
                <small role={scan.issue ? 'alert' : undefined}>
                  {scan.issue ? t[scan.issue] : busy === 'scan' ? t[scan.phase] : t.paused}{' '}
                  {t.partialHint}
                </small>
              )}
              <table>
                <thead>
                  <tr>
                    <th />
                    <th>{t.replied}</th>
                    <th>{t.none}</th>
                    <th>{t.unknown}</th>
                  </tr>
                </thead>
                <tbody>
                  {(['public', 'dm'] as const).map((route) => (
                    <tr key={route}>
                      <th scope="row">{t[route]}</th>
                      <td>{totals[route].replied}</td>
                      <td>{scan.complete ? totals[route].none : '—'}</td>
                      <td>{totals[route].unknown}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <small>
                {t.flags} · {t.expired} {totals.expired} · {t.missingTime} {totals.missingTime} ·{' '}
                {t.hidden} {totals.hidden} · {t.missingAuthor} {totals.missingAuthor}
              </small>
              <small>{t.note}</small>
              {scan.complete && scan.rows.size > 0 && (
                <details>
                  <summary>
                    {t.review} ·{' '}
                    <bdi dir="ltr">
                      {offset + 1}–{Math.min(offset + pageSize, scan.rows.size)} / {scan.rows.size}
                    </bdi>{' '}
                    · {t.perPage}
                  </summary>
                  {[...scan.rows.values()].slice(offset, offset + pageSize).map((r) => {
                    const deadline = dmDeadline(r)
                    return (
                      <p key={r.id}>
                        <bdi>{r.text || r.id}</bdi>
                        <small>
                          <bdi>{r.at.slice(0, 10)}</bdi> · {t.public} {t[r.public]} · {t.dm}{' '}
                          {t[r.dm ?? 'unknown']}
                          {deadline && ' · ' + t[deadline]}
                          {r.hidden && ' · ' + t.hidden}
                          {!r.person && ' · ' + t.missingAuthor}
                        </small>
                      </p>
                    )
                  })}
                  <div className="line wrap">
                    <button disabled={!offset} onClick={() => move(offset - pageSize)}>
                      {t.prev}
                    </button>
                    <bdi dir="ltr">
                      {offset + 1}–{Math.min(offset + pageSize, scan.rows.size)} / {scan.rows.size}
                    </bdi>
                    <button
                      disabled={offset + pageSize >= scan.rows.size}
                      onClick={() => move(offset + pageSize)}
                    >
                      {t.next}
                    </button>
                  </div>
                </details>
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}
