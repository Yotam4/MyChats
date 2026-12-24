import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  askedIn,
  choose,
  command,
  day,
  explain,
  matches,
  parseEvents,
  parseJson,
  payload,
  openingOf,
  finalOf,
  nudgeOf,
  parseTap,
  sameWords,
  verify,
  windowOpen,
  type Rule,
} from '../supabase/functions/mychats/engine.ts'
import {
  authorize,
  callback,
  exchange,
  send,
  renew,
  media,
  follows,
  Rejected,
  type Tokens,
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
  // An any-comment automation is the fallback on the same media, whatever its priority.
  const any = { ...rule, id: 'y', mode: 'any' as const, keywords: [], priority: 100 }
  assert.equal(choose([any, rule], event).id, 'a')
  assert.equal(choose([any], { ...event, body: 'nice' }).id, 'y')
  assert.equal(choose([rule, { ...any, media: '66' }], event).id, 'y')
  // One that only replies in public leaves a comment a keyword automation catches to it, even
  // from its own post to one for all posts; anything else it answers.
  const only = { ...any, media: '66', reply: '', public_replies: ['תודה'] }
  assert.equal(choose([rule, only], event).id, 'a')
  assert.equal(choose([rule, only], { ...event, body: 'nice' }).id, 'y')
  assert.equal(choose([{ ...any, id: 'x' }, only], event).id, 'y')
  assert.equal(choose([rule, { ...only, mode: 'phrase', keywords: rule.keywords }], event).id, 'y')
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
test('Legacy Instagram Login exchange registers owned Instagram events and private replies target the comment ID', async (t) => {
  const config = { appId: '123', secret: 'secret' } as Config
  const auth = new URL(authorize('instagram', config, 'random'))
  assert.equal(auth.searchParams.get('state'), 'random')
  assert.equal(auth.searchParams.get('redirect_uri'), callback)
  const login = (username: string) => [
    { data: [{ access_token: 'short', user_id: '11' }] },
    { access_token: 'long', expires_in: 5000000 },
    { user_id: '11', username },
  ]
  const responses = [
    ...login('el.amaayan'),
    ...login('ela.maayan'),
    { success: true },
    { message_id: 'receipt' },
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json(responses.shift()))
  await assert.rejects(
    exchange('instagram', config, 'wrong', 'https://example.test'),
    /Only @ela\.maayan /,
  )
  assert.equal(mock.mock.calls.length, 3)
  mock.mock.resetCalls()
  const result = await exchange('instagram', config, 'code', 'https://example.test')
  assert.equal(result.label, '@ela.maayan')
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

test('Unified login resolves an assigned Instagram ID, preserves the portfolio and refuses ambiguous grants', async (t) => {
  const c = { appId: '123', configId: '567', secret: crypto.randomUUID() } as Config
  let business: string | undefined = '800'
  const assignment = { id: '600' }
  let profile = { id: '600', username: 'Ela.Maayan' }
  let accounts: Array<{ id: string; username?: string }> = [assignment]
  let more = false
  let profileReads = 0
  let subscribed = 0
  const access = crypto.randomUUID()
  const mock = t.mock.method(
    globalThis,
    'fetch',
    async (url: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(url))
      assert.equal(u.origin, 'https://graph.facebook.com')
      assert.equal(u.searchParams.has('access_token'), false)
      if (u.pathname.endsWith('/oauth/access_token')) {
        assert.ok(u.searchParams.get('client_secret') === c.secret)
        assert.equal(u.searchParams.get('client_id'), '123')
        assert.equal(u.searchParams.get('redirect_uri'), callback)
        return Response.json({ access_token: access })
      }
      assert.ok(new Headers(init?.headers).get('authorization') === 'Bearer ' + access)
      if (u.pathname.endsWith('/me')) return Response.json({ id: '900', client_business_id: business })
      if (u.pathname.endsWith('/me/assigned_instagram_accounts')) {
        assert.equal(u.search, '')
        return Response.json({ data: accounts, paging: more ? { next: 'more' } : {} })
      }
      if (u.pathname === '/v27.0/600') {
        assert.equal(u.search, '?fields=id,username')
        profileReads++
        return Response.json(profile)
      }
      if (u.pathname.endsWith('/600/subscribed_apps')) {
        assert.equal(init?.method, 'POST')
        assert.equal(
          (init?.body as URLSearchParams).get('subscribed_fields'),
          'messages,comments,messaging_postbacks',
        )
        subscribed++
        return Response.json({ success: true })
      }
      throw Error('Unexpected Graph route')
    },
  )
  const connect = (prev?: string) => exchange('instagram', c, 'example', '', prev)
  accounts = []
  await assert.rejects(connect(), /No professional account/)
  accounts = [assignment, { id: '601' }]
  await assert.rejects(connect(), /only one/)
  accounts = [assignment]
  more = true
  await assert.rejects(connect(), /only one/)
  more = false
  accounts = [{ ...assignment, username: 'el.amaayan' }]
  await assert.rejects(connect(), /Only @ela\.maayan /)
  accounts = [{ id: '600/messages' }]
  await assert.rejects(connect(), /valid Instagram account ID/)
  accounts = [assignment]
  await assert.rejects(connect('601'), /previous account/)
  assert.equal(profileReads, 0)
  for (const username of [
    'el.amaayan',
    'personal_example',
    'ela.maayan.extra',
    'elamaayan',
    'ela.maayan ',
    '@ela.maayan',
  ]) {
    profile = { ...profile, username }
    await assert.rejects(connect(), /Only @ela\.maayan /)
    await assert.rejects(connect('600'), /Only @ela\.maayan /)
  }
  profile = { id: '601', username: 'Ela.Maayan' }
  await assert.rejects(connect(), /profile ID did not match/)
  profile = { id: '600', username: '' }
  await assert.rejects(connect(), /profile access/)
  profile = { id: '600', username: 'Ela.Maayan' }
  business = undefined
  await assert.rejects(connect(), /system-user/)
  assert.equal(subscribed, 0)
  business = '800'
  const before = Date.now()
  const result = await connect('600')
  assert.equal(result.account, '600')
  assert.equal(result.label, '@ela.maayan')
  assert.equal(subscribed, 1)
  const tokens: Tokens = result.tokens
  assert.deepEqual(tokens.unified, { account: '600', businessId: '800', configId: '567' })
  assert.ok(
    result.expires &&
      result.expires.getTime() >= before + 60 * day &&
      result.expires.getTime() <= Date.now() + 60 * day,
  )
  const count = mock.mock.calls.length
  await assert.rejects(renew('instagram', c, tokens), /Reconnect/)
  await assert.rejects(media('601', tokens), /changed/)
  assert.equal(mock.mock.calls.length, count)
})

test('Unified login reports only the failed Graph stage and bounded numeric diagnostics', async (t) => {
  const config = { appId: '123', configId: '456', secret: crypto.randomUUID() } as Config
  const privateText = crypto.randomUUID()
  const warnings: string[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => {
    assert.equal(args.length, 1)
    warnings.push(String(args[0]))
  })
  const stages = [
    ['code_exchange', 'Code exchange'],
    ['portfolio_lookup', 'Portfolio lookup'],
    ['account_lookup', 'Instagram assignment lookup'],
    ['profile_lookup', 'Instagram profile lookup'],
    ['account_subscription', 'Webhook subscription'],
  ]
  let failed = ''
  let mode = 'error'
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const route = new URL(String(input)).pathname.split('/').at(-1)!
    const responses: Record<string, [string, unknown]> = {
      access_token: ['code_exchange', { access_token: privateText }],
      me: ['portfolio_lookup', { client_business_id: '77' }],
      assigned_instagram_accounts: ['account_lookup', { data: [{ id: '11' }] }],
      '11': ['profile_lookup', { id: '11', username: 'ela.maayan' }],
      subscribed_apps: ['account_subscription', { success: true }],
    }
    const [stage, data] = responses[route]
    if (stage !== failed) return Response.json(data)
    if (mode === 'network') throw Error(privateText)
    if (mode === 'invalid') return new Response(privateText, { status: 502 })
    if (mode === 'declined') return Response.json({ success: false })
    const unsafe = mode === 'unsafe'
    return Response.json(
      {
        error: {
          code: unsafe ? privateText : 100,
          error_subcode: unsafe ? 123456789012345 : 33,
          message: privateText,
          fbtrace_id: privateText,
          error_data: { details: privateText },
        },
      },
      { status: 400 },
    )
  })
  const connect = () => exchange('instagram', config, privateText, '')
  for (const [stage, label] of stages) {
    failed = stage
    await assert.rejects(
      connect(),
      (err: Error) =>
        err.message.startsWith(label + ' failed (Meta 100/33).') && !err.message.includes(privateText),
    )
    assert.deepEqual(JSON.parse(warnings.shift()!), {
      event: 'instagram_login_failed',
      stage,
      status: 400,
      code: 100,
      subcode: 33,
      ...(stage === 'account_lookup' ? { portfolio: 'id_present' } : {}),
      ...(['account_lookup', 'profile_lookup'].includes(stage)
        ? { permission_mentions: [], access_mentions: [] }
        : {}),
    })
  }
  for (const [variant, status] of [
    ['network', 0],
    ['invalid', 502],
    ['declined', 200],
    ['unsafe', 400],
  ] as const) {
    mode = variant
    await assert.rejects(
      connect(),
      (err: Error) =>
        err.message.startsWith('Webhook subscription failed') && !err.message.includes(privateText),
    )
    assert.deepEqual(JSON.parse(warnings.shift()!), {
      event: 'instagram_login_failed',
      stage: 'account_subscription',
      status,
      code: null,
      subcode: null,
    })
  }
  assert.equal(warnings.length, 0)
})

