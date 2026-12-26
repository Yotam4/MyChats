import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity as ActivityIcon,
  ArrowRight,
  ArrowDown,
  AtSign,
  CheckCheck,
  Eye,
  EyeOff,
  Inbox as Tray,
  History,
  Layers,
  Link2,
  LockKeyhole,
  LogOut,
  Mail,
  MessageCircle,
  RefreshCw,
  Workflow,
  X,
  Zap,
} from 'lucide-react'
import '@fontsource-variable/inter'
import './style.css'
import {
  Logo,
  Icon,
  api,
  backClosed,
  undoBack,
  merge,
  names,
  session,
  type Link,
  type Task,
  type Workspace,
} from './shared'
import type { Channel } from '../supabase/functions/mychats/engine'
import Connections, { connect } from './Connections'
import Rules from './Rules'
import PasswordReset from './PasswordReset'
import Recovery, { forget, RunLine } from './Recovery'
import { Inbox, Activity, forget as forgetDrafts } from './Inbox'

const pages = {
  Automations: [Workflow, 'Manage how your accounts respond to comments and messages.'],
  Inbox: [Tray, 'Review conversations and take over from an automation.'],
  Recovery: [History, 'Pick a post. We’ll find who never got an answer.'],
  Activity: [ActivityIcon, 'See what happened to each incoming message and reply.'],
  Channels: [Link2, 'Authorize the accounts you manage for El Hamaayan.'],
} as const
type Page = keyof typeof pages
const params = new URLSearchParams(location.search)
const pageAt = (hash: string) =>
  (Object.keys(pages) as Page[]).find((p) => '#' + p.toLowerCase() === hash)
// The page is in the address, so a reload stays on it.
const landed = pageAt(location.hash)
const isReset = location.pathname === '/reset-password'
const returning =
  !isReset && params.has('state')
    ? JSON.parse(sessionStorage.getItem('oauth') || '{}').channel
    : undefined
// Confirmation links can contain bearer tokens. Never persist a session from an
// unsolicited URL. Drop the fragment before rendering, then use password login.
const confirmation = (() => {
  const hash = new URLSearchParams(location.hash.slice(1))
  if (hash.get('type') === 'signup' && hash.has('access_token')) return 'confirmed'
  if (!params.has('state') && (hash.has('error') || params.has('error_code'))) return 'expired'
  return ''
})()
const resetReturn =
  isReset && !location.hash && [...params.keys()].length === 1 && params.has('code')
    ? params.get('code')
    : null
const invalidReset = isReset && !!(location.hash || location.search) && !resetReturn
if (location.search || (location.hash && !landed))
  history.replaceState({}, '', location.pathname + (params.has('state') && !isReset ? '#channels' : ''))
// A reload starts with nothing open.
else if (history.state?.layer) history.replaceState({}, '')
function LoginForm({ run }: { run: Task }) {
  const [newUser, set] = useState(false),
    [show, reveal] = useState(false)
  const [status, update] = useState<string>(confirmation)
  const [email, setEmail] = useState('')
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        const fields = Object.fromEntries(new FormData(e.currentTarget))
        void run(async () => {
          const result = await api<{ access?: string; refresh?: string; confirm?: boolean }>(
            newUser ? 'signup' : 'login',
            fields,
          )
          if (result.access)
            session.set({
              access: result.access,
              refresh: result.refresh ?? '',
              id: crypto.randomUUID(),
            })
          else if (result.confirm) {
            set(false)
            update('sent')
          }
        })
      }}
    >
      <div>
        <div className="eyebrow">
          <Layers size={15} /> EL HAMAAYAN
        </div>
        <h1>{newUser ? 'Set up your login' : 'Welcome back'}</h1>
        <p>
          {newUser
            ? 'Use the email approved for this workspace.'
            : 'Sign in to manage your conversations.'}
        </p>
      </div>
      {status && (
        <div className="note" role="status">
          {status === 'confirmed'
            ? 'Email confirmed. Sign in to open MyChats.'
            : status === 'expired'
              ? 'This confirmation link is expired or invalid. Enter your email below to request another.'
              : 'Check your email for a confirmation link, then sign in here.'}
        </div>
      )}
      <label>
        Email address
        <div className="field">
          <Mail />
          <input
            name="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            type="email"
            required
            placeholder="you@company.com"
            autoComplete="email"
          />
        </div>
      </label>
      {(status === 'sent' || status === 'expired') && (
        <button
          type="button"
          className="link"
          disabled={!email}
          onClick={() =>
            void run(async () => {
              await api('resend', { email })
              update('sent')
            }, 'Confirmation requested. Check your email.')
          }
        >
          Resend confirmation
        </button>
      )}
      <label>
        Password
        <div className="field">
          <LockKeyhole />
          <input
            name="password"
            type={show ? 'text' : 'password'}
            required
            minLength={newUser ? 12 : 8}
            placeholder={newUser ? 'At least 12 characters' : 'Enter your password'}
            autoComplete={newUser ? 'new-password' : 'current-password'}
          />
          <button
            type="button"
            className="icon"
            aria-label="Show or hide password"
            onClick={() => reveal(!show)}
          >
            {show ? <EyeOff /> : <Eye />}
          </button>
        </div>
      </label>
      <button className="primary">
        {newUser ? 'Create login' : 'Sign in'}
        <ArrowRight size={18} />
      </button>
      {!newUser && (
        <a className="link resetLink" href="/reset-password">
          Forgot password?
        </a>
      )}
      <button
        type="button"
        className="link"
        onClick={() => {
          set(!newUser)
          update('')
        }}
      >
        {newUser ? 'Return to sign in' : 'First time here? Set up your login'}
      </button>
    </form>
  )
}

