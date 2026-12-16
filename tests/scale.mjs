// Isolated browser + actual handler + disposable PostgreSQL. No provider traffic.
import test from 'node:test'
import { catalogueFixture } from './post-fixture.mjs'
import assert from 'node:assert/strict'
import { browserApp, origin } from './e2e/browser.mjs'
test('Scale through the signed-in workspace', async (t) => {
  const { page, email, db, sql, saveSecret, seen } = await browserApp(t)
  const ref = await saveSecret(sql, {
    access: 'synthetic-system-user',
    unified: { account: '11', configId: '8', businessId: '9' },
  })
  await sql`update mychats.channels set account='11',label='@ela.maayan',token_secret=${ref},instagram_login='unified',verified_at=now(),expires=now()+interval '1 day' where channel='instagram'`
  await db.exec(`
 create function pg_temp.seed(text) returns uuid language sql immutable as $$ select overlay(overlay(md5($1) placing '4' from 13) placing '8' from 17)::uuid $$;
 insert into mychats.rules(id,channel,account,name,trigger,media,mode,keywords,exclusions,reply,priority)
 select pg_temp.seed('rule'||i)::uuid,'instagram','11','Map campaign '||i,'comment',i,'phrase',array['map','מפה','trail '||i],'{}',repeat('A friendly trail guide. ',8),50
 from generate_series(1,2200) i;
 insert into mychats.threads(id,channel,account,person,label,destination)
 select pg_temp.seed('thread'||i)::uuid,'instagram','11',i,'Hiker '||i,i from generate_series(1,2400) i;
 insert into mychats.events(id,thread,rule_id,external,kind,media,body,occurred,status)
 select pg_temp.seed('event'||i)::uuid,pg_temp.seed('thread'||(i%2400+1))::uuid,pg_temp.seed('rule'||(i%2200+1))::uuid,i,'comment',(i%2200+1)::text,repeat('אפשר מפה למסלול הזה? ',5),now()-i*interval '1 second',
 case when i%3=0 then 'accepted' else 'skipped' end from generate_series(1,12000) i;
 analyze mychats.events; analyze mychats.threads; analyze mychats.rules; analyze mychats.channels;`)
  const plans = []
  if (process.env.PLANS)
    sql.options.debug = (_, text, params) => {
      if (text.includes(' as stamp') || text.includes('rules r join mychats.channels'))
        plans.push([text, params.slice()])
    }
  const catalogue = catalogueFixture()
  // This same harness can run on 013de27, before the paginated catalogue.
  const prior = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url, init) =>
    String(url).includes('/11/media?') ? catalogue.read(new URL(url)) : prior(url, init),
  )
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto(origin)
  await page.locator('[name=email]').fill(email)
  await page.locator('[name=password]').fill('fixture-password')
  page.setDefaultTimeout(30000)
  let requests = [],
    firstResponse
  page.on('response', (r) => {
    if (!r.url().includes('/functions/v1/')) return
    if (!r.url().endsWith('/login')) firstResponse ??= performance.now()
    requests.push(r)
  })
  async function measure(view, trigger, selector) {
    requests = []
    firstResponse = undefined
    const start = performance.now()
    await trigger()
    const first = page.locator(selector).first()
    await first.waitFor({ state: view === 'Picker' ? 'attached' : 'visible' })
    const ready = performance.now()
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
    if (view === 'Inbox' && (await page.locator('.pager').count()))
      await page.locator('.history .entry').first().waitFor()
    const responses = await Promise.all(
      requests.map(async (r) => [r.url().split('/').at(-1), (await r.body()).length]),
    )
    const [nodes, rows] = await page.evaluate(
      (s) => [document.querySelectorAll('main *').length, document.querySelectorAll(s).length],
      selector,
    )
    console.log(
      JSON.stringify({
        view,
        responseMs: firstResponse == null ? null : Math.round(firstResponse - start),
        firstMs: Math.round(ready - start),
        paintMs: Math.round(performance.now() - start),
        nodes,
        rows,
        requests: responses.length,
        bytes: responses.reduce((sum, r) => sum + r[1], 0),
        responses,
      }),
    )
  }
  await measure('Automations', () => button('Sign in').click(), '.ruleRow')
  await measure('Inbox', () => button('Inbox').click(), '.contacts button')
  await measure('Activity', () => button('Activity').click(), '.ruleRow .status')
  await measure('Recovery', () => button('Recovery').click(), '.ruleRow button')
  await button('Automations').click()
  // Include only the requests initiated by opening the picker.
  await page.locator('.ruleRow [role="switch"]').first().waitFor()
  await measure(
    'Picker',
    () => button('New automation').click(),
    'select[aria-label="Post or Reel"] option:nth-child(n+2)',
  )
  assert.equal(catalogue.requests.length, 1)
  assert.equal(requests.length, 1)
  assert.equal(seen.sends.length, 0)
  if (process.env.PLANS) {
    assert.ok(plans.length >= 5)
    const indexes = (plan) =>
      [plan['Index Name'], ...(plan.Plans || []).flatMap(indexes)].filter(Boolean)
    const inspect = async (queries, stage) => {
      for (const [i, [query, args]] of queries.entries()) {
        const { rows } = await db.query(
          'explain (analyze,buffers,timing off,format json) ' + query,
          args,
        )
        const plan = rows[0]['QUERY PLAN'][0]
        console.log(
          JSON.stringify({
            stage,
            query: i,
            ms: plan['Execution Time'],
            blocks: plan.Plan['Shared Hit Blocks'],
            indexes: indexes(plan.Plan),
          }),
        )
      }
    }
    const { browse } = await import('../supabase/functions/mychats/pages.ts')
    await browse({ view: 'Recovery', media: '29' })
    await browse({ view: 'Activity', state: 'skipped' })
    await browse({ view: 'Automations', media: '29' })
    await browse({ view: 'Activity', state: 'unknown' })
    const recent = await browse({ view: 'Recovery' })
    await browse({ view: 'Recovery', after: recent.next })
    await inspect(plans, 'indexed')
    // This PGlite session is disposable. No remote DB or live DDL.
    await db.exec(
      'begin; drop index mychats.rules_page,mychats.thread_messages_page,mychats.recovery_post_page,mychats.activity_status_page,mychats.rules_by_media;',
    )
    try {
      await inspect(plans, 'without new indexes')
    } finally {
      await db.exec('rollback')
    }
  }
})
