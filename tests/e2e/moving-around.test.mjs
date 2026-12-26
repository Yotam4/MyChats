import test from 'node:test'
import assert from 'node:assert/strict'
import { browserApp, origin } from './browser.mjs'

test('Moving around: Back, reload, unsent replies and clashing automations', async (t) => {
  const { email, page, settle, sql } = await browserApp(t)
  // The helper says yes to every question: here some get a no, and what they asked is read.
  let answer = true
  let asked = []
  page.removeAllListeners('dialog')
  page.on('dialog', (d) => {
    asked.push([d.type(), d.message()])
    return answer ? d.accept() : d.dismiss()
  })
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const click = async (name) => {
    await btn(name).click()
    await settle()
  }
  const heading = (name) => page.getByRole('heading', { name, exact: true }).waitFor()
  const field = (name) => page.getByLabel(name, { exact: true })
  const back = async () => {
    await page.goBack()
    await settle()
  }
  const { saveSecret } = await import('../../supabase/functions/mychats/store.ts')
  const ref = await saveSecret(sql, { access: 'token', unified: { account: '11' } })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),received_at=now(),
    expires=now()+interval '50 days' where channel='instagram'`
  const person = async (label, ago) => {
    const [row] =
      await sql`insert into mychats.threads(channel,account,person,destination,label,last_dm,updated)
      values('instagram','11',${label},${label},${label},now(),now()-make_interval(mins => ${ago})) returning id`
    await sql`insert into mychats.events(thread,kind,external,body,occurred,created,status)
      values(${row.id},'dm',${'m-' + label},${'Hi from ' + label},now()-make_interval(mins => ${ago}),now()-make_interval(mins => ${ago}),'skipped')`
  }
  await person('noa', 5)
  await person('omer', 9)
  await sql`insert into mychats.rules(channel,account,name,trigger,media,keywords,exclusions,mode,reply,priority,enabled)
    values('instagram','11','Hot springs','comment','25',${['spring']},'{}','phrase','Here you go',50,true)`

  await page.goto(origin)
  await page.locator('[name=email]').fill(email)
  await page.locator('[name=password]').fill('fixture-password')
  await click('Sign in')
  await heading('Automations')

  await t.test('Back returns to the page before, and a reload stays on the page', async () => {
    await click('Inbox')
    await heading('Inbox')
    await click('Activity')
    await heading('Activity')
    await back()
    await heading('Inbox')
    await page.reload()
    await heading('Inbox')
    await back()
    await heading('Automations')
  })

  await t.test('Back closes what is open first, and asks before losing an edit', async () => {
    const dialog = page.getByRole('dialog')
    await click('Stats for Hot springs')
    await dialog.waitFor()
    await back()
    await dialog.waitFor({ state: 'detached' })
    await heading('Automations')
    // Closed by hand: its entry is gone too, so the next Back is not a dead press.
    await click('Stats for Hot springs')
    await click('Close')
    await dialog.waitFor({ state: 'detached' })
    await click('Inbox')
    await back()
    await heading('Automations')
    await click('Edit')
    await field('Automation name').fill('Renamed')
    answer = false
    await back()
    assert.equal(await field('Automation name').inputValue(), 'Renamed', 'they kept editing')
    // Reloading asks as well.
    asked = []
    await page.evaluate(() => location.reload())
    await page.waitForTimeout(300)
    assert.equal(asked[0]?.[0], 'beforeunload')
    assert.equal(await field('Automation name').inputValue(), 'Renamed')
    answer = true
    await back()
    await dialog.waitFor({ state: 'detached' })
    await heading('Automations')
  })

  await t.test('A new message never swaps the open conversation; replies keep', async () => {
    await click('Inbox')
    const open = page.locator('.thread header strong')
    await page.locator('.thread header strong', { hasText: 'noa' }).waitFor()
    await person('gal', 0)
    await click('Refresh')
    await page.locator('.contacts button').first().filter({ hasText: 'gal' }).waitFor()
    assert.equal(await open.textContent(), 'noa')
    await field('Your reply').fill('Open on Saturday')
    await page.locator('.contacts button', { hasText: 'omer' }).click()
    assert.equal(await field('Your reply').inputValue(), '')
    await click('Automations')
    await click('Inbox')
    await page.locator('.contacts button', { hasText: 'noa' }).click()
    assert.equal(await field('Your reply').inputValue(), 'Open on Saturday')
  })

  await t.test('Going live says who gets it, and which automation already answers', async () => {
    await sql`insert into mychats.rules(channel,account,name,trigger,media,keywords,exclusions,mode,reply,priority,enabled)
      values('instagram','11','Second list','comment','25',${['spring pool', 'pool']},'{}','phrase','Hello',50,false),
            ('instagram','11','Everything else','comment','',${['pool']},'{}','phrase','Hello',50,false)`
    await click('Automations')
    await click('Refresh')
    answer = false
    const said = async (name) => {
      asked = []
      await page.getByRole('switch', { name: 'Enable ' + name }).click()
      return asked[0][1]
    }
    const twice = await said('Second list')
    assert.match(twice, /with “spring pool”, “pool” on the post you picked will get a real DM/)
    assert.match(twice, /“Hot springs” is live and already answers “spring pool” on this post/)
    const alone = await said('Everything else')
    assert.match(alone, /on every post, new posts too, will get a real DM/)
    assert.doesNotMatch(alone, /already answers/)
  })
})