test('Instagram assignment and profile failures stay distinct, redacted and read-only', async (t) => {
  const config = { appId: '123', configId: '456', secret: crypto.randomUUID() } as Config
  const privateValue = crypto.randomUUID()
  const id = '123456789012345678'
  const diagnostics: string[] = []
  t.mock.method(console, 'warn', (line: string) => {
    diagnostics.push(line)
  })
  let assignmentFailed = true
  let calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url))
    assert.equal(u.origin, 'https://graph.facebook.com')
    if (u.pathname.endsWith('/oauth/access_token')) return Response.json({ access_token: privateValue })
    assert.ok(new Headers(init?.headers).get('authorization') === 'Bearer ' + privateValue)
    assert.equal(init?.method ?? 'GET', 'GET')
    if (u.pathname.endsWith('/me')) return Response.json({ client_business_id: '33' })
    calls.push(u.pathname + u.search)
    if (u.pathname.endsWith('/assigned_instagram_accounts') && !assignmentFailed)
      return Response.json({ data: [{ id, username: 'ela.maayan' }] })
    const detail = assignmentFailed ? 'Unsupported get request' : 'Tried accessing nonexisting field'
    return Response.json(
      { error: { code: 100, message: detail + ' ' + privateValue, fbtrace_id: privateValue } },
      { status: 400 },
    )
  })
  const path = '/v27.0/me/assigned_instagram_accounts'
  for (const [stage, category] of [
    ['account_lookup', 'unsupported_request'],
    ['profile_lookup', 'unsupported_field'],
  ]) {
    assignmentFailed = stage === 'account_lookup'
    calls = []
    await assert.rejects(
      exchange('instagram', config, privateValue, ''),
      (e: Error) => e.message.includes('failed (Meta 100)') && !e.message.includes(privateValue),
    )
    assert.deepEqual(calls, assignmentFailed ? [path] : [path, '/v27.0/' + id + '?fields=id,username'])
    assert.equal(diagnostics.length, 1)
    assert.deepEqual(JSON.parse(diagnostics.shift()!), {
      event: 'instagram_login_failed',
      stage,
      status: 400,
      code: 100,
      subcode: null,
      category,
      ...(assignmentFailed ? { portfolio: 'id_present' } : {}),
      permission_mentions: [],
      access_mentions: [],
    })
  }
})

