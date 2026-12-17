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
import { Logo, Icon, api, ApiError, type Task, type Workspace } from './shared'
import type { Channel } from '../supabase/functions/mychats/engine'
import type { InstagramLoginIssue } from '../supabase/functions/mychats/providers'
import Connections from './Connections'
import Rules from './Rules'
import PasswordReset from './PasswordReset'
import Recovery from './Recovery'
import { Inbox, Activity } from './Inbox'

import { expirePosts } from './Posts'
import { readRoute, path, list, type Place } from './navigation'
const initialRoute = readRoute()
const pages = {
  Automations: [Workflow, 'Manage how your accounts respond to comments and messages.'],
  Inbox: [Tray, 'Review conversations and take over from an automation.'],
  Recovery: [History, 'Review missed requests and check prior replies before taking action.'],
  Activity: [ActivityIcon, 'See what happened to each incoming message and reply.'],
  Channels: [Link2, 'Authorize the accounts you manage for El Hamaayan.'],
} as const
type Page = keyof typeof pages
const params = new URLSearchParams(location.search)
const isReset = location.pathname === '/reset-password'
const saved = !isReset && params.has('state') ? JSON.parse(sessionStorage.getItem('oauth') || '{}') : {}
const outsideTab = !isReset && params.has('state') && params.has('code') && !saved.state
function instagramIssue(value: unknown): InstagramLoginIssue | undefined {
  return value === 'instagram_access' ||
    value === 'instagram_state' ||
    value === 'instagram_selection' ||
    value === 'instagram_subscription'
    ? value
    : undefined
}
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
if (!initialRoute && (location.search || location.hash)) history.replaceState({}, '', location.pathname)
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
          const result = await api<{ access?: string; confirm?: boolean }>(
            newUser ? 'signup' : 'login',
            fields,
          )
          if (result.access) sessionStorage.setItem('session', result.access)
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
      {outsideTab && !status && (
        <div className="note" role="alert">
          This tab didn’t start the connection. Open MyChats in your browser, sign in and start again
          from Channels. Finish in the same tab.
        </div>
      )}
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
            minLength={8}
            placeholder={newUser ? 'At least 8 characters' : 'Enter your password'}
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
function App() {
  const [ws, set] = useState<Workspace>()
  const [busy, lock] = useState(() => Boolean(sessionStorage.getItem('session')))
  const [loginIssue, setLoginIssue] = useState(() =>
    sessionStorage.getItem('session')
      ? instagramIssue(sessionStorage.getItem('instagramIssue'))
      : undefined,
  )
  function rememberIssue(issue?: InstagramLoginIssue) {
    if (issue) sessionStorage.setItem('instagramIssue', issue)
    else sessionStorage.removeItem('instagramIssue')
    setLoginIssue(issue)
  }
  const [page, setPage] = useState<Page>(
    initialRoute?.page ?? (params.has('state') || loginIssue ? 'Channels' : 'Automations'),
  )
  const [place, setPlace] = useState<Place>(initialRoute?.place ?? list)
  function visit(next: Place, replace = false, p = activePage.current) {
    if (next.kind === 'history') {
      p = 'Recovery'
      activePage.current = p
      setPage(p)
    }
    const url = path(p, next)
    if (url !== location.pathname + location.search)
      history[replace ? 'replaceState' : 'pushState']({}, '', url)
    setPlace(next)
  }
  const activePage = useRef(page)
  const requestID = useRef(0)
  const network = useRef<AbortController | null>(null)
  function go(p: Page) {
    visit(list, false, p)
    activePage.current = p
    setPage(p)
  }
  async function navigate(p: Page) {
    if (page !== p || ws?.view !== p) {
      if (running.current) return
      running.current = true
      lock(true)
      try {
        await refresh(p)
      } catch (e) {
        say(e instanceof Error ? e.message : 'Could not load conversations.')
        return
      } finally {
        running.current = false
        lock(false)
      }
    }
    focusThread('')
    start(undefined)
    go(p)
  }
  const [starter, start] = useState<Channel>()
  const [channel, select] = useState<Channel>(saved.channel ?? 'instagram')
  const [thread, focusThread] = useState('')
  const [notice, notify] = useState('')
  const timer = useRef<number>(0)
  function say(text: string) {
    notify(text)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => notify(''), 7000)
  }
  async function refresh(target = activePage.current) {
    const current = ++requestID.current
    const token = sessionStorage.getItem('session')
    if (!token) return
    network.current?.abort()
    const c = new AbortController()
    network.current = c
    const value = await api<Workspace>('workspace', { view: target }, c.signal)
    if (current === requestID.current && token === sessionStorage.getItem('session')) set(value)
  }
  const running = useRef(false)
  const run: Task = async (task, message) => {
    if (running.current) return
    running.current = true
    lock(true)
    try {
      await task()
      await refresh()
      if (message) say(message)
    } catch (e) {
      say(e instanceof Error ? e.message : 'Request failed.')
    } finally {
      running.current = false
      lock(false)
    }
  }
  useEffect(() => {
    function reset() {
      rememberIssue()
      set(undefined)
    }
    function back() {
      const r = readRoute() ?? { page: 'Automations' as Page, place: list }
      focusThread('')
      start(undefined)
      setPlace(r.place)
      setPage(r.page)
      if (activePage.current !== r.page) {
        activePage.current = r.page
        void refresh().catch((e) => say(e.message))
      }
    }
    window.addEventListener('popstate', back)
    window.addEventListener('expired', reset)
    void run(async () => {
      if (params.has('state') || (!confirmation && params.has('error'))) {
        const matches = saved.state && saved.state === params.get('state')
        // An unrelated return must not consume a pending login in this tab.
        if (matches) sessionStorage.removeItem('oauth')
        if (params.has('error') || !matches || !params.get('code')) {
          if (outsideTab && !sessionStorage.getItem('session')) return
          await refresh()
          throw Error('Connection cancelled or expired. Start again and finish in the same browser tab.')
        }
        try {
          await api('callback', { channel: saved.channel, state: saved.state, code: params.get('code') })
          if (saved.channel === 'instagram') rememberIssue()
          say('Account authorized. Check its status before enabling automations.')
        } catch (e) {
          const issue =
            saved.channel === 'instagram' && e instanceof ApiError && instagramIssue(e.loginIssue)
          if (issue) {
            rememberIssue(issue)
            return
          }
          await refresh()
          throw e
        }
      }
    })
    const id = setInterval(() => {
      if (!document.hidden && !running.current && !document.querySelector('[role=dialog]'))
        void refresh().catch((e) => say(e.message))
    }, 20000)
    return () => {
      window.removeEventListener('popstate', back)
      window.removeEventListener('expired', reset)
      clearInterval(id)
    }
  }, [])
  const logout = async () => {
    try {
      await api('logout')
    } finally {
      expirePosts()
      sessionStorage.clear()
      setLoginIssue(undefined)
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
            {page === 'Channels' ? (
              <Connections
                connections={ws.connections}
                loginIssue={loginIssue}
                dismissIssue={() => rememberIssue()}
                run={run}
                selected={channel}
                select={select}
                create={() => {
                  start(channel)
                  go('Automations')
                }}
              />
            ) : page === 'Automations' ? (
              <Rules
                place={place}
                visit={visit}
                ws={ws}
                run={run}
                starter={starter}
                setup={(c) => {
                  select(c)
                  go('Channels')
                }}
              />
            ) : page === 'Inbox' ? (
              <Inbox ws={ws} run={run} initial={thread} />
            ) : page === 'Recovery' ? (
              <Recovery
                place={place}
                visit={visit}
                ws={ws}
                run={run}
                open={(id) => {
                  focusThread(id)
                  go('Inbox')
                }}
              />
            ) : (
              <Activity ws={ws} />
            )}
          </main>
        </div>
      ) : (
        <LoginScreen>
          {sessionStorage.getItem('session') ? (
            busy ? (
              <p role="status">Loading workspace…</p>
            ) : (
              <div className="stack">
                <h1>Workspace unavailable</h1>
                <p role="alert">
                  We couldn’t load the latest connection status. Reload the workspace to check your saved
                  accounts.
                </p>
                <button className="primary" onClick={() => void run(async () => {})}>
                  <RefreshCw size={18} /> Reload workspace
                </button>
                <button className="link" onClick={() => void run(logout)}>
                  Sign out
                </button>
              </div>
            )
          ) : (
            <LoginForm run={run} />
          )}
        </LoginScreen>
      )}
      {busy && <div className="busy" role="progressbar" />}
      {notice && (
        <button className="toast" role="status" onClick={() => notify('')}>
          {notice}
          <X size={17} />
        </button>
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
