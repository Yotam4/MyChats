// Stats per automation, in people: one person counts once per step, however many times they
// commented or tapped. A step counts the people who commented in the range (the cohort).
import type { Range, Stats } from './engine.ts'
import { type DB } from './store.ts'

const since = (range: Range) =>
  range === 'all' ? null : new Date(Date.now() - Number(range) * 86400000).toISOString()

// What a tap's answer says when it was not sent (store.ts answerTap). A DM automation's own
// trigger never gets these, so they tell a typed tap from a new message.
// Catch-up rows that were never for this automation's words or time: not in its numbers.
const CAUGHT_UP_ONLY = ['No matching words', 'Before the start time']

const TAP_REASONS = [
  'Link already sent',
  'Already checking',
  'Automation turned off',
  'Button no longer in this automation',
  // From before the third tap got the link.
  'Stopped after 5 taps',
]

// The automation's events in the range (by when they happened), each marked as its trigger
// or a tap. A typed button title arrives as a DM, and is told from a new message by the event
// alone, never by how the automation is set up now: a follow step only ever answers a tap,
// and the link or a tap's reason answers one only after this person got the opening.
const events = (db: DB, rule: string | null, from: string | null) => db`
  select e.id, e.rule_id, e.thread, e.kind, e.step, e.status, e.reason, e.choice, e.created, e.action,
    (e.kind in ('comment', 'dm') and not t.tap and e.step is distinct from 'other' and coalesce(e.reason <> all(${CAUGHT_UP_ONLY}), true)) as trigger,
    t.tap,
    -- A catch-up of an old comment may only reply in public: no DM.
    (e.status = 'accepted' and e.action is distinct from 'public') as sent
  from mychats.events e
  -- coalesce: a row without a step or reason is no tap (not unknown).
  cross join lateral (select e.kind = 'tap' or e.kind = 'dm' and coalesce(e.step in ('gate', 'follow', 'again')
    or (e.step = 'final' or e.step is null and e.reason = any(${TAP_REASONS}))
      and exists (select 1 from mychats.events o where o.thread = e.thread and o.rule_id = e.rule_id
        and o.step = 'open' and o.status = 'accepted' and coalesce(o.claimed, o.created) < e.created
        and coalesce(o.claimed, o.created) > e.created - interval '7 days'), false) as tap) t
  -- held: a comment back in a catch-up's review belongs to no automation until it is sent.
  where e.rule_id is not null and e.kind <> 'manual' and e.status <> 'held' and (${rule}::uuid is null or e.rule_id = ${rule}::uuid)
    and (${from}::timestamptz is null or e.occurred >= ${from}::timestamptz)`

// The list's three numbers for every automation: last 30 days.
export async function overview(db: DB) {
  // One row per automation and person first, then counted: never a lookup per person.
  const rows = await db`
    with per as (select ev.rule_id, bool_or(ev.trigger) as came,
      bool_or(ev.trigger and ev.sent) as dm, bool_or(ev.trigger and ev.status = 'accepted') as replied, bool_or(l.first_click is not null) as clicked
      from (${events(db, null, since('30'))}) ev left join mychats.links l on l.event = ev.id
      group by ev.rule_id, ev.thread),
    other as (select rule_id, count(*)::int as n from mychats.events
      where step = 'other' and status = 'accepted' and occurred >= ${since('30')}::timestamptz group by rule_id)
    select coalesce(per.rule_id, other.rule_id) as id, count(*) filter (where came)::int as commented, count(*) filter (where came and dm)::int as dm,
      count(*) filter (where came and replied)::int as replied,
      count(*) filter (where came and dm and clicked)::int as clicked, coalesce(max(other.n), 0)::int as others
    from per full join other on other.rule_id = per.rule_id
    group by 1 having bool_or(came) or max(other.n) > 0`
  return rows.map((r) => ({ ...r })) as {
    id: string
    commented: number
    dm: number
    // Any answer, the DM or a public reply: what an automation without a DM counts.
    replied: number
    clicked: number
    // Public replies to comments without its keywords.
    others: number
  }[]
}

export async function detail(db: DB, rule: string, range: Range) {
  const from = since(range)
  const [row] = await db`
    with ev as materialized (${events(db, rule, from)}),
    cohort as (select distinct thread from ev where trigger),
    mine as (select * from ev where thread in (select thread from cohort)),
    got_dm as (select distinct thread from mine where trigger and sent),
    replied as (select distinct thread from mine where trigger and status = 'accepted'),
    -- Every later step counts only people who got the DM, so no step outgrows the one before.
    after as (select * from mine where thread in (select thread from got_dm)),
    got_link as (select distinct thread from after where step = 'final' and status = 'accepted'),
    clicks as (select e.thread, e.choice, e.step, l.url, l.clicks from after e
      join mychats.links l on l.event = e.id where l.first_click is not null),
    asked as (select distinct thread from after where step in ('follow', 'again') and status = 'accepted')
    select
      (select count(*) from cohort)::int as commented,
      (select count(*) from got_dm)::int as dm,
      (select count(*) from replied)::int as replied,
      (select count(distinct thread) from after where tap)::int as tapped,
      (select count(*) from got_link)::int as link,
      (select count(distinct thread) from clicks)::int as clicked,
      (select count(*) from asked)::int as asked,
      (select count(*) from asked where thread in (select thread from got_link))::int as followed,
      (select count(*) from mine where status = 'accepted' and (kind = 'public' or trigger and action = 'public'))::int as public,
      (select count(*) from ev where step = 'other' and status = 'accepted')::int as others,
      (select count(*) from after where kind = 'followup' and step = 'remind' and status = 'accepted')::int as reminders,
      (select count(*) from after where kind = 'followup' and step = 'nudge' and status = 'accepted')::int as nudges,
      (select count(distinct thread) from clicks where step = 'nudge')::int as nudge_clicked,
      coalesce((select json_agg(x order by x.choice) from (
        select coalesce(f.choice, 0) as choice, count(distinct f.thread)::int as people,
          count(distinct c.thread)::int as clicked
        from after f left join clicks c on c.thread = f.thread and coalesce(c.choice, 0) = coalesce(f.choice, 0)
        where f.step = 'final' and f.status = 'accepted' group by 1) x), '[]') as choices,
      coalesce((select json_agg(x order by x.people desc, x.url) from (
        select url, count(distinct thread)::int as people, sum(clicks)::int as clicks
        from clicks group by url) x), '[]') as links,
      -- Why people got no DM: their latest trigger's reason, so each person once. For an
      -- automation that sends none, why they got no reply.
      coalesce((select json_agg(x order by x.people desc, x.reason) from (
        select reason, count(*)::int as people from (
          select distinct on (thread)
            coalesce(case when status in ('queued', 'sending') then 'Still sending'
              when status = 'accepted' then 'Public reply only'
              when status = 'unknown' then 'Delivery not confirmed' end, reason, 'Not sent') as reason
          from mine where trigger and thread not in (select thread from got_dm)
            and (thread not in (select thread from replied) or exists (select 1 from mychats.rules
              where id = ${rule}::uuid and not (trigger = 'comment' and reply = '')))
          order by thread, created desc) p
        group by 1) x), '[]') as skipped`
  return row as unknown as Stats
}