test('Meta 100 permission diagnostics expose only static mentions and the parallel portfolio outcome', async (t) => {
  const secret = crypto.randomUUID()
  const config = { appId: '123', configId: '456', secret } as Config
  const warnings: string[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => {
    assert.equal(args.length, 1)
    warnings.push(String(args[0]))
  })
  let description = ''
  let hasId = true
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    paths.push(u.pathname)
    assert.equal(u.origin, 'https://graph.facebook.com')
    assert.equal(init?.method ?? 'GET', 'GET')
    if (u.pathname === '/v27.0/oauth/access_token') return Response.json({ access_token: secret })
    assert.ok(new Headers(init?.headers).get('authorization') === 'Bearer ' + secret)
    if (u.pathname === '/v27.0/me') {
      assert.equal(u.search, '?fields=client_business_id')
      await new Promise((resolve) => setTimeout(resolve, 10))
      return Response.json(hasId ? { client_business_id: '123456789012345' } : { id: '777' })
    }
    assert.equal(u.pathname, '/v27.0/me/assigned_instagram_accounts')
    assert.equal(u.search, '')
    return Response.json(
      {
        error: {
          code: 100,
          type: secret,
          message: description + ' ' + secret + ' owner@example.invalid',
          error_data: { details: secret, extra: 'ads_read' },
          error_user_msg: secret,
          fbtrace_id: secret,
        },
      },
      { status: 400 },
    )
  })
  const cases = [
    ['Missing permission', 'id_present', [], []],
    ['No permission for fake_instagram_basic or business_management_extra', 'id_present', [], []],
    [
      'Requires INSTAGRAM_BASIC permission and Advanced Access',
      'id_present',
      ['instagram_basic'],
      ['access_level'],
    ],
    [
      'Permission denied for System User. Requires business_management or ads_management',
      'id_present',
      ['business_management', 'ads_management'],
      ['system_user'],
    ],
    [
      'Missing permission for Instagram Tester and app role',
      'id_present',
      [],
      ['app_role', 'instagram_tester'],
    ],
    ['No permission for this business portfolio', 'id_missing', [], ['portfolio_control']],
  ] as const
  for (const [message, portfolio, permission_mentions, access_mentions] of cases) {
    description = message
    hasId = portfolio === 'id_present'
    paths.length = 0
    await assert.rejects(
      exchange('instagram', config, secret, ''),
      (err: Error) =>
        err.message.startsWith('Instagram assignment lookup failed (Meta 100).') &&
        !err.message.includes(secret) &&
        !err.message.includes('owner@') &&
        !err.message.includes(message),
    )
    assert.deepEqual(paths, [
      '/v27.0/oauth/access_token',
      '/v27.0/me',
      '/v27.0/me/assigned_instagram_accounts',
    ])
    assert.equal(warnings.length, 1)
    assert.deepEqual(JSON.parse(warnings.shift()!), {
      event: 'instagram_login_failed',
      stage: 'account_lookup',
      status: 400,
      code: 100,
      subcode: null,
      category: 'permission',
      portfolio,
      permission_mentions,
      access_mentions,
    })
  }
})

