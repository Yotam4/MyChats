import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  choose,
  command,
  day,
  matches,
  parseEvents,
  parseJson,
  payload,
  verify,
  windowOpen,
  type Rule,
} from '../supabase/functions/mychats/engine.ts'
import {
  authorize,
  callback,
  exchange,
  send,
  type Config,
} from '../supabase/functions/mychats/providers.ts'

const now = Date.now()
const rule: Rule = {
  id: 'a',
  channel: 'instagram',
  trigger: 'comment',
  name: 'Test',
  media: '',
  priority: 10,
  mode: 'phrase',
  keywords: ['מפה', 'trail map'],
  exclusions: ['cancel'],
  enabled: true,
  reply: 'test',
}
const change = {
  field: 'comments',
  value: {
    from: { id: '22', username: 'fixture' },
    id: '34',
    media: { id: '66', media_product_type: 'REELS' },
    text: 'מפה!',
  },
}
const event = parseEvents('instagram', {
  object: 'instagram',
  entry: [{ id: '11', time: Math.floor(now / 1000), changes: [change] }],
})[0]
test('Bilingual phrase boundaries, exclusions, punctuation and non-printing marks', () => {
  assert.ok(matches(rule, 'מַפָּה!'))
  assert.ok(matches(rule, 'A TRAIL-map?'))
  assert.ok(!matches(rule, 'trail mapping'))
  assert.ok(!matches(rule, 'cancel trail map'))
  assert.ok(!matches({ ...rule, mode: 'exact' }, 'a trail map'))
  assert.equal(command('הסר!'), 'stop')
  assert.equal(command('נציג'), 'human')
  assert.equal(command('Start'), 'start')
})
test('Most specific media wins, followed by priority then ID', () => {
  assert.equal(event.time, Math.floor(now / 1000) * 1000)
  const local = { ...rule, media: '66', id: 'b' }
  assert.equal(
    choose([rule, { ...rule, media: '55' }, local, { ...local, priority: 90, enabled: false }], event)
      .id,
    'b',
  )
  assert.equal(choose([rule, { ...rule, priority: 20, id: 'c' }], event).id, 'c')
  assert.equal(choose([{ ...rule, id: 'z' }, rule], event).id, 'a')
})
test('Reject echoes, read receipts, wrong recipients and own messages', () => {
  const msg = {
    sender: { id: 'b' },
    recipient: { id: 'a' },
    timestamp: now,
    message: { mid: 'xyz', text: 'hello' },
  }
  const messages = [
    msg,
    { ...msg, message: { ...msg.message, is_echo: true } },
    { ...msg, recipient: { id: 'b' } },
    { ...msg, sender: { id: 'a' } },
    { read: { watermark: now } },
  ]
  const batch = { object: 'page', entry: [{ id: 'a', messaging: messages }] }
  assert.equal(parseEvents('facebook', batch).length, 1)
  assert.equal(parseEvents('instagram', batch).length, 0)
  assert.equal(parseJson('{"id":987654321987654321}').id, '987654321987654321')
})
test('TikTok handles JSON string content and uses conversation rather than sender', () => {
  const input = {
    event: 'im_receive_msg',
    user_openid: 'A',
    content: JSON.stringify({
      type: 'text',
      text: { body: 'incoming' },
      conversation_id: 'c',
      message_id: 'mid',
      from_user: { id: 'b', role: 'personal_account' },
      to_user: { id: 'A' },
      timestamp: now,
    }),
  }
  const [e] = parseEvents('tiktok', input)
  assert.equal(e.destination, 'c')
  assert.equal(e.body, 'incoming')
  assert.equal(parseEvents('tiktok', { ...input, event: 'im_send_msg' }).length, 0)
  assert.throws(() => payload('tiktok', 'a', 'b', 'comment', 'body'))
})
test('Provider signatures bind original bytes, secret and timestamp', async () => {
  const raw = '{"text":"שלום"}'
  const sign = (v: string) => createHmac('sha256', 'secret').update(v).digest('hex')
  assert.ok(await verify('instagram', raw, 'sha256=' + sign(raw), 'secret'))
  assert.ok(!(await verify('facebook', raw + ' ', 'sha256=' + sign(raw), 'secret')))
  const t = Math.floor(now / 1000)
  const header = 't=' + t + ',s=' + sign(t + '.' + raw)
  assert.ok(await verify('tiktok', raw, header, 'secret', now))
  assert.ok(!(await verify('tiktok', raw, header, 'secret', now + 301000)))
  assert.ok(!(await verify('facebook', raw, '', 'secret')))
})
test('Fail closed near deadlines and when no DM has arrived', () => {
  assert.ok(!windowOpen('instagram', 0, now))
  assert.ok(!windowOpen('facebook', now - day, now))
  assert.ok(windowOpen('tiktok', now - day, now))
  assert.ok(!windowOpen('tiktok', now - 2 * day, now))
  assert.ok(windowOpen('instagram', now - 90000, now))
})
test('Login exchange registers owned Instagram events and private replies target the comment ID', async (t) => {
  const config = { appId: '123', secret: 'secret' } as Config
  const auth = new URL(authorize('instagram', config, 'random'))
  assert.equal(auth.searchParams.get('state'), 'random')
  assert.equal(auth.searchParams.get('redirect_uri'), callback)
  const responses = [
    { data: [{ access_token: 'short', user_id: '11' }] },
    { access_token: 'long', expires_in: 5000000 },
    { user_id: '11', username: 'fixture' },
    { success: true },
    { message_id: 'receipt' },
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json(responses.shift()))
  const result = await exchange('instagram', config, 'code', 'https://example.test')
  const id = await send(
    'instagram',
    result.tokens,
    result.account,
    event.destination,
    event.external,
    'text',
  )
  assert.equal(id, 'receipt')
  const calls = mock.mock.calls
  assert.ok(String(calls[3].arguments[0]).endsWith('/11/subscribed_apps'))
  assert.deepEqual(JSON.parse(String(calls[4].arguments[1]?.body)).recipient, { comment_id: '34' })
})
