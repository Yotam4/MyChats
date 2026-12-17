import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// Requests that land far from the database are handed to its region, once.
test('speed: requests run in the database region', async (t) => {
  const { env, handler } = await start(t)
  const forwarded = []
  let down = false
  let gateway = 0
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    if (url.searchParams.get('forceFunctionRegion') !== 'ap-south-1')
      throw Error('Network access blocked for fixture: ' + url)
    if (down) throw TypeError('fetch failed')
    if (new Headers(init.headers).get('x-mychats-hop') !== '1') throw Error('hop not marked')
    if (gateway) return new Response('busy', { status: gateway })
    forwarded.push({
      url: url.href,
      method: init.method,
      signature: new Headers(init.headers).get('x-hub-signature-256'),
      body: init.body ? new TextDecoder().decode(init.body) : null,
    })
    if (url.pathname.includes('/l/'))
      return new Response(null, { status: 302, headers: { location: 'https://example.com/map' } })
    return new Response('from Mumbai', { status: 202, headers: { 'x-sb-edge-region': 'ap-south-1' } })
  })
  const hook = (query = '') =>
    handler(
      new Request('https://test.invalid/mychats/hooks/instagram' + query, {
        method: 'POST',
        headers: { 'x-hub-signature-256': 'sha256=abc', 'content-type': 'application/json' },
        body: '{"object":"instagram"}',
      }),
    )

  // Here in Paris: handed over with its body, signature and query, and the answer passed back.
  env.SB_REGION = 'eu-west-3'
  const res = await hook('?x=1')
  assert.equal(res.status, 202)
  assert.equal(await res.text(), 'from Mumbai')
  assert.deepEqual(forwarded, [
    {
      url: 'https://test.invalid/functions/v1/mychats/hooks/instagram?x=1&forceFunctionRegion=ap-south-1',
      method: 'POST',
      signature: 'sha256=abc',
      body: '{"object":"instagram"}',
    },
  ])
  // A link tap keeps its redirect for the browser to follow.
  const link = await handler(new Request('https://test.invalid/mychats/l/abcdefgh'))
  assert.equal(link.status, 302, 'the redirect comes back as is, not followed')
  assert.equal(link.headers.get('location'), 'https://example.com/map')
  assert.equal(forwarded.at(-1).method, 'GET')
  assert.equal(forwarded.length, 2)

  // Already pinned, already in Mumbai, or Mumbai unreachable: answered here.
  // Answered here: this fixture has no Instagram app set up, so our own 403.
  const local = async (r) => {
    assert.equal(r.status, 403)
    assert.equal(r.headers.get('x-mychats'), '1')
  }
  await local(await hook('?forceFunctionRegion=ap-south-1'))
  env.SB_REGION = 'ap-south-1'
  await local(await hook())
  env.SB_REGION = 'eu-west-3'
  down = true
  await local(await hook())
  assert.equal(forwarded.length, 2)

  // A handed-over request is never handed on again, nor a path that tries to climb out.
  down = false
  const hop = await handler(
    new Request('https://test.invalid/mychats/hooks/instagram', {
      method: 'POST',
      headers: { 'x-mychats-hop': '1' },
      body: '{}',
    }),
  )
  await local(hop)
  // Dot segments are resolved before we see the path: this one is no longer ours to hand over.
  assert.equal(
    (await handler(new Request('https://test.invalid/mychats/%2e%2e/rest/v1/x'))).headers.get(
      'x-mychats',
    ),
    '1',
  )
  assert.equal(forwarded.length, 2)
  // Mumbai's gateway is busy: a webhook is answered here; an app action is not run twice.
  gateway = 503
  await local(await hook())
  const action = await handler(
    new Request('https://test.invalid/mychats/workspace', {
      method: 'POST',
      headers: { origin: 'https://mychats-psi.vercel.app' },
      body: '{}',
    }),
  )
  assert.equal(action.status, 503)
  assert.match((await action.json()).error, /refresh before trying again/)
  assert.equal(action.headers.get('access-control-allow-origin'), 'https://mychats-psi.vercel.app')
  // Our own answers are marked, so a handover can tell them from a gateway's.
  assert.equal(action.headers.get('x-mychats'), '1')
})