test('Hebrew prefixes, endings switch, emoji keywords and explanations', () => {
  const r = (k: string[], extra: Partial<Rule> = {}): Rule => ({
    ...rule,
    keywords: k,
    exclusions: [],
    ...extra,
  })
  assert.ok(matches(r(['מדריך']), 'המדריך בבקשה'))
  assert.ok(matches(r(['מדריך']), 'אשמח למדריך!'))
  assert.ok(matches(r(['מדריך']), 'ושהמדריך'))
  assert.ok(!matches(r(['מדריך']), 'תמדריך'))
  assert.ok(!matches(r(['מעיין']), 'מעיינות'))
  assert.ok(matches(r(['מעיין'], { endings: true }), 'למעיינות'))
  assert.ok(matches(r(['מדריך'], { endings: true }), 'מדריכים'))
  assert.ok(!matches(r(['מדריך']), 'מדריכים'))
  assert.ok(matches(r(['link'], { endings: true }), 'links please'))
  assert.ok(!matches(r(['ab'], { endings: true }), 'abc'))
  assert.ok(matches(r(['🔥']), '🔥🔥'))
  assert.ok(matches(r(['🔥']), 'wow🔥'))
  assert.ok(matches(r(['👍']), '👍🏽'))
  assert.ok(matches(r(['trail map']), 'the trail map'))
  assert.ok(matches(r(['מפת שבילים']), 'אשמח למפת שבילים'))
  assert.ok(!matches(r(['מדריך'], { exclusions: ['מחיר'] }), 'מה המחיר של המדריך'))
  assert.ok(!matches(r(['מדריך'], { mode: 'exact' }), 'המדריך'))
  assert.ok(matches(r([], { mode: 'any' }), 'anything'))
  assert.ok(!matches(r([], { mode: 'any', exclusions: ['spam'] }), 'spam'))
  assert.ok(!matches(r([], { mode: 'any' }), '   '))
  assert.deepEqual(explain(r(['מדריך']), 'למדריך'), {
    matched: true,
    keyword: 'מדריך',
    token: 'למדריך',
    via: 'prefix',
  })
  assert.equal(explain(r(['מדריך'], { exclusions: ['מחיר'] }), 'המחיר למדריך').excludedBy, 'מחיר')
})

