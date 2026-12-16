// Isolated browser + actual handler + disposable PostgreSQL. No provider traffic.
import test from 'node:test'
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
 insert into mychats.rules(id,channel,account,name,trigger,media,mode,keywords,exclusions,reply,priority)
 select md5('rule'||i)::uuid,'instagram','11','Map campaign '||i,'comment',i,'phrase',array['map','מפה','trail '||i],'{}',repeat('A friendly trail guide. ',8),50
 from generate_series(1,2200) i;
 insert into mychats.threads(id,channel,account,person,label,destination)
 select md5('thread'||i)::uuid,'instagram','11',i,'Hiker '||i,i from generate_series(1,2400) i;
 insert into mychats.events(id,thread,rule_id,external,kind,media,body,occurred,status)
 select md5('event'||i)::uuid,md5('thread'||(i%2400+1))::uuid,md5('rule'||(i%2200+1))::uuid,i,'comment',(i%2200+1)::text,repeat('אפשר מפה למסלול הזה? ',5),now()-i*interval '1 second',
 case when i%3=0 then 'accepted' else 'skipped' end from generate_series(1,12000) i;
 analyze mychats.events; analyze mychats.threads; analyze mychats.rules; analyze mychats.channels;`)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto(origin)
  await page.locator('[name=email]').fill(email)
  await page.locator('[name=password]').fill('fixture-password')
  page.setDefaultTimeout(30000)
  let requests = []
  page.on('response', (r) => {
    if (r.url().includes('/functions/v1/')) requests.push(r)
  })
  async function measure(view, trigger, selector) {
    requests = []
    const start = performance.now()
    await trigger()
    const first = page.locator(selector).first()
    await first.waitFor()
    const ready = performance.now()
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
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
  await measure('Inbox', () => button('Inbox').click(), '.threadList button')
  await measure('Activity', () => button('Activity').click(), '.ruleRow .status')
  await measure('Recovery', () => button('Recovery').click(), '.ruleRow button')
  assert.equal(seen.sends.length, 0)
})
