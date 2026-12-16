export async function connect({ saveSecret, sql }) {
  const ref = await saveSecret(sql, {
    access: 'synthetic-system-user',
    unified: { account: '11', configId: '8', businessId: '9' },
  })
  await sql`update mychats.channels set account='11',label='@ela.maayan',token_secret=${ref},instagram_login='unified',verified_at=now(),expires=now()+interval '1 day' where channel='instagram'`
}
export function catalogueFixture() {
  const requests = []
  const item = (i) => ({
    id: String(10000 + i),
    owner: { id: '11' },
    media_product_type: i % 2 ? 'REELS' : 'FEED',
    media_type: i % 2 ? 'VIDEO' : 'IMAGE',
    caption:
      (i === 51 ? 'Older spring מעיין' : i === 0 ? 'New spring' : 'Trail ' + i) +
      ' · ' +
      'פריחה ליד המעיין 🌱 '.repeat(22) +
      'Full caption ' +
      i,
    permalink: 'https://www.instagram.com/p/test' + i + '/?tracking=private',
    timestamp: new Date(Date.UTC(2026, 10, 1) - 86400000 * i).toISOString(),
  })
  const read = (url) => {
    requests.push(url.pathname)
    if (!url.pathname.endsWith('/media')) {
      const n = Number(url.pathname.split('/').at(-1)) - 10000
      return n >= 0 && n < 2200 ? Response.json(item(n)) : Response.json({}, { status: 404 })
    }
    const start = Number(url.searchParams.get('after') ?? 0)
    const data = Array.from({ length: 50 }, (_, i) => item(start + i))
    if (start === 50) data[0] = item(49)
    if (start === 0) data[1].owner.id = '99'
    return Response.json({
      data,
      paging:
        start < 2150
          ? {
              next: 'https://not-used.invalid/unsafe?access_token=never-forward',
              cursors: { after: String(start + 50) },
            }
          : {},
    })
  }
  return { read, requests, item }
}