test('Spelling and word forms, both ways, in Hebrew and English', () => {
  const r = (k: string[], extra: Partial<Rule> = {}): Rule => ({
    ...rule,
    keywords: k,
    exclusions: [],
    ...extra,
  })
  // One ו or י is the same as two, and a held letter is one: always, both ways.
  assert.ok(matches(r(['אל המעיין']), 'אל המעין'))
  assert.ok(matches(r(['אל המעין']), 'בהצלחה אל המעיין'))
  assert.ok(matches(r(['אל המעיין']), 'אללל המעיין'))
  assert.ok(matches(r(['ואו']), 'ואווו'))
  assert.ok(matches(r(['link']), 'linkkk'))
  assert.ok(matches(r(['good']), 'goooood'))
  assert.ok(!matches(r(['good']), 'god'))
  assert.ok(matches(r(['מעיין'], { mode: 'exact' }), 'מעין'))
  assert.equal(explain(r(['מעיין']), 'מעין').via, 'spelling')
  // Word forms, with the switch: singular, plural and feminine share a core, both ways.
  const f = { endings: true }
  for (const [k, t] of [
    ['יפה', 'יפים'],
    ['יפה', 'יפות'],
    ['יפים', 'יפה'],
    ['יפות', 'יפה'],
    ['מלך', 'המלכה'],
    ['ילדים', 'ילד'],
    ['ילדים', 'ילדי'],
    ['תמונה', 'תמונת'],
    ['party', 'parties'],
    ['classes', 'class'],
    ['courses', 'course'],
    ['buses', 'bus'],
    ['lenses', 'lens'],
    ['gases', 'gas'],
    ['houses', 'house'],
    ['ילדים', 'ילד'],
    ['תמונה', 'תמונות'],
    ['יין', 'היין'],
    ['יין', 'יינות'],
    ['סבבה', 'סבבבבה'],
    ['links', 'link'],
    ['shoes', 'shoe'],
    ['parties', 'party'],
  ])
    assert.ok(matches(r([k], f), t), k + ' → ' + t)
  assert.equal(explain(r(['יפה'], f), 'יפות').via, 'form')
  // Without the switch a form is another word; and a shared start is not a form.
  assert.ok(!matches(r(['יפה']), 'יפים'))
  assert.ok(!matches(r(['יפה'], f), 'יפו'))
  assert.ok(!matches(r(['יפה'], f), 'יפן'))
  assert.ok(!matches(r(['שאלה'], f), 'שלה'))
  assert.ok(!matches(r(['info'], f), 'information'))
  // Forms are listed whole, never a shared start: these are other words.
  for (const [k, t] of [
    ['כמה', 'לכם'],
    ['כמה', 'שלכם'],
    ['יפה', 'כיף'],
    ['בנות', 'לבן'],
    ['ימים', 'בים'],
    ['חנות', 'חן'],
    ['מתנה', 'ומתן'],
    ['הזמנה', 'מה הזמן'],
    ['הדרכה', 'איפה הדרך'],
    ['תוכנה', 'תוכן'],
    ['עצה', 'עץ'],
    ['news', 'whats new'],
    ['notes', 'not for me'],
    ['good', 'goddd'],
    ['pool', 'pollll'],
    ['ערכות', 'בערך כמה זה עולה'],
    ['הזמנות', 'לא היה לי הזמן'],
    ['מתנות', 'שלחתי למתן'],
    ['מלכות', 'מלך'],
    ['חברה', 'תייגתי חברים'],
    ['הזמנה', 'הזמנים'],
    ['יין', 'בין'],
    ['יין', 'שינה'],
    ['יין', 'ינואר'],
    ['ספרים', 'לספר'],
    ['שירים', 'לשיר'],
    ['ערכים', 'בערך'],
  ])
    assert.ok(!matches(r([k], f), t), k + ' is not ' + t)
  // The preview shows what they typed.
  assert.equal(explain(r(['אל המעין'], { mode: 'exact' }), 'אל המעיין').token, 'אל המעיין')
})

