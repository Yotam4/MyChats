import { useState } from 'react'
import { ArrowRight, LockKeyhole, Mail } from 'lucide-react'
import { api } from './shared'

const key = 'mychats.password-verifier'
const url64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')

// An email usually opens in another tab. Only the short-lived PKCE verifier
// crosses tabs. The single-use code stays in memory, and Auth tokens stay server-side.
function currentVerifier() {
  const [expires, value] = (localStorage.getItem(key) || '').split('.')
  if (Number(expires) > Date.now() && /^[\w-]{43}$/.test(value)) return value
  localStorage.removeItem(key)
  return null
}
async function requestLink(email: string) {
  const verifier = url64(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = url64(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  )
  await api('password-request', { email, challenge })
  localStorage.setItem(key, Date.now() + 3600000 + '.' + verifier)
}

export default function PasswordReset({ code, invalid }: { code: string | null; invalid: boolean }) {
  const [verifier] = useState(currentVerifier)
  const [step, set] = useState(code && verifier ? 'change' : 'request')
  const [busy, lock] = useState(false)
  const [error, say] = useState(
    invalid || (code && !verifier)
      ? 'This link expired or opened in a different browser. Request a new link here.'
      : '',
  )
  const change = step === 'change'
  const sent = step === 'sent'
  const done = step === 'done'
  return (
    <form
      className="stack"
      key={step}
      aria-busy={busy}
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy || sent || done) return
        const fields = new FormData(e.currentTarget)
        say('')
        lock(true)
        try {
          if (change) {
            const password = fields.get('password')
            if (password !== fields.get('confirm')) {
              say('The passwords do not match.')
              return
            }
            if (!verifier || currentVerifier() !== verifier) {
              set('request')
              say('Use the newest email link or request another one.')
              return
            }
            localStorage.removeItem(key)
            await api('password-reset', { code, verifier, password })
            sessionStorage.removeItem('session')
            sessionStorage.removeItem('oauth')
            set('done')
          } else {
            await requestLink(String(fields.get('email')))
            set('sent')
          }
        } catch (e) {
          if (change) set('request')
          say(e instanceof Error ? e.message : 'Could not complete your request.')
        } finally {
          lock(false)
        }
      }}
    >
      <div>
        <div className="eyebrow">
          <LockKeyhole size={15} /> EL HAMAAYAN
        </div>
        <h1>
          {done
            ? 'Password updated'
            : sent
              ? 'Check your email'
              : change
                ? 'Choose a password'
                : 'Reset password'}
        </h1>
        <p role="status">
          {done
            ? 'Sign in with your new password to open MyChats.'
            : sent
              ? 'If this is a workspace email, look for a reset link. Open the newest link in this browser. If it doesn’t arrive, check spam and wait a minute before retrying.'
              : change
                ? 'Use at least 12 characters and a password you haven’t used here before.'
                : 'Enter your workspace email. Open the link in this same browser.'}
        </p>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {step === 'request' && (
        <label>
          Email address
          <div className="field">
            <Mail />
            <input
              type="email"
              name="email"
              required
              autoComplete="email"
              placeholder="you@company.com"
            />
          </div>
        </label>
      )}
      {change &&
        ['password', 'confirm'].map((name) => (
          <label key={name}>
            {name === 'password' ? 'New password' : 'Confirm password'}
            <div className="field">
              <LockKeyhole />
              <input
                name={name}
                type="password"
                required
                autoComplete="new-password"
                minLength={12}
                maxLength={150}
              />
            </div>
          </label>
        ))}
      {!done && !sent && (
        <button disabled={busy} className="primary">
          {change ? 'Save password' : 'Send reset link'}
          <ArrowRight size={18} />
        </button>
      )}
      {sent && (
        <button type="button" className="link" onClick={() => set('request')}>
          Request another link
        </button>
      )}
      <a href="/" className="link resetLink">
        Return to sign in
      </a>
    </form>
  )
}
