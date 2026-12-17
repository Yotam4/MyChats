import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { start } from './fixture.mjs'
import { parseEvents, payload } from '../supabase/functions/mychats/engine.ts'

const channel = 'instagram'
const account = '11'
const message = (person, text, payload, mid = randomUUID(), timestamp = Date.now()) => ({
  sender: { id: person },
  recipient: { id: account },
  timestamp,
  message: { mid, text, ...(payload !== undefined && { quick_reply: { payload } }) },
})
const envelope = (entry) => ({ object: channel, entry: [{ id: account, time: Date.now(), ...entry }] })
const button = (out) => out.message.quick_replies[0]
const typed = (out) => out.message.text.split('\n').at(-1)
const destination = 'https://example.test/trails/map?place=lake&lang=he#route'
const link = {
  reply: 'הנה המפה שהבטחנו',
  unlock_url: destination,
  unlock_title: 'לפתיחת המפה',
  follow_prompt: 'עוד רגע המפה אצלכם',
}
const website = { type: 'web_url', url: destination, title: link.unlock_title }
const branches = {
  ...link,
  after_follow_reply: 'תודה שהצטרפתם, הנה המפה',
  still_not_following_prompt: 'אם כבר עקבתם, נסו שוב בעוד רגע.',
}

test('Website buttons cannot be used for private comment replies or other channels', () => {
  assert.throws(() => payload(channel, account, '22', 'comment', link.reply, website))
  for (const other of ['facebook', 'tiktok'])
    assert.throws(() => payload(other, account, '22', null, link.reply, website))
})

test('Instagram messages preserve the quick reply envelope and ignore generic postbacks', () => {
  const m = message('22', 'title', 'opaque')
  const parse = (items) => parseEvents(channel, envelope({ messaging: items }))
  assert.equal(parse([m])[0].quickReply, 'opaque')
  assert.equal(parse([message('22', 'text')])[0].quickReply, undefined)
  assert.equal(parse([message('22', 'text', {})])[0].quickReply, null)
  assert.deepEqual(parse([{ ...m, message: undefined, postback: { payload: 'opaque' } }]), [])
  assert.deepEqual(parse([{ ...m, message: { ...m.message, is_echo: true } }]), [])
})

