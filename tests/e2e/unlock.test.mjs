import test from 'node:test'
import assert from 'node:assert/strict'
import { browserApp, origin, secret } from './browser.mjs'

test('Follow gate from an Instagram automation draft to a signed opt-in and recheck', async (t) => {
  const { page, newPage, email, request, handler, env, profile, seen, event, settle } =
    await browserApp(t)
  const channel = 'instagram'
  const verify = 'fixture-webhook-challenge'
  const config = { appId: '111', configId: '123456', secret, verify }
  assert.equal((await request('configure', { channel, config })).status, 200)
  const result = await handler(
    new Request(
      'https://test.invalid/mychats/hooks/instagram?hub.mode=subscribe&hub.challenge=ok&hub.verify_token=' +
        verify,
    ),
  )
  assert.equal(await result.text(), 'ok')
  const btn = (tab, name) => tab.getByRole('button', { name, exact: true })
  const signIn = async (tab) => {
    await tab.goto(origin)
    await tab.locator('[name=email]').fill(email)
    await tab.locator('[name=password]').fill('fixture-password')
    await btn(tab, 'Sign in').click()
    await btn(tab, 'Automations').waitFor()
  }
  const capture = async (tab, name) => {
    const path = process.env.MYCHATS_MOCK_SCREENS
    if (!path) return
    const viewport = tab.viewportSize()
    if (viewport.width > 900) await tab.setViewportSize({ ...viewport, height: 1450 })
    await tab
      .getByRole('dialog')
      .screenshot({ path: path + '/' + name + '.png', animations: 'disabled' })
    await tab.setViewportSize(viewport)
  }
  await signIn(page)
  await btn(page, 'Channels').click()
  await btn(page, 'Continue with Meta').click()
  await page.getByRole('link', { name: 'Allow' }).click()
  await page.getByRole('heading', { name: '@ela.maayan' }).waitFor()
  await settle()
  await page.getByText(/Account authorized/).click()
  await btn(page, 'Automations').click()
  await btn(page, 'New automation').click()
  const name = 'Spring map'
  const reward = 'Trail map · https://example.test/spring'
  await page.getByLabel('Automation name').fill(name)
  await btn(page, 'Choose Hidden spring').click()
  await page.getByLabel('Keywords', { exact: true }).fill('map, מפה')
  const gate = page.getByRole('switch', { name: 'Require a follow' })
  assert.equal(await gate.getAttribute('aria-checked'), 'false')
  await gate.click()
  await page.getByLabel('Private reply', { exact: true }).fill(reward)
  const preview = page.locator('.gatePreview')
  assert.match(await preview.innerText(), /I followed, recheck/)
  assert.ok(!(await preview.innerText()).includes(reward))
  await capture(page, 'english')
  await btn(preview, 'Unknown').click()
  assert.match(await preview.innerText(), /couldn’t verify/)
  assert.ok(!(await preview.innerText()).includes(reward))
  await btn(preview, 'Follows').click()
  assert.ok((await preview.innerText()).includes(reward))
  await btn(page, 'Save rule').click()
  await settle()
  const activate = page.getByRole('switch', { name: 'Enable ' + name })
  assert.equal(await activate.isDisabled(), true)
  const hebrew = await newPage('he-IL', 1280)
  await signIn(hebrew)
  await btn(hebrew, 'Edit').click()
  assert.equal(
    await hebrew.getByRole('switch', { name: 'שליחה לעוקבים בלבד' }).getAttribute('aria-checked'),
    'true',
  )
  await btn(hebrew, 'עברית').click()
  const hePreview = hebrew.locator('.gatePreview')
  assert.match(await hePreview.innerText(), /עקבתי, בדקו שוב/)
  await hebrew
    .getByLabel('Private reply', { exact: true })
    .fill('המפה שלכם · https://example.test/spring')
  await capture(hebrew, 'hebrew')
  await btn(hePreview, 'לא ניתן לאמת').click()
  assert.match(await hePreview.innerText(), /לא הצלחנו לאמת/)
  await capture(hebrew, 'unknown')
  await btn(hePreview, 'עוקב').click()
  assert.match(await hePreview.innerText(), /המפה שלכם/)
  await capture(hebrew, 'verified')
  await hebrew.setViewportSize({ width: 390, height: 844 })
  await btn(hePreview, 'לא עוקב').click()
  assert.ok(await hebrew.locator('.builder').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await capture(hebrew, 'mobile')
  await hebrew.close()
  assert.equal(seen.sends.length, 0)
  assert.equal(profile.reads, 0)

  // The fixture is the only place we enable either review switch.
  env.MYCHATS_FOLLOW_UNLOCK_ACCOUNT = '11'
  env.MYCHATS_FOLLOW_OPENING_BUTTON = 'true'
  await btn(page, 'Refresh').click()
  await settle()
  await activate.click()
  await settle()
  assert.equal(await activate.getAttribute('aria-checked'), 'true')
  await event(channel, {
    object: channel,
    entry: [
      {
        id: '11',
        time: Date.now(),
        changes: [
          {
            field: 'comments',
            value: {
              id: 'comment-1',
              media: { id: '25' },
              from: { id: '22', username: 'trail_reader' },
              text: 'מפה',
            },
          },
        ],
      },
    ],
  })
  const opening = seen.sends[0]
  assert.deepEqual(opening.recipient, { comment_id: 'comment-1' })
  assert.equal(profile.reads, 0)
  assert.doesNotMatch(opening.message.text, /example.test/)
  const inbound = (mid, text, payload) =>
    event(channel, {
      object: channel,
      entry: [
        {
          id: '11',
          messaging: [
            {
              sender: { id: '22' },
              recipient: { id: '11' },
              timestamp: Date.now(),
              message: { mid, text, ...(payload && { quick_reply: { payload } }) },
            },
          ],
        },
      ],
    })
  profile.reply = () => Response.json({ is_user_follow_business: false })
  await inbound('typed', opening.message.text.split('\n').at(-1))
  const ask = seen.sends[1].message
  assert.match(ask.text, /instagram.com\/ela.maayan/)
  assert.doesNotMatch(ask.text, /example.test/)
  const recheck = ask.quick_replies[0]
  profile.reply = () => Response.json({ is_user_follow_business: true })
  await inbound('confirmation', recheck.title, recheck.payload)
  await inbound('extra', recheck.title, recheck.payload)
  assert.equal(seen.sends.length, 3)
  assert.equal(profile.reads, 2)
  assert.deepEqual(seen.sends[2], { recipient: { id: '22' }, message: { text: reward } })
  await btn(page, 'Activity').click()
  const accepted = page.locator('.ruleRow .status.active').filter({ hasText: 'accepted' })
  await accepted.first().waitFor()
  assert.equal(await accepted.count(), 3)
})
