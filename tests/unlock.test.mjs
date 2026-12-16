import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { start } from './fixture.mjs'
import { parseEvents } from '../supabase/functions/mychats/engine.ts'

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
        url === 'https://graph.facebook.com/v27.0/22?fields=is_user_follow_business' &&
        init.method === 'GET'
      ) {
        reads++
        return lookup()
      }
      if (url === 'https://graph.facebook.com/v27.0/11/messages' && init.method === 'POST') {
        sent.push(JSON.parse(init.body))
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
  const make = async (media, follow_gate = 'he') => {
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
  const startCampaign = async (media, lang = 'he') => {
    await enable(await make(media, lang))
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
  })
  assert.equal(unexpected, 0)
})
