// Inspect the actual redirect, never follow it. This never sends a message or verifies a user.
import { randomUUID } from 'node:crypto'
const project = 'dvjqnqmxkwhqnqtoihkd'
const site = 'https://mychats-psi.vercel.app'
const target = site + '/'
const password = site + '/reset-password'
const settings = 'https://supabase.com/dashboard/project/' + project + '/auth/url-configuration'
const options = { redirect: 'manual', signal: AbortSignal.timeout(15000) }

async function inspect(explicit, type = 'signup') {
  const url = new URL('https://' + project + '.supabase.co/auth/v1/verify')
  url.searchParams.set(
    'token',
    (type === 'recovery' ? 'pkce_' : '') + 'synthetic-expired-' + randomUUID(),
  )
  url.searchParams.set('type', type)
  if (explicit) url.searchParams.set('redirect_to', explicit)
  const res = await fetch(url, options)
  const next = res.headers.get('location')
  if (!next || ![302, 303].includes(res.status)) throw Error('Unexpected Auth response ' + res.status)
  const actual = new URL(next)
  console.log(
    explicit ? `Requested ${type} return` : 'Default verification return',
    actual.origin + actual.pathname,
  )
  return actual.origin + actual.pathname === (explicit || target)
}

const checks = await Promise.all([inspect(), inspect(target), inspect(password, 'recovery')])
if (!checks.every(Boolean)) {
  console.error(`Set Site URL to ${site} and allow ${target} and ${password} in ${settings}`)
  process.exitCode = 1
}
