// Instagram's chat list, the way it answered live on 2026-12-24: newest first, in pages, for the
// whole account. `user_id` is ignored, so asking about one person returns everyone's chats.
const graphTime = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '+0000')
// chats: { person, id?, messages: [{ from, at }], more? } (`more`: older messages follow).
// `whole`: the list ends where the chats end; otherwise it goes back years.
export function chatList(url, chats, whole = false) {
  const limit = Number(url.searchParams.get('limit') ?? 25)
  // The cursor is a point in time, not a place: a chat that moves up while paging is not seen again.
  const after = url.searchParams.get('after')?.split('|')
  const past = { person: 'long-ago', messages: [{ from: '11', at: Date.now() - 400 * 86400000 }] }
  const list = (whole ? chats : [...chats, past])
    .map((c) => ({ ...c, updated: Math.max(...c.messages.map((m) => m.at)) }))
    .sort((a, b) => b.updated - a.updated || (a.person < b.person ? -1 : 1))
    .filter(
      (c) =>
        !after ||
        c.updated < Number(after[0]) ||
        (c.updated === Number(after[0]) && c.person > after[1]),
    )
  const last = list[limit - 1]
  return Response.json({
    data: list.slice(0, limit).map((c) => ({
      id: c.id ?? 'chat-' + c.person,
      updated_time: graphTime(c.updated),
      participants: { data: [{ id: '11', username: 'ela.maayan' }, { id: c.person }] },
      messages: {
        data: c.messages.map((m) => ({
          // Past the newest 20, Instagram may leave out who and when.
          ...(m.from ? { from: { id: m.from }, created_time: graphTime(m.at) } : {}),
        })),
        ...(c.more ? { paging: { cursors: { after: c.more }, next: 'x' } } : {}),
      },
    })),
    paging:
      limit < list.length ? { cursors: { after: last.updated + '|' + last.person }, next: 'x' } : {},
  })
}
// Chats with people who never commented, which the account wrote to a moment ago.
export const strangers = (count, at) =>
  Array.from({ length: count }, (_, i) => ({
    person: 'stranger-' + i,
    messages: [{ from: '11', at: at - i * 1000 }],
  }))