test('Review round 1: emoji never break words, commands or saved rules', () => {
  const r = (k: string[], extra: Partial<Rule> = {}): Rule => ({
    ...rule,
    keywords: k,
    exclusions: [],
    ...extra,
  })
  // Opt-out and takeover words still work with an emoji beside them.
  assert.equal(command('STOP 🛑'), 'stop')
  assert.equal(command('עצור 🙏'), 'stop')
  assert.equal(command('human ❤️'), 'human')
  // Word keywords ignore emoji in the comment, as before.
  assert.ok(matches(r(['link'], { mode: 'exact' }), 'LINK 🔥🔥'))
  assert.ok(matches(r(['send link']), 'send 🔥 link'))
  assert.ok(matches(r(['link🔥']), 'link'))
  // Short Hebrew keywords take no prefixes; prefixes follow Hebrew order.
  assert.ok(!matches(r(['רק']), 'מרק חם'))
  assert.ok(!matches(r(['כן']), 'לכן'))
  assert.ok(!matches(r(['מה']), 'במה'))
  assert.ok(!matches(r(['ספר']), 'המספר'))
  assert.ok(matches(r(['ספר']), 'והספר'))
  // Exclusions take prefixes but never endings.
  assert.ok(matches(r(['מדריך'], { exclusions: ['מחיר'], endings: true }), 'מדריך מחירון'))
  assert.ok(!matches(r(['מדריך'], { exclusions: ['מחיר'] }), 'המחיר של המדריך'))
  // Flags and keycaps are keywords of their own.
  assert.ok(matches(r(['🇮🇱']), 'עם ישראל 🇮🇱🇮🇱'))
  assert.ok(!matches(r(['🇮🇱']), 'ישראל'))
  assert.ok(matches(r(['1️⃣']), 'option 1️⃣'))
  assert.ok(!matches(r(['1️⃣']), 'option 1'))
  // Endings: at most four more letters, never for numbers.
  assert.ok(!matches(r(['info'], { endings: true }), 'information'))
  assert.ok(!matches(r(['123'], { endings: true }), '1234'))
  assert.ok(matches(r(['מדריך'], { endings: true }), 'למדריכים'))
})

test('Review round 2: bare מ needs a long keyword, long comments stay fast', () => {
  const r = (k: string[], extra: Partial<Rule> = {}): Rule => ({
    ...rule,
    keywords: k,
    exclusions: [],
    ...extra,
  })
  assert.ok(!matches(r(['קום']), 'איזה מקום'))
  assert.ok(matches(r(['מדריך'], { exclusions: ['ספר'] }), 'למדריך מספר 2'))
  assert.ok(matches(r(['מדריך']), 'ממדריך'))
  assert.ok(matches(r(['קום']), 'מהקום'))
  assert.ok(matches(r(['מדריך'], { endings: true }), 'וכשהמדריכים'))
  const long = '🔥 '.repeat(5000)
  const rules = Array.from({ length: 30 }, (_, i) =>
    r(
      Array.from({ length: 100 }, (_, j) => 'מילה' + i + '_' + j),
      { id: String(i), endings: true },
    ),
  )
  const started = performance.now()
  // Words that pass the cheap reject (they hold the keywords' first letters), behind prefixes.
  choose(rules, { ...event, body: long + ' והמילים '.repeat(1000) })
  assert.ok(performance.now() - started < 1500, 'choose took ' + (performance.now() - started))
})

