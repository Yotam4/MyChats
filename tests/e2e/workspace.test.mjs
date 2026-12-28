import test from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { browserApp, origin, secret } from './browser.mjs'

test('Private workspace in Chromium', async (t) => {
  const { email, page, seen, handler, request, settle, event, recovery, sql } = await browserApp(t)
  // The Inbox button carries how many wait.
  const btn = (name) =>
    page.getByRole('button', name === 'Inbox' ? { name: /^Inbox/ } : { name, exact: true })
  const click = async (name) => {
    await btn(name).click()
    await settle()
  }
  const visible = async (text) => page.getByText(text, { exact: false }).first().waitFor()
  const field = (name) => page.getByLabel(name, { exact: true })
  // The words in a chip box, in order.
  const chips = (name) =>
    page
      .getByRole('list', { name: name + ': added', exact: true })
      .locator('.kwText')
      .allTextContents()
  // The editor is three steps: open one from the step bar, or check its tab for a red dot.
  const steps = () => page.getByRole('navigation', { name: 'Steps' }).getByRole('button')
  const toStep = (name) => steps().filter({ hasText: name }).click()
  const toLast = () => steps().last().click()
  const needsFix = async (name) =>
    assert.equal(
      await steps().filter({ hasText: name }).getAttribute('aria-label'),
      name + ', needs a fix',
    )
  const credentials = async () => {
    await page.locator('[name=email]').fill(email)
    await page.locator('[name=password]').fill('fixture-password')
  }
  await t.test('Reset codes need the initiating browser and never log the operator in', async () => {
    await page.goto(origin)
    await page.getByRole('link', { name: 'Forgot password?' }).click()
    await page.locator('[name=email]').fill(email)
    await click('Send reset link')
    await visible('Check your email')
    const reset = origin + 'reset-password'
    await page.goto(reset + '#type=recovery&access_token=bogus')
    // A hash-only change does not reload the page; an email link always does.
    await page.reload()
    await visible('Request a new link here')
    assert.equal(page.url(), reset)
    await page.goto(reset + '?code=' + recovery.code)
    await visible('Choose a password')
    assert.equal(page.url(), reset)
    const password = randomUUID()
    await page.locator('[name=password]').fill(password)
    await page.locator('[name=confirm]').fill(randomUUID())
    await click('Save password')
    await visible('do not match')
    assert.equal(recovery.saves, 0)
    await page.locator('[name=confirm]').fill(password)
    await click('Save password')
    await visible('Password updated')
    assert.equal(recovery.saves, 1)
    assert.equal(recovery.logouts, 1)
    assert.equal(await page.evaluate(() => localStorage.getItem('mychats.session')), null)
    await page.goto(reset + '?code=' + recovery.code)
    await visible('Request a new link here')
    assert.equal(recovery.saves, 1)
  })
  await t.test('signup, resend, expired and successful returns use production origin', async () => {
    await page.goto(origin)
    await click('First time here? Set up your login')
    await credentials()
    await click('Create login')
    await visible('Check your email for a confirmation')
    await page.goto('about:blank')
    await page.goto(origin + '#error=access_denied&error_code=otp_expired')
    await visible('expired or invalid')
    await page.locator('[name=email]').fill(email)
    await click('Resend confirmation')
    assert.deepEqual(
      seen.emails.map((x) => [x.path, x.redirect, x.email]),
      [
        ['/auth/v1/signup', origin, email],
        ['/auth/v1/resend', origin, email],
      ],
    )
    assert.equal(seen.emails[1].type, 'signup')
    await page.goto('about:blank')
    await page.goto(origin + '#type=signup&access_token=bogus&refresh_token=bogus')
    await visible('Email confirmed')
    assert.equal(page.url(), origin)
    assert.equal(await page.evaluate(() => localStorage.getItem('mychats.session')), null)
    await credentials()
    await click('Sign in')
    await btn('Channels').waitFor()
  })
  if (!(await btn('Channels').count())) return
  await click('Channels')
  const setup = async (name, appId) => {
    await click(name)
    await click('Set up ' + name)
    const set = (key, value) => page.locator('[name=' + key + ']').fill(value)
    const tt = name === 'TikTok'
    const verify = tt ? null : await page.getByLabel(/^Verification token/).inputValue()
    await set('appId', appId)
    await set('secret', secret)
    if (name === 'Instagram') {
      await set('configId', '123456')
      assert.equal(await page.getByLabel('Meta app ID').inputValue(), appId)
      assert.equal(await page.locator('[name=signingSecret]').count(), 0)
    }
    if (name === 'Facebook') await set('pageId', '33')
    if (tt) {
      await set('clientKey', 'fixture-client')
      await set('clientSecret', 'fixture-secret')
      await set(
        'authUrl',
        'https://www.tiktok.com/v2/auth/authorize?client_key=fixture-client&scope=message.list.send,message.list.read',
      )
    }
    await click('Save configuration')
    if (name === 'Instagram') {
      await btn('Check verification').waitFor()
      assert.equal(await btn('Continue with Meta').count(), 0)
    }
    if (!tt) {
      const challenge = await handler(
        new Request(
          'https://test.invalid/mychats/hooks/' +
            name.toLowerCase() +
            '?hub.mode=subscribe&hub.challenge=ok&hub.verify_token=' +
            verify,
        ),
      )
      assert.equal(await challenge.text(), 'ok')
      if (name === 'Instagram') {
        await click('Check verification')
        await btn('Continue with Meta').waitFor()
      }
    }
  }
  const consent = async (name, what = 'Allow') => {
    await btn('Continue with ' + (name === 'Instagram' ? 'Meta' : name)).click()
    await page.getByRole('link', { name: what }).click()
    await btn('Channels').waitFor()
    await settle()
    assert.equal(page.url(), origin + '#channels')
  }
  await t.test(
    'Instagram consent, denial, tampered state, token exchange, subscription and replay',
    async () => {
      await setup('Instagram', '111')
      const allowed = page.getByRole('link', { name: '@ela.maayan', exact: true })
      assert.equal(await allowed.getAttribute('href'), 'https://www.instagram.com/ela.maayan/')
      await consent('Instagram', 'Deny')
      await visible('cancelled or expired')
      await consent('Instagram', 'Mismatch')
      assert.equal(seen.exchanges.length, 0)
      await consent('Instagram')
      await page.getByRole('heading', { name: '@ela.maayan', exact: true }).waitFor()
      const url = seen.consents.at(-1)
      assert.equal(url.origin + url.pathname, 'https://www.facebook.com/dialog/oauth')
      assert.equal(url.searchParams.get('client_id'), '111')
      assert.equal(url.searchParams.get('config_id'), '123456')
      assert.equal(url.searchParams.get('prompt'), 'login')
      assert.equal(url.searchParams.get('response_type'), 'code')
      assert.equal(url.searchParams.has('scope'), false)
      assert.equal(url.searchParams.has('client_secret'), false)
      const ws = await (await request('workspace')).json()
      const connected = ws.connections.find((c) => c.channel === 'instagram')
      assert.equal(connected.instagram_login, 'unified')
      assert.equal(connected.account, '11')
      assert.ok(connected.verified_at)
      assert.equal(ws.rules.length, 0)
      assert.equal(JSON.stringify(ws).includes('synthetic-system-user'), false)
      assert.equal(seen.sends.length, 0)
      assert.deepEqual(seen.exchanges, [['approved', origin]])
      assert.deepEqual(seen.registered, ['messages,comments,messaging_postbacks'])
      const replay = await request('callback', {
        state: url.searchParams.get('state'),
        channel: 'instagram',
        code: 'approved',
      })
      assert.equal(replay.status, 400)
    },
  )
  await t.test(
    'Signed dashboard samples prove reception without activating rules or entering the inbox',
    async () => {
      const sample = {
        object: 'instagram',
        entry: [
          {
            id: '4488',
            time: Date.now(),
            changes: [
              {
                field: 'comments',
                value: { id: 'demo', from: { id: '42' }, media: { id: '1' }, text: 'demo' },
              },
            ],
          },
        ],
      }
      assert.equal((await request('hooks/instagram', sample)).status, 403)
      await event('instagram', sample)
      const ws = await (await request('workspace')).json()
      const channel = ws.connections.find((c) => c.channel === 'instagram')
      assert.ok(channel.signed_at)
      assert.equal(channel.received_at, null)
      assert.deepEqual(ws.events, [])
      assert.deepEqual(seen.sends, [])
    },
  )
  await t.test('TikTok account consent automatically registers direct messages', async () => {
    await setup('TikTok', '222')
    await consent('TikTok')
    await btn('Reconnect TikTok').waitFor()
    await click('Create automation')
    assert.equal(await field('Channel').inputValue(), 'tiktok')
    await click('Close')
    assert.equal(seen.consents.at(-1).searchParams.get('disable_auto_auth'), '1')
    assert.deepEqual(seen.exchanges.at(-1), ['approved', origin])
    assert.deepEqual(seen.registered.at(-1), [
      'DIRECT_MESSAGE',
      'https://test.invalid/functions/v1/mychats/hooks/tiktok?forceFunctionRegion=ap-south-1',
    ])
    assert.ok(!(await (await request('workspace')).text()).includes(secret))
  })
  await click('Automations')
  const create = async (name, channel, reply) => {
    await click('New automation')
    await click('Start from scratch')
    await field('Automation name').fill(name)
    await page.getByLabel(/^Channel/).selectOption(channel)
    if (channel === 'instagram') {
      await click('Choose Hidden spring')
      assert.equal(await field('Post or Reel').inputValue(), '25')
    } else
      assert.equal(
        await page
          .getByLabel(/^When someone/)
          .locator('option')
          .count(),
        1,
      )
    await field('Keywords').fill('link, קישור')
    await click('Next: Messages →')
    // The empty reply waits quietly until the last step, where "Show me" goes back to it.
    assert.equal(await btn('Show the problem').count(), 0)
    await toLast()
    await click('Show the problem')
    assert.equal(
      await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
      'Private reply',
    )
    await page.getByLabel(/^Private reply/).fill(reply)
    await field('Test input').fill('no')
    await visible('No match')
    await field('Test input').fill('שלחו את הקישור!')
    await visible('Matched “קישור” in “הקישור” (with a Hebrew prefix)')
    await field('Test input').fill('🔥')
    await visible('No match')
    await toLast()
    await click('Save')
    const toggle = page.getByRole('switch', { name: 'Enable ' + name })
    assert.equal(await toggle.getAttribute('aria-checked'), 'false')
    await toggle.click()
    await settle()
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  }
  await t.test(
    'Hebrew Reel comment, duplicate webhook, safe follow-up and manual takeover',
    async () => {
      await create('Spring map', 'instagram', 'הנה הקישור')
      // Editing a live automation saves a draft; it stays live until published.
      const row = page.locator('.ruleRow', { hasText: 'Spring map' })
      await row.getByRole('button', { name: 'Edit' }).click()
      // A saved automation opens on its summary, one tap from publishing.
      await visible('Ready to go')
      await click('Edit trigger')
      // A comma finishes a chip; a word already there lights up instead of repeating.
      await field('Keywords').fill('link, קישור, לינק')
      await visible('“link” is already there.')
      assert.deepEqual(await chips('Keywords'), ['link', 'קישור', 'לינק'])
      // Enter adds a chip, and the newest one shows what else it catches, checked by the matcher.
      await field('Keywords').fill('קורס')
      await field('Keywords').press('Enter')
      await visible('also catches')
      assert.ok((await page.locator('.kwAlso i').allTextContents()).includes('הקורס'))
      if (process.env.SCREENSHOTS)
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 900 })
          await page
            .locator('.kwGroup')
            .first()
            .screenshot({
              path: process.env.SCREENSHOTS + '/chips-' + width + '.png',
            })
        }
      await page.setViewportSize({ width: 1280, height: 900 })
      // Backspace on the empty field marks the last chip, a second press removes it.
      await field('Keywords').press('Backspace')
      assert.equal(await chips('Keywords').then((c) => c.length), 4)
      assert.equal(await page.locator('.kwChip[data-marked]').textContent(), 'קורס')
      await field('Keywords').press('Backspace')
      assert.deepEqual(await chips('Keywords'), ['link', 'קישור', 'לינק'])
      // Typed and left without Enter: kept as a chip, removed again with its ✕.
      await field('Keywords').fill('מפה')
      await field('Automation name').click()
      assert.deepEqual(await chips('Keywords'), ['link', 'קישור', 'לינק', 'מפה'])
      await btn('Remove מפה').click()
      // Escape clears what was typed and keeps the editor open.
      await field('Keywords').fill('טיוטה')
      await field('Keywords').press('Escape')
      assert.equal(await field('Keywords').inputValue(), '')
      assert.deepEqual(await chips('Keywords'), ['link', 'קישור', 'לינק'])
      // Words that block a reply are chips too.
      await page.getByText('Matching options').click()
      await field('Don’t reply when it has').fill('מחיר, price')
      assert.deepEqual(await chips('Don’t reply when it has'), ['מחיר', 'price'])
      await btn('Remove price').click()
      assert.deepEqual(await chips('Don’t reply when it has'), ['מחיר'])
      await toLast()
      await click('Save draft')
      await row.getByTitle('Unpublished changes').waitFor()
      const live = page.getByRole('switch', { name: 'Enable Spring map' })
      assert.equal(await live.getAttribute('aria-checked'), 'true')
      await row.getByRole('button', { name: 'Edit' }).click()
      await click('Edit trigger')
      assert.deepEqual(await chips('Keywords'), ['link', 'קישור', 'לינק'])
      await toLast()
      await click('Publish changes')
      await visible('Changes published')
      assert.equal(await row.getByTitle('Unpublished changes').count(), 0)
      assert.equal(await live.getAttribute('aria-checked'), 'true')
      const comment = {
        object: 'instagram',
        entry: [
          {
            id: '11',
            time: Date.now() + 1000,
            changes: [
              {
                field: 'comments',
                value: {
                  id: 'c-1',
                  from: { id: '22', username: 'reader' },
                  media: { id: '25' },
                  text: 'קישור',
                },
              },
            ],
          },
        ],
      }
      await event('instagram', comment)
      await event('instagram', comment)
      assert.deepEqual(seen.sends, [
        { recipient: { comment_id: 'c-1' }, message: { text: 'הנה הקישור' } },
      ])
      await click('Refresh')
      await click('Inbox')
      await click('Everyone')
      await visible('They only commented. You can write here once they send you a message.')
      assert.ok(
        (await page.getByText('They only commented.').isVisible()) && !(await btn('Send reply').count()),
      )
      await event('instagram', {
        object: 'instagram',
        entry: [
          {
            id: '11',
            messaging: [
              {
                sender: { id: '22' },
                recipient: { id: '11' },
                timestamp: Date.now(),
                message: { mid: 'q1', text: 'Is it open?' },
              },
            ],
          },
        ],
      })
      await click('Refresh')
      await page.getByLabel('Your reply').fill('Check the map')
      await click('Send reply')
      await visible('Automations won’t answer their messages for 5 minutes.')
      assert.equal(seen.sends.at(-1).recipient.id, '22')
    },
  )
  await t.test('TikTok DM sends to the conversation, comment scan only imports history', async () => {
    await click('Automations')
    await create('TikTok map', 'tiktok', 'Map here')
    await event('tiktok', {
      event: 'im_receive_msg',
      user_openid: 'open-tt-123',
      content: JSON.stringify({
        from_user: { role: 'personal_account', id: 's1' },
        to_user: { id: 'open-tt-123' },
        from: 'guest',
        message_id: 'm1',
        conversation_id: 'chat',
        type: 'text',
        text: { body: 'link' },
        timestamp: Date.now(),
      }),
    })
    assert.equal(seen.sends.at(-1).recipient, 'chat')
    assert.equal(seen.sends.length, 3)
  })
  await t.test('Recovery on one post: pick, check, write the DM, send once', async () => {
    const { advance } = await import('../../supabase/functions/mychats/batches.ts')
    const live = await sql`update mychats.rules set enabled=false where enabled and channel='instagram'
      and trigger='comment' returning id`
    await sql`update mychats.rules set media='99' where media='25'`
    await click('Recovery')
    await page.locator('.recPost').filter({ hasText: 'Hidden spring' }).click()
    await click('Check 1 post')
    await visible('Checking who’s still waiting')
    // The one-minute worker checks DM history.
    await advance()
    await click('Refresh')
    await visible('2 people never got an answer')
    // Nothing is made up: no message, no send.
    assert.ok(await btn('Write the DM first').isDisabled())
    for (const word of ['question', 'where']) {
      await field('They comment').fill(word)
      await page.keyboard.press('Enter')
    }
    await click('Write the DM')
    await field('Message').fill('Sorry for the wait! Here it is')
    await field('Link').fill('example.com/spring')
    await click('Save')
    await visible('A button needs both a name and a link')
    await field('Button (optional)').fill('Open')
    await click('Save')
    await visible('1 gets a public reply')
    // Not answering here turns "comment again" off too, and the owner can still turn it back on.
    await page.getByRole('switch', { name: 'Answer new comments too' }).click()
    await visible('1 is over 7 days old')
    await btn('Send to 1 person').waitFor()
    await page.getByRole('switch', { name: 'Reply publicly to older comments' }).click()
    await visible('another app needs to')
    await btn('Send to 2 people').waitFor()
    await page.getByRole('switch', { name: 'Answer new comments too' }).click()
    assert.equal(await page.getByText('another app needs to').count(), 0)
    // Another page and back: nothing written is lost.
    await click('Automations')
    await page.locator('.runLine').click()
    await visible('Sorry for the wait! Here it is')
    assert.equal(seen.sends.length, 3, 'nothing is sent before the button')
    await click('Send to 2 people')
    await advance()
    await click('Refresh')
    await visible('All 2 sent')
    assert.equal(seen.sends.length, 4)
    assert.equal(seen.sends.at(-1).recipient.comment_id, '123')
    assert.match(JSON.stringify(seen.sends.at(-1).message), /Sorry for the wait! Here it is/)
    assert.equal(seen.publicReplies.length, 1)
    assert.match(seen.publicReplies[0], /"question"/)
    await click('Done')
    await visible('Most comments')
    assert.equal(await page.locator('.runLine').count(), 0)
    const [made] = await sql`select * from mychats.rules where media='25'`
    assert.ok(made.enabled, 'their next comment is answered')
    await sql`delete from mychats.rules where id=${made.id}`
    await sql`update mychats.rules set media='25' where media='99'`
    await sql`update mychats.rules set enabled=true where id = any(${live.map((r) => r.id)}::uuid[])`
  })
  await t.test('An erased contact cannot pass a draft to another conversation', async () => {
    await click('Inbox')
    await click('Everyone')
    await page.locator('.contacts button').filter({ hasText: 'guest' }).click()
    await page.getByLabel('Your reply').fill('Draft just for this person')
    const thread = (await (await request('workspace')).json()).threads.find(
      (x) => x.channel === 'tiktok',
    )
    assert.equal((await request('erase', { id: thread.id })).status, 200)
    await click('Refresh')
    await visible('Select a conversation')
    assert.equal(await btn('Send reply').count(), 0)
    await page.locator('.contacts button').filter({ hasText: 'reader' }).first().click()
    assert.equal(await page.getByLabel('Your reply').inputValue(), '')
    assert.equal(seen.sends.length, 4)
  })
  await t.test('Facebook Page consent and user-initiated Messenger reply', async () => {
    await click('Channels')
    await setup('Facebook', '333')
    await consent('Facebook')
    await visible('Trail Test Page')
    assert.equal(seen.registered.at(-1), 'messages,messaging_postbacks')
    await click('Automations')
    await create('Page map', 'facebook', 'Here is the link')
    await event('facebook', {
      object: 'page',
      entry: [
        {
          id: '33',
          messaging: [
            {
              sender: { id: '999' },
              recipient: { id: '33' },
              timestamp: Date.now(),
              message: { mid: 'q1', text: 'link' },
            },
          ],
        },
      ],
    })
    assert.deepEqual(seen.sends.at(-1), {
      recipient: { id: '999' },
      message: { text: 'Here is the link' },
      messaging_type: 'RESPONSE',
    })
  })
  await t.test('Steps: a follow gate built in the editor, walked in the preview, live', async () => {
    await click('Automations')
    await click('New automation')
    await click('Start from scratch')
    await field('Automation name').fill('Spring guide')
    await page.getByLabel(/^Channel/).selectOption('instagram')
    await click('Choose Hidden spring')
    await field('Keywords').fill('guide')
    await click('Next: Messages →')
    // Asking to follow turns the opening message on and keeps it on.
    await page.getByRole('switch', { name: 'Ask to follow first' }).click()
    const opening = page.getByRole('switch', { name: 'Opening message' })
    assert.equal(await opening.getAttribute('aria-checked'), 'true')
    assert.ok(await opening.isDisabled())
    await field('Opening message text').fill('Tap below for the guide')
    await field('Opening button').fill('Send me the guide')
    await field('Follow message').fill('Follow @ela.maayan, then tap')
    await field('Follow button').fill('I followed')
    await field('If they tap but don’t follow yet').fill('Not yet! Follow and tap again')
    await field('Opening button').fill('x'.repeat(21))
    await visible('21 / 20')
    await needsFix('Messages')
    await field('Opening button').fill('Send me the guide')
    await click('+ Add a link button')
    await field('Button 1 label').fill('Guide')
    await field('Button 1 link').fill('https://example.com/guide')
    await page.getByLabel(/^Private reply/).fill('Here is the guide')
    // A message of only spaces would be refused: it cannot be saved.
    await field('Follow message').fill('   ')
    // Something missing is no mistake until they move on.
    assert.equal(await steps().filter({ hasText: 'Messages' }).getAttribute('aria-label'), 'Messages')
    await toStep('Trigger')
    await needsFix('Messages')
    await toStep('Messages')
    await visible('Write every message before saving.')
    await field('Follow message').fill('Follow @ela.maayan, then tap')
    // Follow-ups: off until switched on, with the Hebrew defaults ready.
    const remind = page.getByRole('switch', { name: 'Remind them if they don’t follow' })
    const nudge = page.getByRole('switch', { name: 'Nudge them if they don’t open the link' })
    assert.equal(await remind.getAttribute('aria-checked'), 'false')
    await remind.click()
    await page.getByLabel('Remind them if they don’t follow: wait').selectOption('180')
    assert.equal(
      await field('Remind them if they don’t follow: text').inputValue(),
      'עדיין רוצים את הקישור? עקבו אחרינו, לחצו על הכפתור ונשלח אותו',
    )
    await visible('Sent with your “I followed” button.')
    await nudge.click()
    await field('Nudge them if they don’t open the link: text').fill('')
    await needsFix('Messages')
    await field('Nudge them if they don’t open the link: text').fill('The guide is waiting 👇')
    // Without the opening message nobody taps, so a nudge can't be sent.
    await toStep('Trigger')
    await page.getByLabel(/^Channel/).selectOption('facebook')
    await toStep('Messages')
    await page.getByRole('switch', { name: 'Opening message' }).click()
    assert.ok(await nudge.isDisabled())
    await visible('Turn on the opening message: their tap is what lets us message them again.')
    await page.getByRole('switch', { name: 'Opening message' }).click()
    assert.equal(await nudge.getAttribute('aria-checked'), 'true', 'the nudge comes back')
    await toStep('Trigger')
    await page.getByLabel(/^Channel/).selectOption('instagram')
    await click('Choose Hidden spring')
    // Only Instagram shows who follows you: on Facebook the follow step steps aside, and
    // comes back with Instagram.
    await page.getByLabel(/^Channel/).selectOption('facebook')
    await toStep('Messages')
    assert.ok(!(await page.getByRole('switch', { name: 'Opening message' }).isDisabled()))
    assert.equal(await page.getByRole('switch', { name: 'Ask to follow first' }).count(), 0)
    await toStep('Trigger')
    await page.getByLabel(/^Channel/).selectOption('instagram')
    await click('Choose Hidden spring')
    await toStep('Messages')
    const gate = page.getByRole('switch', { name: 'Ask to follow first' })
    assert.equal(await gate.getAttribute('aria-checked'), 'true')
    // The preview: tap through as someone who doesn't follow, then does.
    await field('Test input').fill('guide please')
    const card = (name) => page.locator('.msgCard button:enabled', { hasText: name })
    await card('Send me the guide').click()
    await card('I followed').click()
    await visible('Not yet! Follow and tap again')
    await btn('Following').click()
    await card('I followed').click()
    await page.locator('.msgCard a', { hasText: 'Guide' }).waitFor()
    // Someone who already follows gets the link right after the opening.
    await click('Start over')
    await card('Send me the guide').click()
    await page.locator('.msgCard a', { hasText: 'Guide' }).waitFor()
    assert.equal(await page.locator('.msgCard', { hasText: 'Follow @ela.maayan' }).count(), 0)
    await click('Start over')
    await btn('Not following').click()
    await card('Send me the guide').click()
    await card('I followed').click()
    await btn('Following').click()
    await card('I followed').click()
    await page.locator('.msgCard a', { hasText: 'Guide' }).waitFor()
    // Skip ahead: the reminder goes to someone who still doesn't follow; once they follow,
    // the link goes instead. A click skips the nudge.
    await click('Start over')
    await btn('Not following').click()
    await card('Send me the guide').click()
    await click('Skip ahead 3 h → reminder')
    await visible('3 h later')
    await page.locator('.msgCard', { hasText: 'עדיין רוצים את הקישור' }).waitFor()
    await visible('No follow-up waiting')
    await btn('Following').click()
    await card('I followed').click()
    await click('Skip ahead 1 h → nudge')
    await page.locator('.msgCard', { hasText: 'The guide is waiting' }).waitFor()
    await click('Start over')
    await card('Send me the guide').click()
    // Open the link without leaving for it: the preview counts the click.
    const link = page.locator('.msgCard a', { hasText: 'Guide' })
    await link.evaluate((a) => a.addEventListener('click', (e) => e.preventDefault(), { once: true }))
    await link.click()
    await visible('Clicked')
    await click('Skip ahead 1 h → nudge')
    await visible('Nudge skipped: they clicked the link')
    if (process.env.SCREENSHOTS) {
      // Let the last bubble finish its entrance.
      await page.waitForTimeout(300)
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        await page.screenshot({
          path: process.env.SCREENSHOTS + '/editor-' + width + '.png',
          fullPage: true,
        })
      }
      await page.setViewportSize({ width: 1280, height: 900 })
    }
    await click('Next: Go live →')
    // Reply publicly too: four defaults, more versions on demand, each one removable.
    await page.getByRole('switch', { name: 'Reply publicly too' }).click()
    await page.getByRole('button', { name: 'Remove public reply 4' }).click()
    await page.getByRole('button', { name: 'Remove public reply 3' }).click()
    await click('+ Add a version')
    await page.getByRole('textbox', { name: 'Public reply 3' }).fill('Sent it to your DMs')
    // Every version blank: nothing to post, so it can't be saved until one is written or it's off.
    for (const n of [1, 2, 3]) await page.getByRole('textbox', { name: 'Public reply ' + n }).fill(' ')
    assert.ok(await btn('Save').isDisabled(), 'no public reply written')
    await page.getByRole('textbox', { name: 'Public reply 2' }).fill('בדקו את ההודעות 🙂')
    await page.getByRole('textbox', { name: 'Public reply 3' }).fill('Sent it to your DMs')
    await page.getByRole('button', { name: 'Remove public reply 1' }).click()
    await click('Start over')
    await card('Send me the guide').waitFor()
    await visible('Public reply under the comment')
    await click('Save')
    const toggle = page.getByRole('switch', { name: 'Enable Spring guide' })
    await toggle.click()
    await settle()
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    const rule = (await (await request('workspace')).json()).rules.find((r) => r.name === 'Spring guide')
    assert.deepEqual(rule.steps, {
      open: { text: 'Tap below for the guide', button: 'Send me the guide' },
      gate: {
        text: 'Follow @ela.maayan, then tap',
        button: 'I followed',
        again: 'Not yet! Follow and tap again',
        remind: { text: 'עדיין רוצים את הקישור? עקבו אחרינו, לחצו על הכפתור ונשלח אותו', after: 180 },
      },
      final: {
        links: [{ label: 'Guide', url: 'https://example.com/guide' }],
        nudge: { text: 'The guide is waiting 👇', after: 60 },
      },
    })
    assert.deepEqual(rule.public_replies, ['בדקו את ההודעות 🙂', 'Sent it to your DMs'])
    // Live: the comment gets the opening; taps go through the follow check.
    await sql`update mychats.rules set updated=now()-interval '1 minute' where id=${rule.id}`
    await event('instagram', {
      object: 'instagram',
      entry: [
        {
          id: '11',
          time: Date.now(),
          changes: [
            {
              field: 'comments',
              value: {
                id: 'c-guide',
                from: { id: '77', username: 'noa.hikes' },
                media: { id: '25' },
                text: 'guide',
              },
            },
          ],
        },
      ],
    })
    assert.equal(seen.sends.at(-1).message.attachment.payload.buttons[0].payload, 'mc:open:' + rule.id)
    const tap = (mid, title, payload) =>
      event('instagram', {
        object: 'instagram',
        entry: [
          {
            id: '11',
            messaging: [
              {
                sender: { id: '77' },
                recipient: { id: '11' },
                timestamp: Date.now(),
                postback: { mid, title, payload },
              },
            ],
          },
        ],
      })
    await tap('pb-1', 'Send me the guide', 'mc:open:' + rule.id)
    assert.equal(seen.sends.at(-1).message.attachment.payload.text, 'Follow @ela.maayan, then tap')
    seen.following = true
    await tap('pb-2', 'I followed', 'mc:followed:' + rule.id)
    // The link button goes through our click redirect.
    const [guide, ...more] = seen.sends.at(-1).message.attachment.payload.buttons
    assert.equal(more.length, 0)
    assert.equal(guide.title, 'Guide')
    assert.match(guide.url, /\/functions\/v1\/mychats\/l\/[0-9A-Za-z]{8}$/)
    // The nudge waits an hour; they open the link through the redirect.
    const [queued] = await sql`select step,extract(epoch from next_attempt-now())::int as wait
      from mychats.events where kind='followup' and rule_id=${rule.id} and status='queued'`
    assert.equal(queued.step, 'nudge')
    assert.ok(queued.wait > 3500 && queued.wait <= 3600)
    const code = guide.url.split('/l/')[1]
    const opened = await handler(new Request('https://test.invalid/mychats/l/' + code))
    assert.equal(opened.status, 302)
    // Activity and the Inbox show the person's path.
    await click('Refresh')
    await click('Activity')
    await visible('noa.hikes · Tapped “I followed”')
    await visible('Link sent · Clicked · Spring guide')
    await visible('Follow message · Spring guide')
    await click('Inbox')
    await click('Everyone')
    await page.locator('.contacts button').filter({ hasText: 'noa.hikes' }).first().click()
    await page.locator('.bubbleButton', { hasText: 'Send me the guide' }).first().waitFor()
    await visible('Tapped “Send me the guide”')
    // The public reply went under the comment, from the saved versions, and only once.
    assert.equal(seen.publicReplies.length, 2)
    assert.ok(rule.public_replies.includes(seen.publicReplies.at(-1)))
    // Stats: the row's three numbers, then the step-by-step panel.
    await click('Automations')
    const row = page.locator('.ruleRow').filter({ hasText: 'Spring guide' })
    await row.getByText('1 comment, 1 DM, 1 click').waitFor()
    // An automation that never ran says so, rather than an empty box.
    await page
      .locator('.ruleRow')
      .filter({ hasText: 'TikTok map' })
      .getByText('No messages in 30 days')
      .waitFor()
    if (process.env.SCREENSHOTS)
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        await page.screenshot({ path: process.env.SCREENSHOTS + '/stats-list-' + width + '.png' })
      }
    await row.locator('.autoOpen').click()
    assert.deepEqual(await page.locator('.autoBars dd').allTextContents(), ['1', '1', '1'])
    await click('All stats')
    await visible('Step by step')
    if (process.env.SCREENSHOTS)
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(400)
        await page.screenshot({ path: process.env.SCREENSHOTS + '/stats-panel-' + width + '.png' })
      }
    await page.setViewportSize({ width: 1280, height: 900 })
    const funnel = page.locator('.funnel li')
    assert.deepEqual(await funnel.locator('.funnelHead > span:first-child').allTextContents(), [
      'Commentedmatched the words',
      'Got the DMfirst message sent',
      'Tapped a buttonon the opening message',
      'Got the replyafter the follow check',
      'Clicked a linkat least once',
    ])
    assert.deepEqual(await funnel.locator('.funnelNum').allTextContents(), [
      '1',
      '1100%',
      '1100%',
      '1100%',
      '1100%',
    ])
    await page.getByRole('button', { name: '7 days' }).click()
    assert.equal(await page.getByRole('button', { name: '7 days' }).getAttribute('aria-pressed'), 'true')
    await visible('Step by step')
    await page.keyboard.press('Escape')
  })
  await t.test(
    'Choices: three buttons, each with its own reply, built, saved and tapped live',
    async () => {
      await click('Automations')
      await click('New automation')
      await click('Start from scratch')
      await field('Automation name').fill('Trail kit')
      await page.getByLabel(/^Channel/).selectOption('instagram')
      await click('Choose Hidden spring')
      await field('Keywords').fill('מסלול')
      await click('Next: Messages →')
      await page.getByRole('switch', { name: 'Opening message' }).click()
      await field('Opening message text').fill('היי! מה לשלוח לך? 👇')
      await field('Opening button').fill('מפת המסלול')
      await page.getByLabel(/^Private reply/).fill('הנה המפה של המסלול 👇')
      await click('+ Add a link button')
      await field('Button 1 label').fill('למפה')
      await field('Button 1 link').fill('https://example.com/map')
      // Choices: on, a second button appears; up to three.
      const choice = page.getByRole('switch', { name: 'Give them a choice' })
      await choice.click()
      await field('Button 2 on the opening message').fill('רשימת ציוד')
      await field('Reply to button 2').fill('זה מה שכדאי לקחת 🎒')
      await page
        .locator('.choice', { hasText: 'רשימת ציוד' })
        .getByRole('button', { name: '+ Add a link button' })
        .click()
      await field('Reply 2 button 1 label').fill('לרשימה')
      await field('Reply 2 button 1 link').fill('https://example.com/gear')
      await click('+ Add button')
      await visible('Instagram allows 3 buttons on a message.')
      // The same words twice: a typed reply couldn't tell them apart.
      await field('Button 3 on the opening message').fill('מפת המסלול!')
      await field('Reply to button 3').fill('חונים בחניון הכחול')
      await visible('Give each button different words.')
      await needsFix('Messages')
      // On the last step Save stays off, and "Show me" goes back to the button.
      await click('Next: Go live →')
      assert.ok(await btn('Save').isDisabled())
      await click('Show the problem')
      assert.equal(await steps().filter({ hasText: 'Messages' }).getAttribute('aria-current'), 'step')
      assert.equal(
        await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
        'Opening button',
      )
      await field('Button 3 on the opening message').fill('איפה חונים')
      // Remove the middle one, then add it back: it takes the free id.
      await page.getByRole('button', { name: 'Remove button “רשימת ציוד”' }).click()
      assert.equal(await page.locator('.choice').count(), 2)
      await click('+ Add button')
      await field('Button 3 on the opening message').fill('רשימת ציוד')
      await field('Reply to button 3').fill('זה מה שכדאי לקחת 🎒')
      await page
        .locator('.choice', { hasText: 'רשימת ציוד' })
        .getByRole('button', { name: '+ Add a link button' })
        .click()
      await field('Reply 3 button 1 label').fill('לרשימה')
      await field('Reply 3 button 1 link').fill('https://example.com/gear')
      // The preview: each button its own reply, once.
      await field('Test input').fill('מסלול?')
      const card = (name) => page.locator('.msgCard button:enabled', { hasText: name })
      await card('רשימת ציוד').click()
      await page.locator('.msgCard', { hasText: 'זה מה שכדאי לקחת' }).waitFor()
      await card('איפה חונים').click()
      await page.locator('.msgCard', { hasText: 'חונים בחניון הכחול' }).waitFor()
      assert.equal(await card('רשימת ציוד').count(), 0, 'an answered button is done')
      // Switching choices off keeps them: on again, they are back.
      await choice.click()
      assert.equal(await page.locator('.choice').count(), 0)
      await choice.click()
      assert.equal(await field('Button 2 on the opening message').inputValue(), 'איפה חונים')
      if (process.env.SCREENSHOTS) {
        await page.waitForTimeout(300)
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 900 })
          await page.screenshot({
            path: process.env.SCREENSHOTS + '/choices-' + width + '.png',
            fullPage: true,
          })
        }
        await page.setViewportSize({ width: 1280, height: 900 })
      }
      // Back and Next walk the steps; Save from the last one opens a step with a missing field.
      await click('← Trigger')
      await btn('Remove מסלול').click()
      await field('Keywords').fill(' , ,')
      await click('Next: Messages →')
      await click('Next: Go live →')
      await click('Save')
      assert.equal(await steps().filter({ hasText: 'Trigger' }).getAttribute('aria-current'), 'step')
      assert.equal(
        await page.evaluate(() => document.activeElement.labels?.[0]?.textContent),
        'Keywords',
      )
      await field('Keywords').fill('מסלול')
      await toLast()
      await visible('3 replies')
      await click('Save')
      await settle()
      const toggle = page.getByRole('switch', { name: 'Enable Trail kit' })
      await toggle.click()
      await settle()
      const rule = (await (await request('workspace')).json()).rules.find((r) => r.name === 'Trail kit')
      assert.deepEqual(rule.steps.open, {
        text: 'היי! מה לשלוח לך? 👇',
        button: 'מפת המסלול',
        more: [
          { id: 2, button: 'איפה חונים', reply: 'חונים בחניון הכחול', links: [] },
          {
            id: 3,
            button: 'רשימת ציוד',
            reply: 'זה מה שכדאי לקחת 🎒',
            links: [{ label: 'לרשימה', url: 'https://example.com/gear' }],
          },
        ],
        // Ids are never reused: the gear list removed as 1 came back as 3.
        last: 3,
      })
      // Live: the opening carries three buttons; the gear button gets the gear list.
      await sql`update mychats.rules set updated=now()-interval '1 minute' where id=${rule.id}`
      await event('instagram', {
        object: 'instagram',
        entry: [
          {
            id: '11',
            time: Date.now(),
            changes: [
              {
                field: 'comments',
                value: {
                  id: 'c-trail',
                  from: { id: '78', username: 'dana.walks' },
                  media: { id: '25' },
                  text: 'מסלול',
                },
              },
            ],
          },
        ],
      })
      const opening = seen.sends.at(-1).message.attachment.payload
      assert.deepEqual(
        opening.buttons.map((b) => [b.title, b.payload]),
        [
          ['מפת המסלול', 'mc:open:' + rule.id],
          ['איפה חונים', 'mc:open:' + rule.id + ':2'],
          ['רשימת ציוד', 'mc:open:' + rule.id + ':3'],
        ],
      )
      await event('instagram', {
        object: 'instagram',
        entry: [
          {
            id: '11',
            messaging: [
              {
                sender: { id: '78' },
                recipient: { id: '11' },
                timestamp: Date.now(),
                postback: { mid: 'pb-gear', title: 'רשימת ציוד', payload: 'mc:open:' + rule.id + ':3' },
              },
            ],
          },
        ],
      })
      const gear = seen.sends.at(-1).message.attachment.payload
      assert.equal(gear.text, 'זה מה שכדאי לקחת 🎒')
      assert.deepEqual(
        gear.buttons.map((b) => b.title),
        ['לרשימה'],
      )
    },
  )
  await t.test('Templates: start from one, then copy one of yours', async () => {
    await click('Automations')
    await click('New automation')
    const pickCard = (name) => page.locator('.tplCard, .tplMine', { hasText: name }).first()
    await pickCard('Followers get the link').click()
    // The preview is the editor's own: the template's opening message and its button.
    await visible('היי, לשלוח לכם את הקישור?')
    if (process.env.SCREENSHOTS) {
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(200)
        await page.screenshot({ path: process.env.SCREENSHOTS + '/templates-' + width + '.png' })
      }
      await page.setViewportSize({ width: 1280, height: 900 })
    }
    await click('Use this template')
    assert.equal(await field('Automation name').inputValue(), 'Followers get the link')
    await visible('Started from the “Followers get the link” template.')
    // Only the owner's own things are left: the words to catch and the link.
    // Nothing is called a mistake before they had a chance to fill it in.
    assert.equal(await page.locator('.stepDot').count(), 0)
    assert.equal(await page.locator('.stepFoot .error').count(), 0)
    await toLast()
    await needsFix('Trigger')
    await needsFix('Messages')
    // No post was chosen for them: "Show me" leads to the choice.
    await visible('Choose a post, or all posts.')
    assert.ok(await btn('Go live').isDisabled())
    await click('Show the problem')
    await field('Post or Reel').selectOption('')
    await field('Keywords').fill('קישור')
    await click('Next: Messages →')
    // The https:// is added for them.
    await field('Button 1 link').fill('example.com/k')
    await toLast()
    await click('Save')
    await settle()
    const rules = async () => (await (await request('workspace')).json()).rules
    const made = (await rules()).find((r) => r.name === 'Followers get the link')
    assert.equal(made.enabled, false)
    assert.deepEqual(made.keywords, ['קישור'])
    assert.deepEqual(made.steps.final.links, [{ label: 'לקישור', url: 'https://example.com/k' }])
    assert.equal(made.steps.gate.remind.after, 60)
    assert.equal(made.steps.open.button, 'כן, שלחו לי')
    // A copy keeps every message and link, and leaves the words empty.
    await click('New automation')
    await pickCard('Followers get the link').waitFor()
    await page.locator('.tplMine', { hasText: 'Followers get the link' }).click()
    await click('Copy this automation')
    assert.equal(await field('Automation name').inputValue(), 'Copy of Followers get the link')
    await field('Post or Reel').selectOption('')
    await field('Keywords').fill('עותק')
    await toLast()
    await click('Save')
    await settle()
    const copy = (await rules()).find((r) => r.name === 'Copy of Followers get the link')
    assert.deepEqual(copy.keywords, ['עותק'])
    assert.deepEqual(copy.steps, made.steps)
    assert.equal(copy.enabled, false)
  })
  await t.test('Saved replies: save one, reuse it in a public reply and a message', async () => {
    const sheet = page.getByRole('dialog', { name: 'Saved replies', exact: true })
    const pick = (text) => sheet.locator('.savedPick', { hasText: text })
    const shot = async (name) => {
      if (!process.env.SCREENSHOTS) return
      for (const width of [360, 1280]) {
        await page.setViewportSize({ width, height: 780 })
        await page.waitForTimeout(150)
        await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}-${width}.png` })
      }
      await page.setViewportSize({ width: 1280, height: 900 })
    }
    const long = 'היי, תודה שכתבת לנו 💙\n' + 'מוצאים כאן מעיינות, תצפיות ומסלולים. '.repeat(9).trim()
    await sql`insert into mychats.saved_replies(body) values(${long}), ('DM us “{word}”')`
    await click('Automations')
    await click('New automation')
    await click('Start from scratch')
    await field('Automation name').fill('Saved test')
    await toLast()
    await page.getByRole('switch', { name: 'Reply publicly too' }).click()
    await page.getByRole('button', { name: 'Remove public reply 4' }).click()
    await page.getByRole('button', { name: 'Remove public reply 3' }).click()
    await page.getByRole('textbox', { name: 'Public reply 2' }).fill('יאללה, שלחנו 🙌')
    await btn('Saved replies').click()
    // What the box says is offered to save; one that can't fit is there, but not to pick.
    await sheet.getByRole('button', { name: 'Save the 2 new replies you wrote' }).click()
    await pick('יאללה, שלחנו 🙌').waitFor()
    // The save button is gone: the focus stays in the list, so the keys never reach the editor.
    const inside = () => page.evaluate(() => !!document.activeElement.closest('.savedSheet'))
    assert.ok(await inside())
    await page.keyboard.press('Tab')
    assert.ok(await inside())
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'detached' })
    assert.ok(await field('Public reply 2').isVisible(), 'the editor stays open')
    await btn('Saved replies').click()
    await pick('יאללה, שלחנו 🙌').waitFor()
    assert.ok(await pick('DM us').isDisabled(), '{word} is only for catch up on everything')
    assert.equal(await pick('יאללה, שלחנו 🙌').getAttribute('aria-pressed'), 'true')
    assert.ok(await pick('תודה שכתבת לנו').isDisabled())
    await sheet.getByRole('heading', { name: 'From your automations' }).waitFor()
    const other = sheet.locator('section .savedPick:enabled').first()
    const text = await other.locator('.savedText').textContent()
    await other.click()
    await shot('saved-public')
    // Tapping again takes it out; Escape closes the list, not the editor.
    await pick('יאללה, שלחנו 🙌').click()
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'detached' })
    assert.equal(await field('Public reply 2').inputValue(), text)
    assert.equal(await field('Public reply 3').count(), 0)
    // The message: picking fills it and closes; what was there comes back with Undo.
    await steps().filter({ hasText: 'Messages' }).click()
    await field('Private reply').fill('טיוטה שלי')
    await btn('Saved replies').click()
    await pick('תודה שכתבת לנו').waitFor()
    await shot('saved-message')
    await pick('תודה שכתבת לנו').click()
    await sheet.waitFor({ state: 'detached' })
    assert.equal(await field('Private reply').inputValue(), long)
    await btn('Undo').click()
    assert.equal(await field('Private reply').inputValue(), 'טיוטה שלי')
    assert.ok(await btn('Saved replies').evaluate((b) => b === document.activeElement))
    // Two picks in a row, the second one twice: Undo still brings back what they wrote.
    for (const text of ['תודה שכתבת לנו', 'יאללה, שלחנו 🙌', 'יאללה, שלחנו 🙌']) {
      await btn('Saved replies').click()
      await pick(text).click()
      await sheet.waitFor({ state: 'detached' })
    }
    await btn('Undo').click()
    assert.equal(await field('Private reply').inputValue(), 'טיוטה שלי')
    // Edit, delete, bring back.
    await btn('Saved replies').click()
    await sheet.getByRole('button', { name: 'Edit: יאללה, שלחנו 🙌' }).click()
    await sheet.getByLabel('Edit saved reply').fill('יאללה, בפרטי 🙌')
    await shot('saved-edit')
    // Dragging a selection out of the sheet is not a click outside: the edit stays.
    const area = await sheet.getByLabel('Edit saved reply').boundingBox()
    await page.mouse.move(area.x + area.width / 2, area.y + 10)
    await page.mouse.down()
    await page.mouse.move(5, 5, { steps: 4 })
    await page.mouse.up()
    assert.equal(await sheet.getByLabel('Edit saved reply').inputValue(), 'יאללה, בפרטי 🙌')
    // Too long for the server: said here, not after a failed save.
    await sheet.getByLabel('Edit saved reply').fill('א'.repeat(501))
    await sheet.getByText('Too long to save.').waitFor()
    assert.ok(await sheet.getByRole('button', { name: 'Save', exact: true }).isDisabled())
    await sheet.getByLabel('Edit saved reply').fill('יאללה, בפרטי 🙌')
    // The list holds the page still by itself, without the editor's own lock.
    const alone = await page.evaluate(() => {
      const was = document.body.style.overflow
      document.body.style.overflow = ''
      const now = getComputedStyle(document.body).overflow
      document.body.style.overflow = was
      return now
    })
    assert.equal(alone, 'hidden')
    await sheet.getByRole('button', { name: 'Save', exact: true }).click()
    await sheet.getByRole('button', { name: 'Edit: יאללה, בפרטי 🙌' }).click()
    await sheet.getByRole('button', { name: 'Delete', exact: true }).click()
    await sheet.getByText('Saved reply deleted.').waitFor()
    assert.equal(await pick('יאללה, בפרטי 🙌').count(), 0)
    await sheet.getByRole('button', { name: 'Undo', exact: true }).click()
    await pick('יאללה, בפרטי 🙌').waitFor()
    // Leaving while a save is on its way waits for the answer, so a refusal is seen.
    await sql`insert into mychats.saved_replies(body) values('כבר קיים')`
    await sheet.getByRole('button', { name: 'Edit: יאללה, בפרטי 🙌' }).click()
    await sheet.getByLabel('Edit saved reply').fill('כבר קיים')
    await sheet.getByRole('button', { name: 'Save', exact: true }).evaluate((b) => {
      b.click()
      b.closest('dialog').querySelector('[aria-label="Close"]').click()
    })
    await sheet.getByText('You already saved a reply with this text.').waitFor()
    assert.equal(await sheet.getByLabel('Edit saved reply').inputValue(), 'כבר קיים')
    // Saying no keeps the edit, however many times Escape is pressed.
    await page.evaluate(() => {
      window.asked = 0
      window.realConfirm = window.confirm
      window.confirm = () => (window.asked++, false)
    })
    for (let i = 0; i < 4; i++) await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => window.asked), 4)
    assert.equal(await sheet.getByLabel('Edit saved reply').inputValue(), 'כבר קיים')
    await page.evaluate(() => (window.confirm = window.realConfirm))
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click()
    // Leaving an unsaved edit asks first (the suite says yes).
    await sheet.getByRole('button', { name: 'Edit: יאללה, בפרטי 🙌' }).click()
    await sheet.getByLabel('Edit saved reply').fill('לא נשמר')
    const asked = page.waitForEvent('dialog')
    await page.keyboard.press('Escape')
    assert.match((await asked).message(), /Discard your edit/)
    await sheet.waitFor({ state: 'detached' })
    await click('Close')
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.body).overflow), 'hidden')
  })
  await t.test('Recovery on several posts: check in the background, review, send', async () => {
    const { advance } = await import('../../supabase/functions/mychats/batches.ts')
    const shot = async (name) => {
      if (!process.env.SCREENSHOTS) return
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        await page.screenshot({
          path: `${process.env.SCREENSHOTS}/${name}-${width}.png`,
          fullPage: true,
        })
      }
      await page.setViewportSize({ width: 1280, height: 900 })
    }
    // Post 26 has its own automation; post 27 has none, so it is left out.
    const others = await sql`update mychats.rules set enabled=false where enabled and channel='instagram'
      and trigger='comment' and media='' returning id`
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,media)
      values('instagram','11','Spring guide 26','comment','{מדריך}','{}','phrase','Here is the guide',1,true,'26')`
    await click('Recovery')
    const post = (name) => page.locator('.recPost').filter({ hasText: name })
    await post('עין חרדלית').click()
    await post('Behind the scenes').click()
    await shot('rec-choose')
    const sent = seen.sends.length
    await click('Check 2 posts')
    await visible('Nothing is sent. You can close the app.')
    // Leave: the line on top of every page shows it.
    await click('Automations')
    await page
      .locator('.runLine')
      .getByText(/Check(ing|ed) 2 posts/)
      .waitFor()
    for (let i = 0; i < 10; i++) {
      await advance()
      const left = await sql`select id from mychats.batches where media in ('26','27')
        and status in ('waiting','scanning','checking')`
      if (!left.length) break
    }
    await click('Refresh')
    await visible('See who never got an answer')
    await page.locator('.runLine').click()
    await settle()
    await visible('Open each one to check its messages')
    await shot('rec-posts')
    await page.locator('.recRow').filter({ hasText: 'עין חרדלית' }).click()
    await visible('1 person never got an answer')
    await visible('Here is the guide')
    await visible('1 person wrote something else')
    await visible('Anyone who comments “')
    await page.getByRole('switch', { name: 'Answer new comments too' }).click()
    await visible('Only the people you missed get a message.')
    await visible('Your automation on this post turns off when you send.')
    await shot('rec-post')
    await click('Looks good')
    // Post 27 has no DM: it is left out, and says so.
    await visible('1 post has no DM yet and won’t be sent')
    assert.equal(seen.sends.length, sent, 'nothing is sent before Send')
    await click('Send to 1 person')
    await advance()
    await click('Refresh')
    assert.equal(seen.sends.length, sent + 1)
    assert.equal(seen.sends.at(-1).recipient.comment_id, '261')
    await visible('Sent')
    const [guide] = await sql`select enabled from mychats.rules where media='26'`
    assert.equal(guide.enabled, false, 'turned off with the send')
    await click('Done')
    await click('Automations')
    assert.equal(await page.locator('.runLine').count(), 0, 'a closed run is not shown again')
    await sql`update mychats.rules set enabled=true where id = any(${others.map((r) => r.id)}::uuid[])`
    await sql`update mychats.rules set enabled=false where media='26'`
  })
  await t.test('Sign-in lasts until sign-out, across tabs and expired tokens', async () => {
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('mychats.session')))
    assert.match((await stored()).refresh, /^browser-refresh-/)
    // A new tab opens signed in.
    const tab = await page.context().newPage()
    await tab.goto(origin)
    await tab.getByRole('button', { name: 'Channels', exact: true }).waitFor()
    await tab.close()
    // An expired access token is renewed silently; the operator stays on the page.
    const before = seen.refreshes
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('mychats.session'))
      localStorage.setItem('mychats.session', JSON.stringify({ ...s, access: 'expired.e30.x' }))
    })
    // Reopening the app after the access token expired loads the workspace at once,
    // not the sign-in form and not only at the next background poll.
    await page.reload()
    await btn('Channels').waitFor({ timeout: 5000 })
    assert.equal(await btn('Sign in').count(), 0)
    assert.equal(seen.refreshes, before + 1)
    assert.notEqual((await stored()).access, 'expired.e30.x')
    // A refresh token that no longer works signs out cleanly.
    await page.evaluate(() => {
      localStorage.setItem(
        'mychats.session',
        JSON.stringify({ access: 'expired.e30.x', refresh: 'revoked', id: 'signin-1' }),
      )
    })
    await btn('Refresh').click()
    await btn('Sign in').waitFor()
    assert.equal(await page.evaluate(() => localStorage.getItem('mychats.session')), null)
    await credentials()
    await click('Sign in')
    await btn('Channels').waitFor()
  })
  await t.test('Disconnect warning on every page, reply window in Channels', async () => {
    const [{ expires }] = await sql`select expires from mychats.channels where channel='instagram'`
    await sql`update mychats.channels set expires=now()+interval '3 days 2 hours' where channel='instagram'`
    await btn('Refresh').click()
    await settle()
    const warning = page.getByRole('status').filter({ hasText: 'Instagram disconnects in 3 days.' })
    await warning.waitFor()
    await click('Inbox')
    await warning.waitFor()
    await sql`update mychats.channels set expires=now()-interval '1 hour' where channel='instagram'`
    await btn('Refresh').click()
    await settle()
    await page.getByRole('alert').filter({ hasText: 'Instagram is disconnected' }).waitFor()
    await sql`update mychats.channels set expires=${expires} where channel='instagram'`
    await btn('Refresh').click()
    await settle()
    assert.equal(await page.locator('.expiry').count(), 0)
    // The reply window: 24 hours by default, saved from Channels.
    await click('Channels')
    const select = page.getByLabel('Answer late comments and messages for up to')
    assert.equal(await select.inputValue(), '24')
    await select.selectOption({ label: '3 days' })
    await visible('Reply window saved.')
    const [saved] = await sql`select extract(epoch from reply_window)/3600 as h from mychats.settings`
    assert.equal(+saved.h, 72)
    assert.equal(await select.inputValue(), '72')
    await select.selectOption({ label: '24 hours' })
    await settle()
  })
  await t.test('Comment-only: a public reply without a DM, from the editor to the post', async () => {
    const shot = async (name) => {
      if (!process.env.SCREENSHOTS) return
      for (const width of [360, 1280]) {
        await page.setViewportSize({ width, height: 860 })
        await page.waitForTimeout(250)
        await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}-${width}.png` })
      }
      await page.setViewportSize({ width: 1280, height: 900 })
    }
    const kind = (name) => page.getByRole('radio', { name })
    await click('Automations')
    await click('New automation')
    await click('Start from scratch')
    await field('Automation name').fill('Thanks everyone')
    await page.getByLabel('Post or Reel', { exact: true }).selectOption('25')
    await page.getByRole('combobox', { name: 'Reply to' }).selectOption('any')
    await click('Next: Messages →')
    await page.locator('.msgField textarea').first().fill('A message I started')
    await kind('Only a public reply').check()
    assert.equal(await page.locator('.msgField').count(), 0, 'the DM parts are gone')
    // Its own versions: none of them says "we sent you a DM".
    assert.equal(await field('Public reply 1').inputValue(), 'תודה שכתבת לנו 💙')
    await visible('No DM is sent')
    await shot('comment-only-reply')
    // Switching back and forth keeps both.
    await field('Public reply 1').fill('תודה רבה 💙')
    await kind('A DM').check()
    assert.equal(await page.locator('.msgField textarea').first().inputValue(), 'A message I started')
    await kind('Only a public reply').check()
    assert.equal(await field('Public reply 1').inputValue(), 'תודה רבה 💙')
    // Every version blank blocks saving, and "Show me" leads to it.
    for (const n of [1, 2, 3]) await field('Public reply ' + n).fill(' ')
    await toLast()
    assert.ok(await btn('Save').isDisabled())
    await btn('Show the problem').click()
    assert.ok(await field('Public reply 1').isVisible())
    await field('Public reply 1').fill('תודה רבה 💙')
    await click('Next: Go live →')
    await visible('1 version')
    assert.equal(await page.getByRole('switch', { name: 'Reply publicly too' }).count(), 0)
    await shot('comment-only-live')
    await click('Save')
    const saved = async () =>
      (await (await request('workspace')).json()).rules.find((r) => r.name === 'Thanks everyone')
    const rule = await saved()
    assert.equal(rule.reply, '')
    assert.equal(rule.steps, null)
    assert.deepEqual(rule.public_replies, ['תודה רבה 💙'])
    await page.getByRole('switch', { name: 'Enable Thanks everyone' }).click()
    await settle()
    await sql`update mychats.rules set updated=now()-interval '1 minute' where id=${rule.id}`
    const [sends, publics] = [seen.sends.length, seen.publicReplies.length]
    await event('instagram', {
      object: 'instagram',
      entry: [
        {
          id: '11',
          time: Date.now(),
          changes: [
            {
              field: 'comments',
              value: {
                id: 'c-thanks',
                from: { id: '88', username: 'dana.k' },
                media: { id: '25' },
                text: 'איזה יופי',
              },
            },
          ],
        },
      ],
    })
    assert.equal(seen.sends.length, sends, 'no DM')
    assert.equal(seen.publicReplies.length, publics + 1)
    assert.equal(seen.publicReplies.at(-1), 'תודה רבה 💙')
    // The list and the panel count replies, not DMs.
    await page.reload()
    await click('Automations')
    const row = page.locator('.ruleRow').filter({ hasText: 'Thanks everyone' })
    await row.getByText('1 comment, 1 reply').waitFor()
    await shot('comment-only-list')
    await row.locator('.autoOpen').click()
    assert.deepEqual(await page.locator('.autoBars dt').allTextContents(), ['Commented', 'Got a reply'])
    await click('All stats')
    await visible('to their comment')
    await shot('comment-only-stats')
    await click('Close')
    // Reopened, it is still a public reply only.
    await row.getByRole('button', { name: 'Edit' }).click()
    await steps().nth(1).click()
    assert.ok(await kind('Only a public reply').isChecked())
    await click('Close')
  })
  await t.test(
    'Reply to other comments too: same automation, own versions, shown in the preview',
    async () => {
      const shot = async (name) => {
        if (!process.env.SCREENSHOTS) return
        for (const width of [360, 1280]) {
          await page.setViewportSize({ width, height: 860 })
          await page.waitForTimeout(250)
          await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}-${width}.png` })
        }
        await page.setViewportSize({ width: 1280, height: 900 })
      }
      await click('Automations')
      await click('New automation')
      await click('Start from scratch')
      await field('Automation name').fill('Sea to sea')
      await page.getByLabel('Post or Reel', { exact: true }).selectOption('25')
      await page.getByRole('textbox', { name: 'Keywords' }).fill('אל המעיין')
      await page.keyboard.press('Enter')
      await click('Next: Messages →')
      await page.locator('.msgField textarea').first().fill('הנה המסלול')
      await click('Next: Go live →')
      const other = page.getByRole('switch', { name: 'Reply to other comments too' })
      assert.equal(await other.getAttribute('aria-checked'), 'false', 'off unless chosen')
      await other.click()
      assert.equal(await field('Reply to other comments 1').inputValue(), 'תודה רבה 💙')
      await visible('A question: left for you')
      await other.scrollIntoViewIfNeeded()
      await shot('other-comments')
      for (const n of [1, 2, 3]) await field('Reply to other comments ' + n).fill(' ')
      assert.ok(await btn('Save').isDisabled())
      await btn('Show the problem').click()
      assert.equal(
        await page.evaluate(() => document.activeElement.ariaLabel),
        'Reply to other comments 1',
      )
      await field('Reply to other comments 1').fill('תודה 💙')
      // Try one: with the word it is the DM, without it the public reply.
      await field('Test input').fill('מלכים')
      await visible('Public reply only, no DM')
      await field('Test input').fill('')
      // Every comment gets the DM: there are no others.
      await btn('Edit trigger').click()
      await page.getByRole('combobox', { name: 'Reply to' }).selectOption('any')
      await steps().nth(2).click()
      assert.equal(await other.count(), 0)
      await steps().nth(0).click()
      await page.getByRole('combobox', { name: 'Reply to' }).selectOption('phrase')
      await steps().nth(2).click()
      assert.equal(await field('Reply to other comments 1').inputValue(), 'תודה 💙', 'kept')
      await btn('Edit other comments').click()
      assert.ok(await other.isVisible())
      await click('Save')
      await settle()
      const rule = (await (await request('workspace')).json()).rules.find((r) => r.name === 'Sea to sea')
      assert.deepEqual(rule.other_replies, ['תודה 💙'])
      const row = page.locator('.ruleRow').filter({ hasText: 'Sea to sea' })
      await row.getByRole('button', { name: 'Edit' }).click()
      assert.equal(await other.getAttribute('aria-checked'), 'true')
      await click('Close')
    },
  )
  await t.test('Mobile layout, disconnect, reconnect without settings, local sign out', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    for (const name of ['Activity', 'Recovery', 'Inbox', 'Automations', 'Channels']) {
      await click(name)
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        name + ' overflows',
      )
    }
    await click('Create automation')
    assert.ok(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth))
    await click('Close')
    await click('Channels')
    await click('Instagram')
    await btn('Disconnect').first().click()
    await settle()
    await consent('Instagram')
    await click('Automations')
    assert.equal(
      await page.getByRole('switch', { name: 'Enable Spring map' }).getAttribute('aria-checked'),
      'false',
    )
    await page.locator('button.account').click()
    await btn('Sign in').waitFor()
    assert.equal(await page.evaluate(() => localStorage.getItem('mychats.session')), null)
  })
})
