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
    if (viewport.width > 900) {
      await tab.setViewportSize({ ...viewport, height: 1770 })
      await tab.locator('.builder').evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
    }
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
  const reward = 'Here’s your trail map'
  const url = 'https://example.test/spring'
  const title = 'Open the map'
  const after = 'Thanks for following! Your trail map is ready.'
  const again = 'It can take a moment for a follow to appear.'
  const sameA = page.getByRole('checkbox', { name: 'Reuse message A' })
  const sameB = page.getByRole('checkbox', { name: 'Reuse request B' })
  const fieldC = page.getByLabel('Message after following', { exact: true })
  const fieldD = page.getByLabel('Repeat follow request', { exact: true })
  await page.getByLabel('Automation name').fill(name)
  await btn(page, 'Choose Hidden spring').click()
  await page.getByLabel('Keywords', { exact: true }).fill('map, מפה')
  const gate = page.getByRole('switch', { name: 'Require a follow' })
  assert.equal(await gate.getAttribute('aria-checked'), 'false')
  const format = page.getByLabel('Link format')
  assert.equal(await format.count(), 0)
  await gate.click()
  assert.equal(await format.inputValue(), 'text')
  await page.getByLabel('Non-follower prompt').fill('https://example.test')
  assert.equal(await btn(page, 'Save rule').isDisabled(), true)
  await btn(page, 'Reset prompt').click()
  await page.getByLabel('Non-follower prompt').fill('Just one step left!')
  await page.getByLabel('Private reply', { exact: true }).fill(reward)
  await format.selectOption('url')
  await page.getByLabel('Website URL').fill(url)
  const preview = page.locator('.gatePreview')
  assert.ok(await sameA.isChecked())
  assert.ok(await sameB.isChecked())
  const openingText = await preview.locator('.gateOpening').innerText()
  assert.match(openingText, /Can we check your follow status/)
  assert.equal(await preview.locator('.sent').count(), 1)
  assert.equal(await preview.locator('.quickExample').count(), 0)
  await capture(page, 'opening')
  await btn(preview, 'Not following').click()
  assert.match(await preview.innerText(), /I followed, recheck/)
  assert.ok(!(await preview.innerText()).includes(reward))
  await capture(page, 'english')
  await btn(preview, 'Unknown').click()
  assert.match(await preview.innerText(), /couldn’t verify/)
  assert.doesNotMatch(await preview.innerText(), /I followed, recheck|https:/)
  assert.ok(!(await preview.innerText()).includes(reward))
  await btn(preview, 'Follows').click()
  assert.ok((await preview.innerText()).includes(reward))
  assert.ok((await preview.innerText()).includes(url))
  await capture(page, 'plain')
  await btn(preview, 'Now follows').click()
  assert.equal(await preview.locator('.sent').last().innerText(), reward + '\n' + url)
  await btn(preview, 'Still not following').click()
  assert.equal(await preview.locator('.sent').filter({ hasText: 'Just one step left!' }).count(), 2)
  assert.equal(await preview.locator('.gateOpening').innerText(), openingText)
  assert.ok(!(await preview.innerText()).includes(url))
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
  assert.equal(await hebrew.getByLabel('בקשה למי שעדיין לא עוקב').inputValue(), 'Just one step left!')
  await btn(hebrew, 'איפוס הבקשה').click()
  const heFormat = hebrew.getByLabel('אופן הצגת הקישור')
  assert.equal(await heFormat.inputValue(), 'url')
  assert.equal(await hebrew.getByLabel('כתובת האתר').inputValue(), url)
  await heFormat.selectOption('button')
  await btn(hebrew, 'דוגמת מפה').click()
  assert.equal(
    await hebrew.getByLabel('Private reply', { exact: true }).inputValue(),
    'הנה המפה של אל המעיין! 🗺️',
  )
  await hebrew.getByLabel('כותרת הכפתור').fill('לפתיחת המפה')
  const hePreview = hebrew.locator('.gatePreview')
  assert.equal(await hebrew.locator('.followCopy').getAttribute('dir'), 'rtl')
  assert.equal(await hePreview.locator('.sent').count(), 1)
  await btn(hePreview, 'לא עוקב').click()
  assert.match(await hePreview.innerText(), /עקבתי, בדקו שוב/)
  await hebrew.getByLabel('Private reply', { exact: true }).fill('הנה המפה שלכם. טיול נעים!')
  assert.ok(!(await hePreview.innerText()).includes(url))
  assert.equal(await hePreview.locator('.websiteExample').count(), 0)
  await capture(hebrew, 'hebrew')
  await btn(hePreview, 'לא ניתן לאמת').click()
  assert.match(await hePreview.innerText(), /לא הצלחנו לאמת/)
  assert.equal(await hePreview.locator('.websiteExample').count(), 0)
  await capture(hebrew, 'unknown')
  await btn(hePreview, 'עוקב').click()
  assert.match(await hePreview.innerText(), /המפה שלכם/)
  assert.equal(await hePreview.locator('.websiteExample').innerText(), 'לפתיחת המפה')
  assert.equal(await hePreview.getByRole('link').count(), 0)
  await capture(hebrew, 'verified')
  const heAfter = 'תודה שהצטרפתם! המפה שלכם מוכנה.'
  const heAgain = 'לפעמים לוקח רגע עד שהמעקב מתעדכן.'
  await hebrew.getByRole('checkbox', { name: 'שימוש חוזר בהודעה A' }).uncheck()
  await hebrew.getByRole('checkbox', { name: 'שימוש חוזר בבקשה B' }).uncheck()
  await hebrew.getByLabel('הודעה אחרי שהתחילו לעקוב').fill(heAfter)
  await hebrew.getByLabel('בקשה חוזרת לעקוב').fill(heAgain)
  await btn(hePreview, 'התחיל לעקוב').click()
  assert.equal(await hePreview.locator('.sent').last().innerText(), heAfter)
  assert.equal(await hePreview.locator('.websiteExample').innerText(), 'לפתיחת המפה')
  await capture(hebrew, 'hebrew-c')
  await btn(hePreview, 'עדיין לא עוקב').click()
  assert.ok((await hePreview.locator('.sent').last().innerText()).includes(heAgain))
  assert.equal(await hePreview.locator('.websiteExample').count(), 0)
  await capture(hebrew, 'hebrew-d')
  await btn(hePreview, 'התחיל לעקוב').click()
  await hebrew.setViewportSize({ width: 390, height: 844 })
  await hePreview.locator('.websiteExample').scrollIntoViewIfNeeded()
  await capture(hebrew, 'mobile-button')
  assert.ok(await hebrew.locator('.builder').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await btn(hePreview, 'לא עוקב').click()
  assert.ok(await hebrew.locator('.builder').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await capture(hebrew, 'mobile')
  await hebrew.close()
  assert.equal(seen.sends.length, 0)
  assert.equal(profile.reads, 0)

  // The fixture is the only place we enable the review switches.
  env.MYCHATS_FOLLOW_UNLOCK_ACCOUNT = '11'
  env.MYCHATS_FOLLOW_OPENING_BUTTON = 'true'
  await btn(page, 'Refresh').click()
  await settle()
  await activate.click()
  await settle()
  assert.equal(await activate.getAttribute('aria-checked'), 'true')
  const comment = (commentId, mediaId) =>
    event(channel, {
      object: channel,
      entry: [
        {
          id: '11',
          time: Date.now(),
          changes: [
            {
              field: 'comments',
              value: {
                id: commentId,
                media: { id: mediaId },
                from: { id: '22', username: 'trail_reader' },
                text: 'מפה',
              },
            },
          ],
        },
      ],
    })
  await comment('comment-1', '25')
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
  assert.match(ask.text, /Just one step left!/)
  const recheck = ask.quick_replies[0]
  profile.reply = () => Response.json({ is_user_follow_business: true })
  await inbound('confirmation', recheck.title, recheck.payload)
  await inbound('extra', recheck.title, recheck.payload)
  assert.equal(seen.sends.length, 3)
  assert.equal(profile.reads, 2)
  assert.deepEqual(seen.sends[2], { recipient: { id: '22' }, message: { text: reward + '\n' + url } })
  await btn(page, 'Activity').click()
  const accepted = page.locator('.ruleRow .status.active').filter({ hasText: 'accepted' })
  await accepted.first().waitFor()
  assert.equal(await accepted.count(), 3)
  await t.test(
    'A labeled final website button survives reload and requires separate approval',
    async () => {
      await btn(page, 'Automations').click()
      await btn(page, 'Edit').click()
      await page.getByLabel('Post or Reel', { exact: true }).selectOption('')
      await format.selectOption('button')
      const save = btn(page, 'Save rule')
      assert.ok(await save.isDisabled())
      await page.getByLabel('Button label').fill(title)
      await page.getByLabel('Website URL').fill('http://example.test/no')
      assert.ok(await save.isDisabled())
      await page.getByLabel('Website URL').fill(url)
      assert.match(await page.locator('.finalLink').innerText(), /desktop/)
      assert.ok(await save.isEnabled())
      await sameA.uncheck()
      await sameB.uncheck()
      await fieldC.fill(after)
      await fieldD.fill(url)
      assert.ok(await save.isDisabled())
      await fieldD.fill(again)
      await sameB.check()
      await sameB.uncheck()
      assert.equal(await fieldD.inputValue(), again)
      await btn(preview, 'Still not following').click()
      assert.ok((await preview.locator('.sent').last().innerText()).includes(again))
      assert.equal(await preview.locator('.websiteExample').count(), 0)
      await btn(preview, 'Now follows').click()
      assert.equal(await preview.locator('.sent').last().innerText(), after)
      await capture(page, 'english-c')
      await btn(preview, 'Follows').click()
      assert.equal(await preview.locator('.sent').last().innerText(), reward)
      assert.equal(await preview.locator('.websiteExample').innerText(), title)
      await capture(page, 'website')
      await save.click()
      await settle()
      assert.ok(await activate.isDisabled())
      assert.equal(await activate.getAttribute('aria-checked'), 'false')
      await page.reload()
      await btn(page, 'Automations').click()
      await btn(page, 'Edit').click()
      assert.equal(await format.inputValue(), 'button')
      assert.equal(await page.getByLabel('Button label').inputValue(), title)
      assert.equal(await page.getByLabel('Website URL').inputValue(), url)
      assert.equal(await fieldC.inputValue(), after)
      assert.equal(await fieldD.inputValue(), again)
      assert.equal(await preview.locator('.gateOpening').innerText(), openingText)
      await gate.click()
      assert.equal(await format.count(), 0)
      await gate.click()
      assert.equal(await format.inputValue(), 'text')
      assert.ok(await sameA.isChecked())
      assert.ok(await sameB.isChecked())
      await page.keyboard.press('Escape')
      env.MYCHATS_FOLLOW_WEBSITE_BUTTON = 'true'
      await btn(page, 'Refresh').click()
      await settle()
      await activate.click()
      await settle()
      await comment('comment-2', '26')
      const invitation = seen.sends[3].message
      assert.doesNotMatch(JSON.stringify(invitation), /example.test|Open the map/)
      const quick = invitation.quick_replies[0]
      await inbound('confirm-2', quick.title, quick.payload)
      await inbound('confirm-2', quick.title, quick.payload)
      await inbound('extra-2', invitation.text.split('\n').at(-1))
      assert.equal(profile.reads, 3)
      assert.equal(seen.sends.length, 5)
      assert.deepEqual(seen.sends[4], {
        recipient: { id: '22' },
        message: {
          attachment: {
            type: 'template',
            payload: {
              template_type: 'button',
              text: reward,
              buttons: [{ type: 'web_url', url, title }],
            },
          },
        },
      })
      await btn(page, 'Inbox').click()
      const snapshot = page.locator('.sentWebsite')
      await snapshot.waitFor()
      assert.ok((await snapshot.innerText()).includes(url))
      assert.ok((await snapshot.innerText()).includes(title))
      assert.equal(await snapshot.getByRole('link').count(), 0)
    },
  )
  await t.test(
    'Edit the same paused-on-save campaign in Hebrew, reload and deliver B, D, unknown, C once',
    async () => {
      const tab = await newPage('he-IL', 1280)
      await signIn(tab)
      await btn(tab, 'Edit').click()
      await btn(tab, 'עברית').click()
      const later = tab.getByLabel('הודעה אחרי שהתחילו לעקוב')
      const repeat = tab.getByLabel('בקשה חוזרת לעקוב')
      assert.equal(await later.inputValue(), after)
      assert.equal(await repeat.inputValue(), again)
      await later.fill(heAfter)
      await repeat.fill(heAgain)
      await tab.getByLabel('בקשה למי שעדיין לא עוקב').fill('עוד צעד אחד לקבלת המפה')
      await btn(tab, 'Save rule').click()
      const enabled = tab.getByRole('switch', { name: 'Enable ' + name })
      await tab.getByText(/Rule saved/).waitFor()
      await tab.getByRole('dialog').waitFor({ state: 'hidden' })
      await tab.reload()
      assert.equal(await enabled.getAttribute('aria-checked'), 'false')
      await btn(tab, 'Edit').click()
      assert.equal(await later.inputValue(), heAfter)
      assert.equal(await repeat.inputValue(), heAgain)
      assert.equal(await tab.getByLabel('כתובת האתר').inputValue(), url)
      assert.equal(await tab.getByLabel('כותרת הכפתור').inputValue(), title)
      await tab.keyboard.press('Escape')
      await enabled.click()
      await tab.getByText('Automation enabled.').waitFor()
      const n = seen.sends.length,
        reads = profile.reads
      await comment('comment-3', '27')
      assert.equal(profile.reads, reads)
      assert.equal(seen.sends.length, n + 1)
      const last = () => seen.sends.at(-1).message
      const typed = () => last().text.split('\n').at(-1)
      assert.match(last().text, /לבדוק אם אתם עוקבים/)
      profile.reply = () => Response.json({ is_user_follow_business: false })
      await inbound('3-enter', typed())
      assert.match(last().text, /עוד צעד אחד/)
      const check = last().quick_replies[0]
      await inbound('3-check', check.title, check.payload)
      await inbound('3-duplicate', check.title, check.payload)
      assert.ok(last().text.startsWith(heAgain))
      profile.reply = () => Response.json({})
      await inbound('3-unknown', typed())
      assert.equal(last().quick_replies[0].title, 'בדקו שוב')
      assert.doesNotMatch(last().text, /עקבתי|https/)
      assert.ok(!JSON.stringify(seen.sends.slice(n)).includes(url))
      const final = typed()
      profile.reply = () => Response.json({ is_user_follow_business: true })
      await inbound('3-done', final)
      await inbound('3-replay', final)
      assert.equal(seen.sends.length, n + 5)
      assert.equal(profile.reads, reads + 4)
      assert.deepEqual(last().attachment.payload, {
        template_type: 'button',
        text: heAfter,
        buttons: [{ type: 'web_url', url, title }],
      })
      await tab.close()
    },
  )
})
