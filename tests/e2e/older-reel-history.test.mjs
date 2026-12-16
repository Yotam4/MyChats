import test from 'node:test'
import assert from 'node:assert/strict'
import { browserApp, origin } from './browser.mjs'
import { catalogueFixture, connect } from '../post-fixture.mjs'

test('A cold Reel link finds an old receipt past sparse comment pages without queuing replies', async (t) => {
  const app = await browserApp(t)
  const { page, email, sql, seen } = app
  await connect(app)
  const reel = catalogueFixture().item(151) // 152nd provider item, beyond the first 50.
  const [ref] =
    await sql`insert into mychats.post_refs(account,media) values('11',${reel.id}) returning id`
  // Only 1981 has the correct account, media, author, comment and accepted receipt.
  // 1982 has two near misses, 1983 has uncertain delivery, 1984 has a different comment.
  await sql`insert into mychats.threads(channel, account, person, destination, label)
    select 'instagram',account,person,person,'Synthetic reader' from (values
    ('11','2981'),('11','2982'),('99','2982'),('11','2983'),('11','2984'),('11','9000')) s(account,person)`
  await sql`insert into mychats.events(thread,external,kind,media,body,occurred,created,status,reply,provider_id)
    select t.id,s.comment,'comment',s.post,'fixture',now()-interval '11 days',now()-interval '11 days',
    case when receipt is null then 'unknown' else 'accepted' end,'fixture',receipt
    from mychats.threads t join (values
      ('11','2981','1981',${reel.id}::text,'old-receipt'),
      ('11','2982','1982','99999','different-media'),
      ('99','2982','1982',${reel.id},'different-account'),
      ('11','2983','1983',${reel.id},null),
      ('11','2984','99999',${reel.id},'different-comment')
    ) s(account,person,comment,post,receipt) using(account,person)`
  await sql`insert into mychats.events(thread,external,kind,media,body,occurred,created,status)
    select t.id,i,'comment','99998','newer',now()-i*interval '1 minute',now()-i*interval '1 minute','skipped'
    from mychats.threads t cross join generate_series(1,650) i where t.person='9000'`
  const [rank] =
    await sql`select count(*)::int as newer from mychats.events e join mychats.threads t on t.id=e.thread
    where t.account='11' and e.created > (select created from mychats.events where provider_id='old-receipt')`
  assert.equal(rank.newer, 650)
  await sql`set default_transaction_read_only=on`
  const jobs = t.mock.method(globalThis.EdgeRuntime, 'waitUntil')
  const counters = async () => {
    const [row] = await sql`select count(*)::int as events,
      count(*) filter (where status in ('queued','sending'))::int as pending,
      (select count(last_dm)::int from mychats.threads) as windows from mychats.events`
    return {
      ...row,
      sends: seen.sends.length,
      subscriptions: seen.registered.length,
      jobs: jobs.mock.callCount(),
    }
  }
  const before = await counters()
  assert.deepEqual(before, { events: 655, pending: 0, windows: 0, sends: 0, subscriptions: 0, jobs: 0 })

  const rows = Array.from({ length: 2000 }, (_, i) => {
    const n = i + 1
    return {
      id: String(n),
      from: { id: String(1000 + n) },
      text: 'Map request ' + n,
      timestamp: new Date(Date.now() - (n >= 1981 ? 11 : 1) * 86400000).toISOString(),
      replies: { data: n === 1982 ? [{ id: '88001', from: { id: '11' }, parent_id: '1982' }] : [] },
    }
  })
  const pages = [rows.slice(0, 20), [], rows.slice(18, 20), rows.slice(19, 30)]
  for (let i = 30; i < rows.length; i += 50) pages.push(rows.slice(i, i + 50))
  const graph = '/v27.0/' + reel.id
  const cursor = (i) => (i ? 'opaque-' + i : null)
  let writes = 0,
    listings = 0,
    reads = 0,
    details = 0
  const original = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = new URL(url)
    if (u.origin !== 'https://graph.facebook.com') return original(url, init)
    if (init.method !== 'GET') writes++
    if (u.pathname.endsWith('/media')) listings++
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.equal(u.searchParams.has('access_token'), false)
    if (u.pathname === graph) {
      details++
      assert.match(u.searchParams.get('fields'), /owner/)
      return Response.json({ ...reel, comments_count: 2001 })
    }
    assert.equal(u.pathname, graph + '/comments')
    assert.equal(u.searchParams.get('limit'), '50')
    assert.equal(u.searchParams.get('after'), cursor(reads))
    const data = pages[reads++]
    const after = cursor(reads)
    return Response.json({
      data,
      paging:
        reads < pages.length
          ? {
              next: 'https://unused.invalid/comments?after=' + after,
              cursors: { after },
            }
          : undefined,
    })
  })

  const actions = [],
    batches = []
  page.on('request', (req) => {
    if (!req.url().includes('/functions/v1/')) return
    const action = req.url().split('/').at(-1)
    actions.push(action)
    if (action === 'preview' && req.postDataJSON().evidence) batches.push(req.postDataJSON())
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto(origin)
  await page.locator('[name=email]').fill(email)
  await page.locator('[name=password]').fill('fixture-password')
  await button('Sign in').click()
  await button('Automations').waitFor()
  assert.equal(details, 0)
  await page.goto(origin + '?post=' + ref.id)
  await page
    .getByText(/Full caption 151/)
    .first()
    .waitFor()
  await page.getByRole('heading', { name: /Reel/ }).waitFor()
  assert.equal(details, 1)
  await button('Review comment history').click()
  await button('Scan comments').waitFor()
  assert.equal(page.url(), origin + '?history=' + ref.id)
  const panel = page.locator('.preview')
  const picker = panel.getByRole('combobox')
  assert.ok(await picker.isDisabled())
  assert.equal(await picker.inputValue(), reel.id)
  assert.equal(await button('Import first page').count(), 0)
  assert.equal(reads, 0)
  await button('Scan comments').click()
  await panel.getByRole('button', { name: /Start over|Resume/ }).waitFor({ timeout: 45000 })
  const status = await panel.getByRole('status').innerText()
  assert.match(
    status,
    /Complete · Top-level rows scanned 2003 · Unique top-level comments 2000 · Duplicates 3/,
    'After ' + reads + ' comment pages: ' + (await panel.innerText()),
  )
  assert.equal(reads, 44)
  assert.equal(details, 3) // Post, pinned history and server ownership recheck.
  assert.equal(batches.length, 20)
  for (const batch of batches) {
    assert.equal(batch.media, reel.id)
    assert.equal(batch.account, '11')
    assert.equal(batch.evidence.length, 100)
    assert.equal(batch.cursor.after, 'local')
  }
  assert.deepEqual(
    batches.flatMap((b) => b.evidence.map((s) => s.id)),
    rows.map((r) => r.id),
  )
  assert.deepEqual(await panel.locator('tbody th').allTextContents(), ['Public', 'DM'])
  assert.deepEqual(await panel.locator('tbody td').allTextContents(), [
    '1',
    '1999',
    '0',
    '1',
    '1997',
    '2',
  ])
  assert.match(
    await panel.innerText(),
    /Never assume a request is unanswered or eligible\. DM receipts confirm acceptance only/,
  )
  await panel.locator('summary').click()
  const inspect = panel.locator('details p')
  assert.match(await inspect.first().innerText(), /Map request 1\b[\s\S]+DM Not evidenced$/)
  const next = button('Next')
  for (let i = 1; i < 100; i++) await next.click()
  assert.ok(await next.isDisabled())
  assert.match(await panel.locator('summary').innerText(), /1981–2000 \/ 2000/)
  assert.match(
    await inspect.nth(0).innerText(),
    /Map request 1981\b[\s\S]+DM Already replied · DM window expired/,
  )
  assert.match(
    await inspect.nth(1).innerText(),
    /Map request 1982\b[\s\S]+Public Already replied · DM Not evidenced · DM window expired/,
  )
  assert.match(
    await inspect.nth(2).innerText(),
    /Map request 1983\b[\s\S]+DM Unknown · DM window expired/,
  )
  assert.match(
    await inspect.nth(3).innerText(),
    /Map request 1984\b[\s\S]+DM Unknown · DM window expired/,
  )
  assert.match(
    await inspect.last().innerText(),
    /Map request 2000\b[\s\S]+DM Not evidenced · DM window expired/,
  )
  assert.equal(await panel.getByRole('button', { name: /send|import|reply/i }).count(), 0)
  assert.deepEqual(
    actions.filter((a) => !['login', 'workspace', 'catalogue', 'browse', 'preview'].includes(a)),
    [],
  )
  assert.equal(writes, 0)
  assert.equal(listings, 0)
  assert.deepEqual(await counters(), before)
  t.diagnostic(
    JSON.stringify({
      newer: rank.newer,
      reads,
      listings,
      writes,
      batches: batches.length,
      status,
      receipt: await inspect.first().innerText(),
      ...before,
    }),
  )
  if (process.env.MYCHATS_MOCK_SCREENS)
    await panel.screenshot({ path: process.env.MYCHATS_MOCK_SCREENS + '/older-reel.png' })
})