function LoginScreen({ children }: { children: React.ReactNode }) {
  return (
    <main className="login">
      <div className="loginBody">
        <Logo />
        {children}
        <small>
          <LockKeyhole size={13} /> Private workspace · Access by invitation
        </small>
      </div>
      <div className="art" aria-hidden="true">
        <div className="orbit" />
        <div className="orbit smallRing" />
        <div className="flow">
          <div className="node incoming">
            <Icon channel="instagram" />
            <div>
              <small>TRIGGER</small>
              <b>New comment</b>
            </div>
            <MessageCircle />
          </div>
          <div className="wire">
            <ArrowDown />
          </div>
          <div className="node filter">
            <span className="lightning">
              <Zap size={22} />
            </span>
            <div>
              <small>CONDITION</small>
              <b>Keyword matches</b>
            </div>
            <i />
          </div>
          <div className="wire">
            <ArrowDown />
          </div>
          <div className="node outgoing">
            <span className="mail">
              <Mail />
            </span>
            <div>
              <small>ACTION</small>
              <b>Send private reply</b>
            </div>
            <CheckCheck />
          </div>
        </div>
      </div>
    </main>
  )
}
const day = 86400000
// Meta business-login tokens cannot renew themselves: warn two weeks ahead. Other
// channels renew automatically, so they only show here once a token has run out.
function Expiry({ connections, run }: { connections: Link[]; run: Task }) {
  const now = Date.now()
  const due = connections.filter((c) => {
    if (!c.connected || !c.expires) return false
    const left = Date.parse(c.expires) - now
    return left <= 0 || (c.instagram_login === 'unified' && left < 14 * day)
  })
  return due.map((c) => {
    const left = Date.parse(c.expires!) - now
    const days = Math.floor(left / day)
    const gone = left <= 0
    const when = days < 1 ? 'in less than a day' : 'in ' + days + (days === 1 ? ' day' : ' days')
    return (
      <div key={c.channel} className={'expiry' + (gone ? ' gone' : '')} role={gone ? 'alert' : 'status'}>
        <span>
          {gone
            ? names[c.channel] + ' is disconnected. Replies are skipped until you reconnect.'
            : names[c.channel] + ' disconnects ' + when + '. Reconnect to keep replies going.'}
        </span>
        <button onClick={() => connect(c, run)} aria-label={'Reconnect ' + names[c.channel]}>
          Reconnect
        </button>
      </div>
    )
  })
}
function App() {
  const [ws, set] = useState<Workspace>()
  const [busy, lock] = useState(Boolean(session.get()))
  const [page, setPage] = useState<Page>(params.has('state') ? 'Channels' : (landed ?? 'Automations'))
  const activePage = useRef(page)
  const requestID = useRef(0)
  const summary = (p: Page) => p === 'Channels' || p === 'Automations'
  function go(p: Page, push = true) {
    if (push && p !== activePage.current)
      // Leaving from something open: its entry becomes the new page's.
      window.history[window.history.state?.layer ? 'replaceState' : 'pushState'](
        {},
        '',
        '#' + p.toLowerCase(),
      )
    activePage.current = p
    setPage(p)
  }
  const nav = useRef(0)
  async function navigate(p: Page, push = true) {
    const mine = nav.current + 1
    // Back already changed the address: return to it when the page can't follow.
    const stay = () => {
      if (!push) undoBack('#' + activePage.current.toLowerCase())
    }
    if (summary(activePage.current) && !summary(p)) {
      if (running.current) return stay()
      nav.current = mine
      running.current = true
      lock(true)
      try {
        await refresh(p)
      } catch (e) {
        say(e instanceof Error ? e.message : 'Could not load conversations.')
        if (nav.current === mine) stay()
        return
      } finally {
        running.current = false
        lock(false)
      }
    }
    // They went on to another page while this one was loading.
    if (nav.current > mine) return
    nav.current = mine
    focusThread('')
    start(undefined)
    editRule('')
    go(p, push)
    if (p !== 'Recovery') wanted.current = undefined
  }
  // The check to open on the Recovery page, when its line on another page was tapped.
  const wanted = useRef<string | undefined>(undefined)
  // The automation to open on the Automations page, when another page's Edit was tapped.
  const [editing, editRule] = useState('')
  const followBack = useRef<() => void>(() => {})
  followBack.current = () => {
    if (backClosed(running.current)) return
    const p = pageAt(location.hash) ?? 'Automations'
    if (p !== activePage.current) void navigate(p, false)
  }
  useEffect(() => {
    const back = () => followBack.current()
    window.addEventListener('popstate', back)
    return () => window.removeEventListener('popstate', back)
  }, [])
  const [starter, start] = useState<Channel>()
  const [channel, select] = useState<Channel>(returning ?? 'instagram')
  const [thread, focusThread] = useState('')
  const [notice, notify] = useState('')
  const undo = useRef<(() => void) | undefined>(undefined)
  const timer = useRef<number>(0)
  function say(text: string, back?: () => void) {
    undo.current = back
    notify(text)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => notify(''), 7000)
  }
  // Activity pages hold message history; after the first full load the poll asks only
  // for what changed since the last answer.
  const history = useRef<string | undefined>(undefined)
  // A delta only adds or updates rows. Reload everything every 15 polls (5 minutes) and
  // whenever a channel connects, disconnects or changes account, so erased contacts and
  // disconnected accounts leave the screen.
  const polls = useRef(0)
  const accounts = useRef('')
  async function refresh(target = activePage.current, poll = false) {
    const current = ++requestID.current
    const owner = session.get()?.id
    if (!owner) return
    const since = poll && !summary(target) && ++polls.current % 15 !== 0 ? history.current : undefined
    let value = await api<Workspace>('workspace', since ? { since } : { summary: summary(target) })
    if (value.full) value = await api<Workspace>('workspace', { summary: false })
    // Ignore an answer that arrives after sign-out, a different sign-in or a newer request.
    if (current !== requestID.current || owner !== session.get()?.id) return
    const linked = value.connections.map((c) => c.channel + ':' + (c.connected ? c.account : '')).join()
    if (since && linked !== accounts.current) {
      accounts.current = linked
      history.current = undefined
      return refresh(target)
    }
    accounts.current = linked
    history.current = summary(target) ? undefined : value.cursor
    set((prev) => (since && !value.full && prev ? merge(prev, value) : value))
  }
  const running = useRef(false)
  const run: Task = async (task, message, back) => {
    if (running.current) return
    running.current = true
    lock(true)
    // Undo is for the last thing done only.
    if (undo.current) {
      undo.current = undefined
      notify('')
    }
    try {
      await task()
      await refresh()
      if (message) say(message, back)
    } catch (e) {
      // Often because something changed meanwhile: show how it is now, for the next try.
      await refresh().catch(() => {})
      say(e instanceof Error ? e.message : 'Request failed.')
    } finally {
      running.current = false
      lock(false)
    }
  }
  useEffect(() => {
    function reset() {
      forget()
      forgetDrafts()
      set(undefined)
    }
    window.addEventListener('expired', reset)
    void run(async () => {
      if (params.has('state') || (!confirmation && params.has('error'))) {
        const saved = JSON.parse(sessionStorage.getItem('oauth') || '{}')
        sessionStorage.removeItem('oauth')
        if (
          params.has('error') ||
          !saved.state ||
          saved.state !== params.get('state') ||
          !params.get('code')
        ) {
          await refresh()
          throw Error('Connection cancelled or expired. Try connecting again.')
        }
        try {
          await api('callback', { ...saved, code: params.get('code') })
          say('Account authorized. Check its status before enabling automations.')
        } catch (e) {
          await refresh()
          throw e
        }
      }
    })
    const id = setInterval(() => {
      if (!document.hidden && !running.current)
        void refresh(activePage.current, true).catch((e) => say(e.message))
    }, 20000)
    return () => {
      window.removeEventListener('expired', reset)
      clearInterval(id)
    }
  }, [])
  const logout = async () => {
    forget()
    forgetDrafts()
    try {
      await api('logout')
    } finally {
      session.clear()
      sessionStorage.clear()
      set(undefined)
      go('Automations')
    }
  }
  return (
    <>
      {ws ? (
        <div className="shell">
          <nav>
            <Logo />
            <div className="workspace">
              <span>EH</span>
              <div>
                El Hamaayan<small>Private workspace</small>
              </div>
            </div>
            <div className="menu">
              {(Object.keys(pages) as Page[]).map((p) => {
                const Icon = pages[p][0]
                return (
                  <button
                    key={p}
                    onClick={() => void navigate(p)}
                    aria-current={page === p ? 'page' : undefined}
                    className={page === p ? 'selected' : ''}
                  >
                    <Icon size={18} />
                    {p}
                    {p === 'Inbox' && !!ws.waiting && (
                      <em>
                        {ws.waiting > 99 ? '99+' : ws.waiting}
                        <span className="srOnly"> waiting</span>
                      </em>
                    )}
                  </button>
                )
              })}
            </div>
            <button
              className="account"
              aria-label="Sign out"
              title={'Sign out ' + ws.email}
              onClick={() => void run(logout)}
            >
              <AtSign size={16} />
              <span>{ws.email}</span>
              <LogOut size={17} />
            </button>
          </nav>
          <main className="content">
            <Expiry connections={ws.connections} run={run} />
            {page !== 'Recovery' && (
              <RunLine
                ws={ws}
                open={(run) => {
                  wanted.current = run
                  void navigate('Recovery')
                }}
              />
            )}
            {/* These have their own title: Recovery's steps replace it, and the others put a button next to it. */}
            {page !== 'Recovery' && page !== 'Automations' && page !== 'Inbox' && (
              <div className="line spread heading">
                <div>
                  <h1>{page}</h1>
                  <p>{pages[page][1]}</p>
                </div>
                <button
                  className="icon"
                  aria-label="Refresh"
                  onClick={() => void run(async () => {}, 'Workspace refreshed.')}
                >
                  <RefreshCw size={18} />
                </button>
              </div>
            )}
            {page === 'Channels' ? (
              <Connections
                connections={ws.connections}
                settings={ws.settings}
                run={run}
                selected={channel}
                select={select}
                create={() => {
                  start(channel)
                  editRule('')
                  go('Automations')
                }}
              />
            ) : page === 'Automations' ? (
              <Rules
                ws={ws}
                run={run}
                starter={starter}
                editing={editing}
                refresh={() => void run(async () => {}, 'Workspace refreshed.')}
                setup={(c) => {
                  select(c)
                  editRule('')
                  go('Channels')
                }}
              />
            ) : page === 'Inbox' ? (
              <Inbox
                ws={ws}
                run={run}
                initial={thread}
                refresh={() => void run(async () => {}, 'Workspace refreshed.')}
              />
            ) : page === 'Recovery' ? (
              <Recovery
                key={wanted.current ?? ''}
                ws={ws}
                run={run}
                refresh={() => void run(async () => {}, 'Workspace refreshed.')}
                start={wanted.current}
                open={(id) => {
                  focusThread(id)
                  go('Inbox')
                }}
                edit={(id) => void navigate('Automations').then(() => editRule(id ?? ''))}
              />
            ) : (
              <Activity
                ws={ws}
                open={(id) => {
                  focusThread(id)
                  go('Inbox')
                }}
              />
            )}
          </main>
        </div>
      ) : session.get() ? (
        // Still signed in, the workspace just hasn't loaded (first load, or Auth is briefly down).
        <LoginScreen>
          <div className="stack" role="status">
            <h1>Loading your workspace…</h1>
            <p>If this takes long, the sign-in service may be busy. You stay signed in.</p>
            <button className="primary" onClick={() => void run(async () => {})}>
              Try again
            </button>
          </div>
        </LoginScreen>
      ) : (
        <LoginScreen>
          <LoginForm run={run} />
        </LoginScreen>
      )}
      {busy && <div className="busy" role="progressbar" />}
      {notice && (
        <div className="toast" role="status">
          {notice}
          {undo.current && (
            <button className="undo" onClick={() => undo.current?.()}>
              Undo
            </button>
          )}
          <button aria-label="Dismiss" onClick={() => notify('')}>
            <X size={17} />
          </button>
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  isReset ? (
    <LoginScreen>
      <PasswordReset code={resetReturn} invalid={invalidReset} />
    </LoginScreen>
  ) : (
    <App />
  ),
)