test('Follow-to-unlock runs only on signed, scoped Instagram interactions', async (t) => {
  const { sql, email, user, env, saveSecret, request, pending } = await start(t)
  const secret = randomUUID(),
    access = randomUUID()
  await sql`insert into mychats.operators(email) values(${email})`
  const app = await saveSecret(sql, { secret })
  const token = await saveSecret(sql, {
    access,
    unified: { account, configId: '777', businessId: '999' },
  })
  await sql`update mychats.channels set account=${account},label='@ela.maayan',instagram_login='unified',
    app_secret=${app},token_secret=${token},verified_at=now(),expires=now()+interval '1 day' where channel='instagram'`
  const sent = []
  let reads = 0,
    unexpected = 0,
    failSend = false
  let lookup = () => Response.json({ is_user_follow_business: true })
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, id: user, email_confirmed_at: new Date() })
    if (
      new Headers(init.headers).get('authorization') === 'Bearer ' + access &&
      init.redirect === 'error'
    ) {
      if (
        ['22', '81', '82'].some(
          (id) => url === 'https://graph.facebook.com/v27.0/' + id + '?fields=is_user_follow_business',
        ) &&
        init.method === 'GET'
      ) {
        reads++
        return lookup()
      }
      if (init.method === 'GET' && url.includes('fields=id%2Ccaption'))
        return Response.json({ id: new URL(url).pathname.split('/').pop(), owner: { id: account } })
      if (url === 'https://graph.facebook.com/v27.0/11/messages' && init.method === 'POST') {
        sent.push(JSON.parse(init.body))
        if (failSend === 'reject') return Response.json({ error: { code: 100 } }, { status: 400 })
        if (failSend === 'missing') return Response.json({})
        if (failSend) throw Error('Synthetic timeout')
        return Response.json({ message_id: randomUUID() })
      }
    }
    unexpected++
    throw Error('Unexpected mock route')
  })
  const api = async (action, body = {}) => {
    const result = await request(action, body)
    assert.equal(result.status, 200, action)
    return result.json()
  }
  const make = async (media, follow_gate = 'he', options = {}) => {
    const rule = {
      name: 'Campaign ' + media,
      channel,
      trigger: 'comment',
      media,
      keywords: ['map'],
      exclusions: [],
      priority: 7,
      mode: 'exact',
      reply: 'PRIVATE ' + media + ' https://example.test/' + media,
      follow_gate,
      ...options,
    }
    await api('save', { rule })
    return (await api('workspace')).rules.find((r) => r.media === media)
  }
  const enable = (rule) => api('toggle', { ...rule, enabled: true })
  const emit = async (entry) => {
    const body = envelope(entry)
    const sig = createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex')
    const result = await request('hooks/instagram', body, { 'x-hub-signature-256': 'sha256=' + sig })
    assert.equal(result.status, 200)
    await Promise.all(pending.splice(0))
  }
  const open = async (media, person = '22') => {
    await emit({
      changes: [
        {
          field: 'comments',
          value: { id: randomUUID(), from: { id: person }, media: { id: media }, text: 'map' },
        },
      ],
    })
    return sent.at(-1)
  }
  const reply = (...messaging) => emit({ messaging })
  const tap = (out, person = '22') => message(person, button(out).title, button(out).payload)
  const expectQuiet = async (work) => {
    const before = [reads, sent.length]
    await work()
    assert.deepEqual([reads, sent.length], before)
  }
  const startCampaign = async (media, lang = 'he', options = {}) => {
    await enable(await make(media, lang, options))
    const n = sent.length
    const out = await open(media)
    assert.equal(sent.length, n + 1)
    assert.ok(out.recipient.comment_id)
    assert.doesNotMatch(JSON.stringify(out), /PRIVATE|example\.test/)
    return out
  }
  await t.test('Default lock, invalid trigger and ordinary off journey', async () => {
    const gated = await make('10')
    assert.equal((await request('toggle', { ...gated, enabled: true })).status, 400)
    assert.equal((await request('save', { rule: { ...gated, trigger: 'dm', media: '' } })).status, 400)
    const rule = await make('12', 'off')
    await enable(rule)
    assert.deepEqual((await open('12')).message, { text: rule.reply })
    assert.equal(reads, 0)
    env.MYCHATS_FOLLOW_UNLOCK_ACCOUNT = account
    await enable(gated)
  })
  await t.test('Text-only private reply works without an opening button', async () => {
    const opener = await open('10')
    assert.equal(opener.message.quick_replies, undefined)
    assert.match(typed(opener), /^כן [A-F0-9]{8}$/)
    await expectQuiet(async () => {
      await reply(message('22', 'כן'), message('22', 'עקבתי'), message('22', 'map'))
      const [row] = await sql`select gate_nonce from mychats.events where media='10'`
      await reply(message('22', typed(opener), 'mc:follow:1:open:' + row.gate_nonce))
      await reply(message('23', typed(opener)), message('22', typed(opener), 'invalid'))
      await reply(message('22', typed(opener), undefined, randomUUID(), Date.now() - 86400000))
    })
    const event = message('22', typed(opener))
    await reply(event, event, message('22', typed(opener)))
    assert.equal(reads, 1)
    assert.equal(sent.length, 3)
    assert.deepEqual(sent.at(-1), {
      recipient: { id: '22' },
      message: { text: 'PRIVATE 10 https://example.test/10' },
    })
    await expectQuiet(() => reply(event, message('22', typed(opener))))
  })
  env.MYCHATS_FOLLOW_OPENING_BUTTON = 'true'
  await t.test(
    'Two pending campaigns, mismatched payloads, profile link and duplicate clicks',
    async () => {
      const a = await startCampaign('14'),
        b = await startCampaign('15', 'en')
      assert.notEqual(button(a).payload, button(b).payload)
      await expectQuiet(async () => {
        await open('14')
        await reply(tap(a, '23'), message('22', typed(a), button(a).payload + 'bad'))
        await reply({ ...tap(a), message: undefined, postback: { payload: button(a).payload } })
        await reply(message('22', 'https://www.instagram.com/ela.maayan/'))
      })
      const count = reads
      lookup = () => Response.json({ is_user_follow_business: false })
      await reply(tap(a), tap(a))
      const follow = sent.at(-1)
      assert.match(follow.message.text, /https:\/\/www.instagram.com\/ela.maayan\//)
      assert.equal(button(follow).title, 'עקבתי, בדקו שוב')
      assert.doesNotMatch(follow.message.text, /PRIVATE/)
      assert.equal(reads, count + 1)
      await expectQuiet(() =>
        reply(tap(a), message('22', typed(a)), message('22', button(follow).title)),
      )
      lookup = () => Response.json({ is_user_follow_business: true })
      await reply(message('22', typed(b).toLowerCase()))
      assert.match(sent.at(-1).message.text, /PRIVATE 15/)
      await reply(tap(follow), tap(follow))
      assert.match(sent.at(-1).message.text, /PRIVATE 14/)
      assert.equal(reads, count + 3)
      await expectQuiet(() => reply(tap(a), tap(b), tap(follow)))
    },
  )
  await t.test('Missing, malformed and denied follow data stay unknown until a fresh true', async () => {
    let out = await startCampaign('16', 'en')
    for (const result of [{}, { is_user_follow_business: 'true' }, { error: { code: 100 } }]) {
      lookup = () => Response.json(result)
      await reply(tap(out))
      out = sent.at(-1)
      assert.match(out.message.text, /couldn’t verify/)
      assert.doesNotMatch(out.message.text, /PRIVATE|instagram.com/)
    }
    lookup = () => Response.json({ is_user_follow_business: true })
    await reply(message('22', typed(out)))
    assert.match(sent.at(-1).message.text, /PRIVATE 16/)
  })
  await t.test(
    'Expired prompts, stale generations, pause, opt-out and lost window fail closed',
    async () => {
      const expired = await startCampaign('17')
      await sql`update mychats.events set finished=now()-interval '25 hours' where media='17'`
      await expectQuiet(() => reply(tap(expired)))
      const old = await startCampaign('18')
      await sql`update mychats.channels set generation=gen_random_uuid() where channel='instagram'`
      await expectQuiet(() => reply(tap(old)))
      const paused = await startCampaign('19')
      const rule = (await api('workspace')).rules.find((r) => r.media === '19')
      await api('toggle', { ...rule, enabled: false })
      await expectQuiet(() => reply(tap(paused)))
      const late = await startCampaign('20')
      const n = sent.length
      lookup = async () => {
        await sql`update mychats.threads set last_dm=now()-interval '25 hours' where person='22'`
        return Response.json({ is_user_follow_business: true })
      }
      await reply(tap(late))
      assert.equal(sent.length, n)
      const stopped = await startCampaign('21')
      await expectQuiet(() => reply(message('22', 'STOP'), tap(stopped)))
      await reply(message('22', 'START'))
    },
  )
  await t.test(
    'An unauthorized account, a failed opening or an edit during verification cannot unlock',
    async () => {
      const gated = await make('30')
      env.MYCHATS_FOLLOW_UNLOCK_ACCOUNT = 'another-account'
      assert.equal((await request('toggle', { ...gated, enabled: true })).status, 400)
      env.MYCHATS_FOLLOW_UNLOCK_ACCOUNT = account
      failSend = true
      const unconfirmed = await startCampaign('31')
      failSend = false
      await expectQuiet(() => reply(tap(unconfirmed), message('22', typed(unconfirmed))))
      const issued = await startCampaign('32')
      const rule = (await api('workspace')).rules.find((r) => r.media === '32')
      const before = sent.length
      const count = reads
      lookup = async () => {
        await api('save', { rule: { ...rule, reply: 'Edited while waiting' } })
        return Response.json({ is_user_follow_business: true })
      }
      await reply(tap(issued))
      assert.equal(reads, count + 1)
      assert.equal(sent.length, before)
      await expectQuiet(() => reply(tap(issued)))
    },
  )
  await t.test('Ambiguous delivery never retries a reward', async () => {
    const out = await startCampaign('24')
    lookup = () => Response.json({ is_user_follow_business: true })
    failSend = true
    await reply(tap(out))
    assert.match(sent.at(-1).message.text, /PRIVATE 24/)
    await expectQuiet(() => reply(tap(out)))
    assert.ok(
      (await api('workspace')).events.some(
        (e) => e.status === 'unknown' && e.reply?.startsWith('PRIVATE 24'),
      ),
    )
    failSend = false
  })
  await t.test(
    'Validate the final link and require separate approval for a website button',
    async () => {
      const draft = await make('40', 'he', link)
      assert.equal(draft.unlock_url, destination)
      assert.equal(draft.unlock_title, link.unlock_title)
      assert.equal(draft.follow_prompt, link.follow_prompt)
      assert.equal(draft.enabled, false)
      assert.equal((await api('workspace')).followWebsiteButton, false)
      assert.equal((await request('toggle', { ...draft, enabled: true })).status, 400)
      for (const invalid of [
        { follow_gate: 'off' },
        { after_follow_reply: '  ' },
        { after_follow_reply: 'a'.repeat(641) },
        { after_follow_reply: 'א'.repeat(490), unlock_title: null },
        { ...branches, follow_prompt: branches.after_follow_reply },
        { ...branches, still_not_following_prompt: link.reply },
        { ...branches, still_not_following_prompt: branches.after_follow_reply },
        { ...branches, still_not_following_prompt: destination },
        { ...branches, still_not_following_prompt: 'a'.repeat(161) },
        { ...branches, still_not_following_prompt: '@another' },
        { follow_prompt: 'code42', reply: 'CODE42' },
        ...[destination, 'example.test', link.reply, '@another', 'a'.repeat(161)].map(
          (follow_prompt) => ({ follow_prompt }),
        ),
        { channel: 'facebook', trigger: 'dm', media: '' },
        { unlock_url: null },
        { unlock_url: 'http://example.test' },
        { unlock_url: 'javascript:void(0)' },
        { unlock_url: 'https://user:password@example.test' },
        { unlock_url: 'https://example.test/with spaces' },
        { unlock_url: 'https://example.test/' + 'a'.repeat(2048) },
        { unlock_title: '  ' },
        { unlock_title: 'a'.repeat(21) },
        { unlock_title: 'one\ntwo' },
        { reply: 'a'.repeat(641) },
        { reply: 'א'.repeat(490), unlock_title: null },
      ]) {
        assert.equal(
          (await request('save', { rule: { ...draft, ...invalid } })).status,
          400,
          JSON.stringify(invalid),
        )
      }
      // Saving the off mode removes both fields. No template or profile GET is allowed.
      await api('save', {
        rule: {
          ...draft,
          follow_gate: 'off',
          follow_prompt: null,
          unlock_url: null,
          unlock_title: null,
        },
      })
      const cleared = (await api('workspace')).rules.find((r) => r.id === draft.id)
      assert.equal(cleared.unlock_url, null)
      assert.equal(cleared.unlock_title, null)
      const before = reads
      await enable(cleared)
      assert.deepEqual((await open('40')).message, { text: link.reply })
      assert.equal(reads, before)
    },
  )
  await t.test('Plain URL is a deliberate single text delivery without button approval', async () => {
    const options = { reply: 'Open the map', unlock_url: destination }
    const out = await startCampaign('41', 'en', options)
    lookup = () => Response.json({ is_user_follow_business: true })
    const yes = message('22', typed(out))
    const count = sent.length
    await reply(yes, yes, tap(out))
    assert.equal(sent.length, count + 1)
    assert.deepEqual(sent.at(-1), {
      recipient: { id: '22' },
      message: { text: options.reply + '\n' + destination },
    })
    await expectQuiet(() => reply(yes, tap(out)))
  })
  env.MYCHATS_FOLLOW_WEBSITE_BUTTON = 'true'
  await t.test('Only a fresh true after consent yields one scoped web_url template', async () => {
    const n = sent.length
    const initialReads = reads
    const invitation = await startCampaign('42', 'he', link)
    const noLeak = () => {
      const serialized = JSON.stringify(sent.slice(n))
      for (const field of [destination, link.reply, link.unlock_title, 'web_url', 'attachment'])
        assert.ok(!serialized.includes(field))
    }
    await expectQuiet(async () => {
      await reply(message('22', destination), message('22', link.unlock_title), tap(invitation, '23'))
      await reply({ ...tap(invitation), postback: { payload: button(invitation).payload } })
      const body = envelope({ messaging: [tap(invitation)] })
      const denied = await request('hooks/instagram', body, {
        'x-hub-signature-256': 'sha256=' + '0'.repeat(64),
      })
      assert.equal(denied.status, 403)
    })
    noLeak()
    lookup = () => Response.json({ is_user_follow_business: false })
    await reply(message('22', typed(invitation)))
    const follow = sent.at(-1)
    assert.match(follow.message.text, /instagram.com\/ela.maayan/)
    assert.equal(button(follow).title, 'עקבתי, בדקו שוב')
    noLeak()
    assert.match(follow.message.text, /עוד רגע המפה אצלכם/)
    await expectQuiet(() =>
      reply(message('22', 'https://www.instagram.com/ela.maayan/'), tap(invitation)),
    )
    lookup = () => Response.json({ error: { code: 100 } }, { status: 403 })
    await reply(tap(follow))
    const unknown = sent.at(-1)
    assert.match(unknown.message.text, /לא הצלחנו לאמת/)
    noLeak()
    lookup = () => Response.json({ is_user_follow_business: true })
    const check = tap(unknown)
    await reply(check, check, tap(unknown))
    assert.equal(reads, initialReads + 3)
    assert.equal(sent.length, n + 4)
    assert.deepEqual(sent.at(-1), {
      recipient: { id: '22' },
      message: {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: link.reply,
            buttons: [website],
          },
        },
      },
    })
    await expectQuiet(async () => {
      await reply(check, tap(invitation), tap(follow), tap(unknown), message('22', destination))
      await open('42')
    })
    const [snapshot] =
      await sql`select unlock_button,gate_button from mychats.events where gate_stage='unlock' and unlock_button is not null`
    assert.deepEqual(snapshot.unlock_button, website)
    assert.equal(snapshot.gate_button, false)
    const events = (await api('workspace')).events.filter((e) => e.unlock_button)
    assert.equal(events.length, 1)
    assert.deepEqual(events[0].unlock_button, website)
  })
  await t.test('Lost approval and unconfirmed invitations withhold the destination', async () => {
    const held = await startCampaign('43', 'en', link)
    const n = sent.length
    lookup = () => {
      delete env.MYCHATS_FOLLOW_WEBSITE_BUTTON
      return Response.json({ is_user_follow_business: true })
    }
    await reply(tap(held))
    assert.equal(sent.length, n)
    env.MYCHATS_FOLLOW_WEBSITE_BUTTON = 'true'
    failSend = 'reject'
    const rejected = await startCampaign('44', 'en', link)
    failSend = false
    await expectQuiet(() => reply(tap(rejected), message('22', typed(rejected))))
    assert.equal(JSON.stringify(sent.slice(n)).includes(destination), false)
  })
  await t.test('Provider rejection and ambiguous template sends never fall back or retry', async () => {
    lookup = () => Response.json({ is_user_follow_business: true })
    for (const [media, failure, status] of [
      ['45', 'reject', 'failed'],
      ['46', 'timeout', 'unknown'],
      ['47', 'missing', 'unknown'],
    ]) {
      const opener = await startCampaign(media, 'en', link)
      const optIn = tap(opener)
      const n = sent.length
      failSend = failure
      await reply(optIn)
      failSend = false
      assert.equal(sent.length, n + 1)
      assert.deepEqual(sent.at(-1).message.attachment.payload.buttons, [website])
      const [attempt] =
        await sql`select status,reason from mychats.events where external=${optIn.message.mid}`
      assert.equal(attempt.status, status)
      if (failure === 'reject') assert.match(attempt.reason, /rejected request \(100\)/)
      await expectQuiet(async () => {
        await reply(optIn, tap(opener), message('22', typed(opener)))
        await open(media)
      })
    }
  })
  await t.test(
    'No direct split on a comment, even after a prior true. Fresh true selects just A',
    async () => {
      const before = reads
      const invite = await startCampaign('50', 'he', branches)
      assert.equal(reads, before)
      for (const copy of Object.values(branches)) assert.ok(!JSON.stringify(invite).includes(copy))
      await expectQuiet(async () => {
        await open('999')
        await reply({ ...tap(invite), recipient: { id: '12' } })
        await emit({ id: '12', messaging: [{ ...tap(invite), recipient: { id: '12' } }] })
        await reply(message('22', 'כן'), message('22', 'בדיקה'), message('22', destination))
      })
      lookup = () => Response.json({ is_user_follow_business: true })
      const n = sent.length
      await reply(tap(invite), tap(invite))
      assert.equal(reads, before + 1)
      assert.equal(sent.length, n + 1)
      const payload = sent.at(-1).message.attachment.payload
      assert.equal(payload.text, branches.reply)
      assert.deepEqual(payload.buttons, [website])
    },
  )
  await t.test(
    'Fresh false after a prior true sends B, delayed follow yields D, unknown, then C once',
    async () => {
      const n = sent.length,
        count = reads
      const invite = await startCampaign('51', 'he', branches)
      lookup = () => Response.json({ is_user_follow_business: false })
      await reply(message('22', typed(invite)))
      const ask = sent.at(-1)
      assert.ok(ask.message.text.startsWith(branches.follow_prompt))
      assert.ok(!ask.message.text.includes(branches.still_not_following_prompt))
      await reply(tap(ask), tap(ask))
      const again = sent.at(-1)
      assert.ok(again.message.text.startsWith(branches.still_not_following_prompt))
      assert.match(again.message.text, /instagram.com\/ela.maayan/)
      assert.notEqual(typed(ask), typed(again))
      await expectQuiet(() => reply(tap(invite), tap(ask), message('22', typed(ask)), tap(again, '23')))
      lookup = () =>
        Response.json({ error: { message: 'do not persist provider detail' } }, { status: 429 })
      await reply(message('22', typed(again)))
      const unknown = sent.at(-1)
      assert.equal(button(unknown).title, 'בדקו שוב')
      assert.doesNotMatch(JSON.stringify(unknown), /provider detail|instagram.com|עקבתי/)
      for (const item of sent.slice(n)) {
        for (const copy of [destination, link.reply, link.unlock_title, branches.after_follow_reply])
          assert.ok(!JSON.stringify(item).includes(copy))
      }
      lookup = () => Response.json({ is_user_follow_business: true })
      const last = tap(unknown)
      await reply(last, last, tap(unknown))
      const payload = sent.at(-1).message.attachment.payload
      assert.equal(payload.text, branches.after_follow_reply)
      assert.deepEqual(payload.buttons, [website])
      assert.equal(reads, count + 4)
      assert.equal(sent.length, n + 5)
      const { drain } = await import('../supabase/functions/mychats/store.ts')
      await expectQuiet(async () => {
        await reply(last, tap(unknown), message('22', typed(again)))
        await drain()
        await drain()
      })
    },
  )
  await t.test(
    'Unknown before a request preserves the first decision, scoped typed replies reuse B and A',
    async () => {
      const custom = { ...branches, unlock_title: null }
      const one = await startCampaign('52', 'en', custom)
      const two = await startCampaign('53', 'en', {
        reply: 'Destination two',
        follow_prompt: 'Follow for the second route',
        unlock_url: destination,
      })
      lookup = () => Response.json({ is_user_follow_business: null })
      await reply(tap(one))
      const unknown = sent.at(-1)
      assert.equal(button(unknown).title, 'Check again')
      assert.doesNotMatch(unknown.message.text, /instagram.com|example.test|I followed/)
      lookup = () => Response.json({ is_user_follow_business: false })
      await reply(message('22', typed(two)))
      const first = sent.at(-1)
      await reply(message('22', typed(unknown)))
      const other = sent.at(-1)
      assert.ok(other.message.text.startsWith(custom.follow_prompt))
      await expectQuiet(() =>
        reply(message('22', 'CHECK'), message('22', 'I followed, recheck'), message('22', typed(two))),
      )
      await reply(message('22', typed(first)))
      const second = sent.at(-1)
      assert.ok(first.message.text.startsWith('Follow for the second route'))
      assert.equal(second.message.text.split('\n')[0], first.message.text.split('\n')[0])
      assert.notEqual(typed(first), typed(second))
      lookup = () => Response.json({ is_user_follow_business: true })
      await reply(message('22', typed(second)))
      assert.deepEqual(sent.at(-1).message, { text: 'Destination two\n' + destination })
      await reply(message('22', typed(other)))
      assert.deepEqual(sent.at(-1).message, { text: custom.after_follow_reply + '\n' + destination })
    },
  )
  await t.test(
    'Rapid checks leave the latest code valid, eight negative checks end the exchange',
    async () => {
      let out = await startCampaign('54', 'en')
      const before = reads
      lookup = () => Response.json({ is_user_follow_business: false })
      for (let i = 1; i <= 8; i++) {
        await reply(tap(out))
        out = sent.at(-1)
        assert.equal(reads, before + i)
        if (i === 4) {
          assert.match(out.message.text, /Wait a minute/)
          await expectQuiet(() => reply(tap(out), message('22', typed(out))))
          await sql`update mychats.events set finished=now()-interval '65 seconds' where rule_id=(select id from mychats.rules where media='54')`
        }
      }
      assert.match(out.message.text, /check limit/)
      assert.equal(out.message.quick_replies, undefined)
      assert.doesNotMatch(out.message.text, /CHECK|PRIVATE|https/)
    },
  )
  await t.test(
    'A recheck interrupted by reconnect, permission loss or takeover cannot unlock',
    async () => {
      for (const media of ['55', '56', '57']) {
        const out = await startCampaign(media, 'he', branches)
        lookup = () => Response.json({ is_user_follow_business: false })
        await reply(tap(out))
        const follow = sent.at(-1)
        const n = sent.length
        const before = reads
        lookup = async () => {
          if (media === '55')
            await sql`update mychats.channels set generation=gen_random_uuid() where channel='instagram'`
          if (media === '56')
            await sql`update mychats.channels set issue='permission lost' where channel='instagram'`
          if (media === '57') await sql`update mychats.threads set paused=true where person='22'`
          return Response.json({ is_user_follow_business: true })
        }
        await reply(tap(follow))
        assert.equal(reads, before + 1)
        assert.equal(sent.length, n)
        await expectQuiet(() => reply(tap(follow)))
        await sql`update mychats.channels set issue=null where channel='instagram'`
        await sql`update mychats.threads set paused=false where person='22'`
      }
    },
  )
  await t.test(
    'Identical opener for a verified follower, prior DM and first contact, without any preflight reads',
    async () => {
      lookup = () => Response.json({ is_user_follow_business: true })
      const previous = await startCampaign('60', 'en', branches)
      await reply(tap(previous), message('81', 'Hello'))
      assert.equal(sent.at(-1).message.attachment.payload.text, branches.reply)
      const n = sent.length,
        before = reads
      const known = await startCampaign('61', 'en', branches)
      const prior = await open('61', '81')
      const first = await open('61', '82')
      assert.equal(sent.length, n + 3)
      assert.equal(reads, before)
      for (const out of [known, prior, first]) {
        assert.equal(out.message.text, known.message.text)
        assert.equal(button(out).title, button(known).title)
        assert.match(out.message.text, /Can we check your follow status/)
        assert.doesNotMatch(out.message.text, /https|PRIVATE|@|עקבו/)
        assert.equal(out.message.attachment, undefined)
      }
      assert.notEqual(typed(previous), typed(known))
      assert.notEqual(button(known).payload, button(prior).payload)
      await expectQuiet(() =>
        reply(
          tap(known, '81'),
          tap(prior, '82'),
          message('99', typed(first)),
          message('81', typed(previous)),
        ),
      )
      await reply(tap(known))
      assert.equal(sent.at(-1).message.attachment.payload.text, branches.reply)
      lookup = () => Response.json({ is_user_follow_business: false })
      await reply(message('81', typed(prior)))
      assert.ok(sent.at(-1).message.text.startsWith(branches.follow_prompt))
      lookup = () => Response.json({})
      await reply(tap(first, '82'))
      assert.equal(button(sent.at(-1)).title, 'Check again')
      assert.doesNotMatch(sent.at(-1).message.text, /https|I followed/)
      assert.equal(reads, before + 3)
      assert.equal(sent.length, n + 6)
    },
  )
  await t.test('A revoked grant cannot send even a retry prompt or replay a check', async () => {
    const opener = await startCampaign('62', 'en', branches)
    const before = sent.length
    const event = tap(opener)
    lookup = () =>
      Response.json(
        { error: { code: 190, message: 'private data' }, is_user_follow_business: true },
        { status: 400 },
      )
    await reply(event)
    assert.equal(sent.length, before)
    const [row] =
      await sql`select status,reason,reply from mychats.events where external=${event.message.mid}`
    assert.equal(row.status, 'skipped')
    assert.equal(row.reason, 'Reconnect channel')
    assert.equal(row.reply, null)
    await expectQuiet(() => reply(tap(opener), event))
  })
  assert.equal(unexpected, 0)
})
