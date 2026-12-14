// Inspect the actual redirect, never follow it. This never sends a message or verifies a user.
import { randomUUID } from 'node:crypto'
const project = 'dvjqnqmxkwhqnqtoihkd'
const site = 'https://mychats-psi.vercel.app'
const target = site + '/'
const settings = 'https://supabase.com/dashboard/project/' + project + '/auth/url-configuration'
const options = { redirect: 'manual', signal: AbortSignal.timeout(15000) }

async function inspect(explicit) {
  const url = new URL('https://' + project + '.supabase.co/auth/v1/verify')
  url.searchParams.set('token', 'synthetic-expired-' + randomUUID())
  url.searchParams.set('type', 'signup')
  if (explicit) url.searchParams.set('redirect_to', target)
  const res = await fetch(url, options)
  const next = res.headers.get('location')
  if (!next || ![302, 303].includes(res.status)) throw Error('Unexpected Auth response ' + res.status)
  const actual = new URL(next)
  console.log(
    explicit ? 'Requested signup return' : 'Default verification return',
    actual.origin + actual.pathname,
  )
  return actual.origin === site && actual.pathname === '/'
}

const [defaultOK, requestedOK] = await Promise.all([inspect(false), inspect(true)])
if (!defaultOK || !requestedOK) {
  console.error('Set Site URL to ' + site + ' and allow ' + target + ' in ' + settings)
  process.exitCode = 1
}
