// Instagram's chat list, the way it answered live on 2026-12-24: newest first, in pages, for the
// whole account. `user_id` is ignored, so asking about one person returns everyone's chats.
const graphTime = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '+0000')
// chats: { person, id?, messages: [{ from, at }], more? } (`more`: older messages follow).
export function chatList(url, chats) {
  const limit = Number(url.searchParams.get('limit') ?? 25)
  const from = Number(url.searchParams.get('after') ?? 0)
  const list = chats
    .map((c) => ({ ...c, updated: Math.max(...c.messages.map((m) => m.at)) }))
    .sort((a, b) => b.updated - a.updated)
  return Response.json({
    data: list.slice(from, from + limit).map((c) => ({
      id: c.id ?? 'chat-' + c.person,
      updated_time: graphTime(c.updated),
      participants: { data: [{ id: '11', username: 'ela.maayan' }, { id: c.person }] },
      messages: {
        data: c.messages.map((m) => ({ from: { id: m.from }, created_time: graphTime(m.at) })),
        ...(c.more ? { paging: { cursors: { after: c.more }, next: 'x' } } : {}),
      },
    })),
    paging: from + limit < list.length ? { cursors: { after: String(from + limit) }, next: 'x' } : {},
  })
}
// Chats with people who never commented, which the account wrote to a moment ago.
export const strangers = (count, at) =>
  Array.from({ length: count }, (_, i) => ({
    person: 'stranger-' + i,
    messages: [{ from: '11', at: at - i * 1000 }],
  }))
