import { day } from './engine.ts'
type Cursor = { root: string; after: string; proof: string }
type Subject = { id: string; person: string | null }
export type PageRequest = { account: string; media: string; cursor?: Cursor; evidence?: Subject[] }
export type Evidence = 'replied' | 'none' | 'unknown'
export type Comment = Subject & {
  text: string
  at: string
  hidden: boolean
  public: Evidence
  more?: Cursor
}
export type Page = {
  comments?: Comment[]
  replyRows?: number
  next?: Cursor
  local?: Cursor
  public?: Evidence
  dm?: { id: string; state: Evidence }[]
  issue?: 'ownership' | 'permission' | 'limited' | 'timeout' | 'cursor' | 'stalled' | 'unavailable'
}

type Row = Comment & { dm?: Evidence }
export function dmDeadline(row: Comment, now = Date.now()) {
  const at = Date.parse(row.at)
  if (!Number.isFinite(at) || at > now) return 'missingTime'
  if (now - at >= 7 * day) return 'expired'
}
type Issue = NonNullable<Page['issue']>
function merge(a: Evidence, b: Evidence): Evidence {
  if (a === 'replied' || b === 'replied') return 'replied'
  return a === 'unknown' || b === 'unknown' ? 'unknown' : 'none'
}

// A tab-local checkpoint. Only advance a stream after a validated response.
// Evidence comes from scoped reads, independent of dashboard pagination.
export class HistoryScan {
  readonly rows = new Map<string, Row>()
  duplicates = 0
  replyRows = 0
  issue?: Issue
  private comments = true
  private next?: Cursor
  private replies: Cursor[] = []
  private local?: Cursor
  private checked = 0
  private pagesWithoutNewComments = 0
  private subjects: Subject[] = []
  private seen = new Set<string>()
  constructor(
    readonly account: string,
    readonly media: string,
  ) {}
  get complete() {
    return !this.comments && !this.replies.length && this.checked === this.rows.size && !this.issue
  }
  get restartRequired() {
    return (
      this.complete ||
      this.issue === 'cursor' ||
      this.issue === 'permission' ||
      this.issue === 'ownership'
    )
  }
  get phase() {
    return this.comments ? 'comments' : this.replies.length ? 'replies' : 'evidence'
  }
  async advance(read: (req: PageRequest) => Promise<Page>) {
    if (this.restartRequired) return
    const cursor = this.comments ? this.next : (this.replies[0] ?? this.local)
    const evidence =
      this.phase === 'evidence' ? this.subjects.slice(this.checked, this.checked + 100) : undefined
    this.issue = undefined
    let page: Page
    try {
      page = await read({ account: this.account, media: this.media, cursor, evidence })
    } catch (e) {
      this.issue = e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'unavailable'
      return
    }
    if (page.issue) {
      this.issue = page.issue
      return
    }
    if (evidence) {
      const states = new Map(page.dm?.map((d) => [d.id, d.state]))
      if (states.size !== evidence.length || evidence.some((e) => !states.has(e.id))) {
        this.issue = 'unavailable'
        return
      }
      for (const { id } of evidence) this.rows.get(id)!.dm = states.get(id)!
      this.checked += evidence.length
      return
    }
    const next = page.next
    if (next && (this.seen.has(next.proof) || next.root !== (cursor?.root ?? ''))) {
      this.issue = 'cursor'
      return
    }
    if (this.comments) {
      if (!page.comments || (!this.local && !page.local)) {
        this.issue = 'unavailable'
        return
      }
      this.local ??= page.local
      const previousSize = this.rows.size
      for (const row of page.comments) {
        const prior = this.rows.get(row.id)
        if (prior) {
          if (
            prior.person !== row.person ||
            prior.at !== row.at ||
            prior.more?.proof !== row.more?.proof
          ) {
            this.issue = 'cursor'
            return
          }
          this.duplicates++
          prior.public = merge(prior.public, row.public)
          prior.hidden ||= row.hidden
          continue
        }
        if (row.more) {
          this.seen.add(row.more.proof)
          this.replies.push(row.more)
        }
        this.subjects.push({ id: row.id, person: row.person })
        this.rows.set(row.id, row)
      }
      this.next = next
      this.comments = !!next
      // Empty or duplicate-only pages can still advance. Bound automatic
      // reads even if a provider keeps issuing different opaque cursors.
      this.pagesWithoutNewComments =
        next && this.rows.size === previousSize ? this.pagesWithoutNewComments + 1 : 0
      if (this.pagesWithoutNewComments >= 10) {
        this.pagesWithoutNewComments = 0
        this.issue = 'stalled'
      }
    } else {
      if (!page.public) {
        this.issue = 'unavailable'
        return
      }
      const row = this.rows.get(this.replies.shift()!.root)!
      row.public = merge(row.public, page.public)
      if (next) this.replies.unshift(next)
    }
    this.replyRows += page.replyRows ?? 0
    if (next) this.seen.add(next.proof)
  }
  summary(now = Date.now()) {
    const counts = () => ({ replied: 0, none: 0, unknown: 0 })
    const totals = {
      public: counts(),
      dm: counts(),
      expired: 0,
      missingTime: 0,
      hidden: 0,
      missingAuthor: 0,
    }
    for (const r of this.rows.values()) {
      for (const route of ['public', 'dm'] as const) {
        const state = r[route] ?? 'unknown'
        totals[route][!this.complete && state === 'none' ? 'unknown' : state]++
      }
      const deadline = dmDeadline(r, now)
      if (deadline) totals[deadline]++
      if (r.hidden) totals.hidden++
      if (!r.person) totals.missingAuthor++
    }
    return totals
  }
}
