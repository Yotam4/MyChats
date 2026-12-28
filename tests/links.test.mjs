import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// Link buttons go through our redirect: /l/<code> counts the click and goes to the owner's link.
test('links: tracked buttons, the redirect, bots, unknown codes and fallbacks', async (t) => {
  const { sql, request, handler, email, user } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  const { newCode, track, CODE } = await import('../supabase/functions/mychats/links.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',fields='messages,comments,messaging_postbacks',
    verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`

  const sends = []
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = String(input)
    if (url === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (url.endsWith('/11/messages')) {
      sends.push(JSON.parse(init.body))
      return Response.json({ message_id: 'm' + sends.length })
    }
    throw Error('Network access blocked for fixture: ' + url)
  })
  const api = async (action, body = {}) => {
    const res = await request(action, body)
    const data = await res.json()
    if (res.status !== 200) throw Error(action + ': ' + data.error)
    return data
  }
  const links = [
    { label: 'Map', url: 'https://example.com/map' },
    { label: 'Guide', url: 'https://example.com/guide?a=1&b=2' },
    { label: 'Shop', url: 'https://shop.example.com/' },
  ]
  const saved = await api('save', {
    rule: {
      name: 'Map',
      channel: 'instagram',
      trigger: 'comment',
      media: '',
      keywords: ['map'],
      exclusions: [],
      mode: 'phrase',
      endings: false,
      priority: 50,
      reply: 'Here you go',
      steps: { open: null, gate: null, final: { links } },
    },
  })
  await api('toggle', { id: saved.id, revision: saved.revision, enabled: true })
  await sql`update mychats.rules set updated=now()-interval '1 minute' where id=${saved.id}`
  let n = 0
  const comment = (person) =>
    ingest([
      {
        channel: 'instagram',
        account: '11',
        person,
        destination: person,
        label: 'p' + person,
        kind: 'comment',
        external: 'c' + ++n,
        media: '77',
        body: 'map please',
        time: Date.now(),
      },
    ])
  const open = (code, init = {}) => handler(new Request('https://test.invalid/mychats/l/' + code, init))
  const row = async (code) =>
    (await sql`select url,clicks,first_click from mychats.links where code=${code}`)[0]
  const results = []

  // 1. Codes: 8 characters, random.
  const codes = Array.from({ length: 2000 }, newCode)
  assert.ok(codes.every((c) => CODE.test(c)))
  assert.ok(new Set(codes).size >= 1990)

  // 2. Each link button gets its own code; the redirect knows the real link.
  await comment('301')
  await drain()
  const buttons = sends[0].message.attachment.payload.buttons
  assert.equal(buttons.length, 3)
  const sent = buttons.map(
    (b) => b.url.match(/^https:\/\/test\.invalid\/functions\/v1\/mychats\/l\/([0-9A-Za-z]{8})$/)[1],
  )
  assert.equal(new Set(sent).size, 3)
  for (const [i, code] of sent.entries()) assert.equal((await row(code)).url, links[i].url)
  const [event] =
    await sql`select e.id,e.message from mychats.events e join mychats.threads t on t.id=e.thread where t.person='301'`
  assert.deepEqual(
    event.message.buttons.map((b) => b.url),
    links.map((l) => l.url),
    'the inbox keeps the real links',
  )

  // 3. A click: 302 to the real link, counted once in first_click.
  const changed = async () =>
    +(await sql`select changed from mychats.events where id=${event.id}`)[0].changed
  const unclicked = await changed()
  await new Promise((r) => setTimeout(r, 20))
  let res = await open(sent[1])
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), links[1].url)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
  const first = await row(sent[1])
  assert.equal(first.clicks, 1)
  assert.ok(first.first_click)
  results.push({ case: 'click', status: res.status, clicks: 1 })
  // The first click touches its event, so Activity's next refresh shows "Clicked".
  const touched = await changed()
  assert.ok(touched > unclicked, 'the first click touches the event')
  // Activity reads it: the full workspace and the refresh since before the click.
  const full = await api('workspace', {})
  assert.equal(full.events.find((e) => e.id === event.id).clicked, true)
  const delta = await api('workspace', { since: new Date(unclicked).toISOString() })
  assert.equal(delta.events.find((e) => e.id === event.id)?.clicked, true)
  await new Promise((r) => setTimeout(r, 20))
  await open(sent[1])
  assert.equal(await changed(), touched, 'later clicks leave the event alone')
  const second = await row(sent[1])
  assert.equal(second.clicks, 2)
  assert.equal(+second.first_click, +first.first_click, 'first_click stays the first')
  results.push({ case: 'second click', status: 302, clicks: 2 })

  // 4. Meta's link-preview crawler and HEAD requests are redirected but not counted.
  for (const ua of [
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'Facebot',
    'meta-externalagent/1.1',
  ]) {
    res = await open(sent[0], { headers: { 'user-agent': ua } })
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), links[0].url)
  }
  res = await open(sent[0], { method: 'HEAD' })
  assert.equal(res.status, 302)
  assert.equal((await row(sent[0])).clicks, 0)
  assert.equal((await row(sent[0])).first_click, null)
  results.push({ case: 'bots + HEAD', status: 302, clicks: 0 })

  // 5. Unknown or malformed codes: a 404 page, never a redirect. The URL cannot pick the destination.
  for (const code of [
    'ZZZZZZZZ',
    'abc',
    'abc%24defg',
    'AAAAAAAAA',
    sent[0] + '?u=https://evil.example',
  ]) {
    res = await open(code)
    if (code.startsWith(sent[0])) {
      assert.equal(res.headers.get('location'), links[0].url)
      continue
    }
    assert.equal(res.status, 404, code)
    assert.equal(res.headers.get('location'), null)
    assert.match(res.headers.get('content-type'), /^text\/plain/)
    assert.match(await res.text(), /This link isn’t available/)
  }
  res = await handler(new Request('https://test.invalid/mychats/l/' + sent[0], { method: 'POST' }))
  assert.equal(res.status, 403, 'only GET and HEAD redirect')
  results.push({ case: 'unknown / malformed / POST', status: 404, clicks: 0 })

  // 6. A retried send reuses its codes: one row per button.
  const again = await track(sql, event.id, event.message, 'https://test.invalid/functions/v1/mychats')
  assert.deepEqual(
    again.buttons.map((b) => b.url.slice(-8)),
    sent,
  )
  assert.equal((await sql`select count(*)::int as n from mychats.links where event=${event.id}`)[0].n, 3)

  // 7. An edited link on a retry keeps its code and takes the new link.
  const edited = {
    ...event.message,
    buttons: event.message.buttons.map((b, i) => (i ? b : { ...b, url: 'https://example.com/new' })),
  }
  const retried = await track(sql, event.id, edited, 'https://test.invalid/functions/v1/mychats')
  assert.equal(retried.buttons[0].url.slice(-8), sent[0])
  assert.equal((await row(sent[0])).url, 'https://example.com/new')
  await sql`update mychats.links set url=${links[0].url} where code=${sent[0]}`

  // A code that is already taken (1 in 200 trillion): the message goes out untracked.
  const real = globalThis.crypto.getRandomValues.bind(globalThis.crypto)
  let calls = 0
  t.mock.method(globalThis.crypto, 'getRandomValues', (a) => (calls++ === 0 ? a.fill(0) : real(a)))
  await sql`update mychats.links set code='00000000' where event=${event.id} and idx=2`
  await comment('302')
  await drain()
  assert.deepEqual(
    sends.at(-1).message.attachment.payload.buttons.map((b) => b.url),
    links.map((l) => l.url),
  )
  t.mock.restoreAll()
  let refuse = null
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const body = JSON.parse(init.body)
    if (refuse?.(body))
      return Response.json({ error: { code: 100, message: 'Invalid parameter' } }, { status: 400 })
    sends.push(body)
    return Response.json({ message_id: 'm' + sends.length })
  })
  results.push({ case: 'code taken', status: 'sent', clicks: 'direct links' })

  // 8. Tracking fails: the link still goes out, untracked.
  await sql`alter table mychats.links rename to links_off`
  await comment('303')
  await drain()
  await sql`alter table mychats.links_off rename to links`
  assert.deepEqual(
    sends.at(-1).message.attachment.payload.buttons.map((b) => b.url),
    links.map((l) => l.url),
  )
  const [ok] =
    await sql`select e.status from mychats.events e join mychats.threads t on t.id=e.thread where t.person='303'`
  assert.equal(ok.status, 'accepted')
  results.push({ case: 'tracking down', status: 'accepted', clicks: 'direct links' })

  // 9. A Hebrew link: stored the way a browser sends it, so the redirect header can carry it.
  await sql`update mychats.rules set steps=${sql.json({ open: null, gate: null, final: { links: [{ label: 'מסלול', url: 'https://example.com/מסלול?x=אבג#ב' }] } })}
    where id=${saved.id}`
  await comment('304')
  await drain()
  const heb = sends.at(-1).message.attachment.payload.buttons[0].url.slice(-8)
  res = await open(heb)
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), new URL('https://example.com/מסלול?x=אבג#ב').href)
  assert.match(res.headers.get('location'), /^https:\/\/example\.com\/%D7%9E/)
  assert.equal((await row(heb)).clicks, 1)
  results.push({ case: 'Hebrew link', status: 302, clicks: 1 })
  // A row stored raw (not by track) still redirects: the header gets the browser form.
  await sql`update mychats.links set url='https://example.com/מסלול' where code=${heb}`
  res = await open(heb)
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), 'https://example.com/%D7%9E%D7%A1%D7%9C%D7%95%D7%9C')

  // 10. Meta refuses our tracked link: the message goes again with the owner's own link.
  refuse = (b) => JSON.stringify(b).includes('/l/')
  const before = sends.length
  await comment('305')
  await drain()
  refuse = null
  const fallback = sends.at(-1)
  assert.equal(fallback.recipient.comment_id, 'c' + n)
  assert.equal(fallback.message.attachment.payload.buttons[0].url, 'https://example.com/מסלול?x=אבג#ב')
  const [refused] =
    await sql`select e.id,e.status from mychats.events e join mychats.threads t on t.id=e.thread where t.person='305'`
  assert.equal(refused.status, 'accepted')
  assert.equal(
    (await sql`select count(*)::int as n from mychats.links where event=${refused.id}`)[0].n,
    0,
    'no codes for an untracked message',
  )
  assert.equal(sends.length, before + 1, 'one message went out')
  const [flag] = await sql`select buttons_rejected from mychats.channels where channel='instagram'`
  assert.equal(flag.buttons_rejected, null, 'link buttons were not what Instagram refused')
  results.push({ case: 'tracked link refused', status: 'accepted', clicks: 'owner link' })

  // Refused both times: the event keeps Meta's finer code and words, without IDs, links or tokens.
  const graph = {
    code: 10,
    error_subcode: 2534022,
    message:
      '(#10) Sent outside of allowed window. See https://example.com/x?token=abc 17841419749590578 EAABsbCS1234567890abcdefghij',
  }
  t.mock.restoreAll()
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: graph }, { status: 400 }))
  await comment('307')
  await drain()
  const [kept] =
    await sql`select e.status,e.reason from mychats.events e join mychats.threads t on t.id=e.thread where t.person='307'`
  assert.deepEqual(
    { ...kept },
    {
      status: 'failed',
      reason: 'Provider rejected request (10/2534022). (#10) Sent outside of allowed window. See … … …',
    },
  )
  t.mock.restoreAll()
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    sends.push(JSON.parse(init.body))
    return Response.json({ message_id: 'm' + sends.length })
  })
  const { refusalText } = await import('../supabase/functions/mychats/providers.ts')
  assert.equal(
    refusalText('Requires instagram_business_manage_messages permission, @dana.k'),
    'Requires instagram_business_manage_messages permission, …',
  )
  assert.equal(refusalText({ a: 1 }), '')
  results.push({ case: 'refused twice', status: 'failed', clicks: 'none' })

  // 11. Text fallback near Meta's 1000 bytes: tracked links would pass it, so the owner's go.
  const short = [1, 2, 3].map((i) => ({ label: 'L' + i, url: 'https://x.co/' + i }))
  await sql`update mychats.rules set reply=${'א'.repeat(440)},steps=${sql.json({ open: null, gate: null, final: { links: short } })}
    where id=${saved.id}`
  await sql`update mychats.channels set buttons_rejected=now() where channel='instagram'`
  await comment('306')
  await drain()
  const text = sends.at(-1).message.text
  assert.ok(new TextEncoder().encode(text).length <= 1000, 'within 1000 bytes')
  assert.match(text, /L1: https:\/\/x\.co\/1/)
  const [long] =
    await sql`select e.id,e.reply from mychats.events e join mychats.threads t on t.id=e.thread where t.person='306'`
  assert.equal(long.reply, text, 'the inbox shows what went out')
  assert.equal(
    (await sql`select count(*)::int as n from mychats.links where event=${long.id}`)[0].n,
    0,
    'untracked: no codes',
  )
  results.push({ case: 'text fallback, long', status: 'sent', clicks: 'owner links' })

  // 12. Bots, but not ordinary phones whose name ends in "bot".
  const { BOT } = await import('../supabase/functions/mychats/links.ts')
  assert.ok(BOT.test('WhatsApp/2.23.20.0 A'))
  assert.ok(BOT.test('TelegramBot (like TwitterBot)'))
  assert.ok(!BOT.test('Mozilla/5.0 (Linux; Android 12; Cubot X30) AppleWebKit/537.36 Instagram 300.0'))
  assert.ok(BOT.test('Mozilla/5.0 (compatible; Applebot/0.1; +http://www.apple.com/go/applebot)'))
  for (const ua of [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Instagram 312.0',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.40.97;FBBV/621012474;FBDV/iPhone14,5;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBCR/;FBID/phone;FBLC/he_IL;FBOP/5]',
    'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.82 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/464.0.0.53.105;]',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A.240505.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.179 Mobile Safari/537.36 Instagram 331.0.0.37.90 Android (34/14; 420dpi; 1080x2400; Google/google; Pixel 8; shiba; shiba; he_IL; 601420812)',
  ])
    assert.ok(!BOT.test(ua), ua)

  // 13. The database is down: a plain-text page, not the app's JSON error.
  await sql`alter table mychats.links rename to links_off`
  res = await open(heb)
  await sql`alter table mychats.links_off rename to links`
  assert.equal(res.status, 503)
  assert.match(res.headers.get('content-type'), /^text\/plain/)

  console.table(results)
})