test('Steps: button template, link buttons, TikTok text and plain replies', () => {
  const opening = {
    text: 'Tap below',
    buttons: [{ title: 'Send me the link', payload: 'mc:open:R' }],
  }
  assert.deepEqual(payload('instagram', '11', '7', 'c1', opening), {
    recipient: { comment_id: 'c1' },
    message: {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'button',
          text: 'Tap below',
          buttons: [{ type: 'postback', title: 'Send me the link', payload: 'mc:open:R' }],
        },
      },
    },
  })
  const final = {
    text: 'Here it is',
    buttons: [
      { title: 'Guide', url: 'https://example.com/g' },
      { title: 'Map', url: 'https://example.com/m' },
    ],
  }
  const fb = payload('facebook', 'p', '7', null, final) as any
  assert.equal(fb.messaging_type, 'RESPONSE')
  assert.deepEqual(fb.message.attachment.payload.buttons, [
    { type: 'web_url', title: 'Guide', url: 'https://example.com/g' },
    { type: 'web_url', title: 'Map', url: 'https://example.com/m' },
  ])
  // No buttons: the same text message as before steps existed.
  assert.deepEqual(payload('instagram', '11', '7', null, { text: 'Hi' }), {
    recipient: { id: '7' },
    message: { text: 'Hi' },
  })
  assert.deepEqual(payload('instagram', '11', '7', null, 'Hi'), {
    recipient: { id: '7' },
    message: { text: 'Hi' },
  })
  const tt = payload('tiktok', 'b', 'conv', null, final) as any
  assert.equal(tt.text.body, 'Here it is\nGuide: https://example.com/g\nMap: https://example.com/m')
})

test('Steps: opening and final messages come from the automation', () => {
  const r: Rule = {
    ...rule,
    id: 'R1',
    reply: 'Here it is',
    steps: {
      open: { text: 'Tap below', button: 'Send me the link' },
      gate: null,
      final: { links: [{ label: 'Guide', url: 'https://example.com/g' }] },
    },
  }
  assert.deepEqual(openingOf(r), {
    text: 'Tap below',
    buttons: [{ title: 'Send me the link', payload: 'mc:open:R1' }],
  })
  assert.deepEqual(finalOf(r), {
    text: 'Here it is',
    buttons: [{ title: 'Guide', url: 'https://example.com/g' }],
  })
  assert.equal(openingOf({ ...r, steps: null }), null)
  assert.deepEqual(finalOf({ ...r, steps: null }), { text: 'Here it is' })
  assert.deepEqual(parseTap('mc:open:' + '0'.repeat(8) + '-0000-4000-8000-' + '0'.repeat(12)), {
    step: 'open',
    rule: '00000000-0000-4000-8000-000000000000',
    choice: 0,
  })
  assert.equal(parseTap('mc:open:not-a-uuid'), null)
  assert.equal(parseTap('GET_STARTED'), null)
  assert.ok(sameWords('עקבתי ✓', 'עקבתי'))
  assert.ok(sameWords('Send me the LINK!', 'send me the link'))
  assert.ok(!sameWords('send me', 'send me the link'))
  assert.ok(!sameWords('', ''))
})

test('Steps: postback taps arrive as tap events, never as keywords', () => {
  const tap = {
    object: 'instagram',
    entry: [
      {
        id: '11',
        time: 1,
        messaging: [
          {
            sender: { id: '7' },
            recipient: { id: '11' },
            timestamp: now,
            postback: { mid: 'pb1', title: 'Send me the link', payload: 'mc:open:R' },
          },
          {
            sender: { id: '8' },
            recipient: { id: '99' },
            timestamp: now,
            postback: { mid: 'pb2', title: 'x', payload: 'mc:open:R' },
          },
        ],
      },
    ],
  }
  const events = parseEvents('instagram', tap)
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'tap')
  assert.equal(events[0].external, 'pb1')
  assert.equal(events[0].body, 'Send me the link')
  assert.equal(events[0].payload, 'mc:open:R')
  assert.equal(events[0].person, '7')
  assert.equal(choose([{ ...rule, trigger: 'dm', mode: 'any' }], events[0]), undefined)
})

