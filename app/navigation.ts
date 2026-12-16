export type Page = 'Automations' | 'Inbox' | 'Recovery' | 'Activity' | 'Channels'
export type Place =
  | { kind: 'post' | 'automation' | 'case' | 'history'; id: string }
  | { kind: 'posts' | 'list'; id?: never }
export type Visit = (place: Place, replace?: boolean) => void
export const list: Place = { kind: 'list' }
export function readRoute(): { page: Page; place: Place } | undefined {
  const q = new URLSearchParams(location.search)
  if ([...q].length !== 1 || location.hash || location.pathname !== '/') return
  const [key, id] = [...q][0]
  if (key === 'view') {
    if (id === 'posts') return { page: 'Automations', place: { kind: 'posts' } }
    if (
      id === 'Activity' ||
      id === 'Recovery' ||
      id === 'Inbox' ||
      id === 'Channels' ||
      id === 'Automations'
    )
      return { page: id, place: list }
  }
  if (
    (key === 'automation' || key === 'post' || key === 'case' || key === 'history') &&
    /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)
  )
    return {
      page: key === 'case' || key === 'history' ? 'Recovery' : 'Automations',
      place: { kind: key, id },
    }
}
export function path(page: Page, place: Place) {
  if (place.kind === 'list') return page === 'Automations' ? '/' : '/?view=' + page
  return place.kind === 'posts' ? '/?view=posts' : '/?' + place.kind + '=' + place.id
}