test('follow status: true, false, and missing status refuses instead of guessing', async (t) => {
  const answers: unknown[] = [
    { is_user_follow_business: true, id: '77' },
    { is_user_follow_business: false, id: '77' },
    { id: '77' },
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json(answers.shift()))
  const token: Tokens = { access: 'ig-token' }
  assert.equal(await follows('11', token, '77'), true)
  assert.equal(await follows('11', token, '77'), false)
  await assert.rejects(
    follows('11', token, '77'),
    (e: unknown) => e instanceof Rejected && e.code === 'no_follow_status',
  )
  const url = new URL(String(mock.mock.calls[0].arguments[0]))
  assert.ok(url.pathname.endsWith('/77'))
  assert.equal(url.searchParams.get('fields'), 'is_user_follow_business')
  assert.equal(
    (mock.mock.calls[0].arguments[1]?.headers as Record<string, string>).Authorization,
    'Bearer ig-token',
  )
  // A Unified Login token reads the profile through the Facebook graph.
  answers.push({ is_user_follow_business: true })
  await follows(
    '11',
    { access: 'page', unified: { businessId: 'b', configId: 'c', account: '11' } },
    '77',
  )
  assert.match(String(mock.mock.calls[3].arguments[0]), /graph\.facebook\.com/)
})

test('Choices: each opening button has its own reply and links; old payloads still parse', () => {
  const U = '00000000-0000-4000-8000-000000000001'
  const r: Rule = {
    ...rule,
    id: U,
    reply: 'Here is the map',
    steps: {
      open: {
        text: 'What should I send?',
        button: 'Trail map',
        more: [
          {
            id: 1,
            button: 'Gear list',
            reply: 'What to bring',
            links: [{ label: 'List', url: 'https://e.co/g' }],
          },
          { id: 2, button: 'Parking', reply: 'Park here', links: [] },
        ],
      },
      gate: null,
      final: {
        links: [{ label: 'Map', url: 'https://e.co/m' }],
        nudge: { text: 'Still there', after: 60 },
      },
    },
  }
  assert.deepEqual(openingOf(r)!.buttons, [
    { title: 'Trail map', payload: 'mc:open:' + U },
    { title: 'Gear list', payload: 'mc:open:' + U + ':1' },
    { title: 'Parking', payload: 'mc:open:' + U + ':2' },
  ])
  assert.deepEqual(finalOf(r, 1), {
    text: 'What to bring',
    buttons: [{ title: 'List', url: 'https://e.co/g' }],
  })
  assert.deepEqual(finalOf(r, 2), { text: 'Park here' })
  // A choice removed since the button went out falls back to the first.
  assert.equal(finalOf(r, 5).text, 'Here is the map')
  // The nudge carries the links of the reply it follows; none for a reply without links.
  assert.deepEqual(nudgeOf(r, 1)!.buttons, [{ title: 'List', url: 'https://e.co/g' }])
  assert.deepEqual(nudgeOf(r, 0)!.buttons, [{ title: 'Map', url: 'https://e.co/m' }])
  assert.equal(nudgeOf(r, 2), null)
  assert.deepEqual(parseTap('mc:open:' + U + ':2'), { step: 'open', rule: U, choice: 2 })
  assert.deepEqual(parseTap('mc:open:' + U), { step: 'open', rule: U, choice: 0 })
  for (const bad of [':10', ':0', ':x', ':1:1']) assert.equal(parseTap('mc:open:' + U + bad), null)
  assert.equal(parseTap('mc:followed:' + U + ':1'), null)
})

test('The word a caption asks for, and nothing else that looks quoted', () => {
  for (const [caption, word] of [
    ['תגיבו ״אל המעיין״ ונשלח לכם קישור', 'אל המעיין'],
    ['x'.repeat(200) + '\nכתבי לנו בתגובות "חם" ונשלח', 'חם'],
    ['A great “day” out. Comment “MAP” and we’ll send it', 'MAP'],
    ['"טבע" לכל המשפחה', 'טבע'],
    ["Comment below if you're going, it's free", ''],
    ['כתבו כמה ק"מ הלכתם ב"דרך', ''],
    ['כתבו לי מה דעתכם על רמה"ג וחרמון"', ''],
    ['הגיבו ב"חם" ונשלח', 'חם'],
    ['תגיבו בתגובות את ה"מפה" ונשלח', 'מפה'],
    ['"..." ואז', ''],
    ['', ''],
  ])
    assert.equal(askedIn(caption), word, caption)
})
