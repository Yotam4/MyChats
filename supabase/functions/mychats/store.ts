import postgres from 'postgres'
import {
  finalIssue,
  gateResponse,
  promptFor,
  replyAfterCheck,
  checksPerMinute,
  maxChecks,
} from './unlock.ts'
import type { MessageAction, GateLanguage } from './engine.ts'
import { choose, command, day, windowOpen, type Channel, type Inbound, type Rule } from './engine.ts'
import {
  AccessRevoked,
  Problem,
  send,
  renew,
  instagramFollows,
  instagramHandle,
  type Tokens,
  type Config,
} from './providers.ts'

export type DB = postgres.Sql | postgres.TransactionSql
export const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, {
  prepare: false,
  max: Deno.env.get('MYCHATS_DB_POOL_SIZE') === '1' ? 1 : 3,
  idle_timeout: 10,
  connect_timeout: 7,
  onnotice: () => {},
})
export async function readSecret<T>(db: DB, id: string): Promise<T> {
  const [row] = await db`select decrypted_secret from vault.decrypted_secrets where id=${id}`
  if (!row) throw new Problem('Configure the channel first.')
  return JSON.parse(row.decrypted_secret)
}
export async function saveSecret(db: DB, value: unknown, old?: string) {
  const [row] = await db`select vault.create_secret(${JSON.stringify(value)}) as id`
  if (old) await db`delete from vault.secrets where id=${old}`
  return row.id
}
export async function markRevoked(ref: string, err: unknown) {
  if (err instanceof AccessRevoked) {
    await sql`update mychats.channels set issue=${err.message} where token_secret=${ref}`
  }
}
export async function renewToken(channel: Channel) {
  await sql.begin(async (tx) => {
    const [link] = await tx`select * from mychats.channels where channel=${channel} for update`
    if (
      link.instagram_login === 'unified' ||
      !link.token_secret ||
      !link.expires ||
      +link.expires > Date.now() + 8 * 3600000
    )
      return
    const cfg = await readSecret<Config>(tx, link.app_secret)
    const token = await readSecret<Tokens>(tx, link.token_secret)
    const grant = await renew(channel, cfg, token)
    if ('account' in grant && grant.account !== link.account)
      throw new Problem('Account changed. Reconnect.')
    const ref = await saveSecret(tx, grant.tokens, link.token_secret)
    await tx`update mychats.channels set token_secret=${ref},expires=${grant.expires},issue=null where channel=${channel}`
  })
}
// The existing thread upsert serializes inbound events for the same sender.
// A unique parent index also prevents two distinct message IDs consuming
// the same button or typed code.
async function pendingPrompt(
  tx: DB,
  thread: string,
  event: Inbound,
  generation: string,
  response: NonNullable<ReturnType<typeof gateResponse>>,
) {
  if (!response.code || !windowOpen('instagram', event.time)) return
  const [prompt] = await tx`
    select e.id,e.rule_id,e.revision,e.gate_stage,e.gate_nonce,e.gate_button,r.follow_gate
    from mychats.events e join mychats.rules r on r.id=e.rule_id and r.revision=e.revision
    where e.thread=${thread} and e.gate_generation=${generation} and e.status='accepted' and e.provider_id<>''
      and e.gate_stage in ('open','follow','unknown') and e.gate_nonce is not null
      and left(e.gate_nonce::text,8)=${response.code}
      and e.finished>now()-interval '24 hours' and date_trunc('milliseconds',e.finished)<=${new Date(event.time)}
      and r.enabled and r.channel='instagram' and r.account=${event.account} and r.follow_gate<>'off'
      and not exists(select 1 from mychats.events c where c.gate_parent=e.id)`
  if (!prompt) return
  const expected = promptFor(prompt.follow_gate, prompt.gate_stage, prompt.gate_nonce)
  if (
    'payload' in response
      ? !prompt.gate_button || response.payload !== expected.button.payload
      : response.typed !== expected.typed
  )
    return
  const progress = await checkHistory(tx, thread, prompt.rule_id, prompt.revision, generation)
  // A rapid inbound is recorded as skipped and leaves the current code usable.
  if (progress.recent < checksPerMinute && progress.total < maxChecks) return prompt
}

// gate_one_opening and gate_one_child make this a single linear conversation.
// An unknown after a follow request must keep its place in the conversation.
async function checkHistory(tx: DB, thread: string, rule: string, revision: string, generation: string) {
  const [row] = await tx`
    select bool_or(gate_stage='follow') is true as asked, count(*)::int as total,
      (count(*) filter(where finished>now()-interval '1 minute'))::int as recent
    from mychats.events where thread=${thread} and rule_id=${rule} and revision=${revision}
      and gate_generation=${generation} and status='accepted' and provider_id<>''
      and gate_stage in ('follow','unknown')`
  return row
}

export async function ingest(events: Inbound[]) {
  await sql.begin(async (tx) => {
    for (const ev of events) {
      const [link] =
        await tx`select account,generation from mychats.channels where channel=${ev.channel} and token_secret is not null and account=${ev.account} for share`
      if (!link || ev.time > Date.now() + 60000 || ev.time < Date.now() - 7 * day) continue
      const [thread] =
        await tx`insert into mychats.threads as t(channel,account,person,label,destination)
     values(${ev.channel},${ev.account},${ev.person},${ev.label},${ev.destination})
     on conflict(channel,account,person) do update set label=case when excluded.label=excluded.person then t.label else excluded.label end returning *`
      const [prev] =
        await tx`select id from mychats.events where thread=${thread.id} and kind=${ev.kind} and external=${ev.external}`
      if (prev) continue
      const dm = ev.kind === 'dm'
      const cmd = dm ? command(ev.body) : undefined
      const late = dm && thread.last_dm && ev.time < +thread.last_dm
      const stopped = cmd === 'stop' || (thread.stopped && (cmd !== 'start' || late))
      const paused = cmd === 'human' || thread.paused
      const last = dm && !late ? new Date(ev.time) : thread.last_dm
      await tx`update mychats.threads set last_dm=${last},destination=${late ? thread.destination : ev.destination},paused=${paused},stopped=${stopped},updated=now() where id=${thread.id}`
      const rules =
        await tx`select * from mychats.rules where enabled and channel=${ev.channel} and account=${ev.account} and updated<=${new Date(ev.time)}
          and trigger=${ev.kind} and media in ('',${ev.media})`
      const candidate = dm ? gateResponse(ev) : undefined
      const response =
        candidate &&
        (
          await tx`select 1 from mychats.rules where enabled and channel='instagram' and account=${ev.account} and follow_gate<>'off' limit 1`
        ).length
          ? candidate
          : undefined
      const prompt =
        response && !stopped && !paused && !cmd && !late
          ? await pendingPrompt(tx, thread.id, ev, link.generation, response)
          : undefined
      const match = response ? undefined : choose(rules as unknown as Rule[], ev)
      let reason = stopped
        ? 'Opted out'
        : paused
          ? 'Human takeover'
          : cmd
            ? 'Preferences updated'
            : late
              ? 'Older message'
              : Date.now() - ev.time > 3600000
                ? 'Delayed event'
                : response
                  ? prompt
                    ? null
                    : 'No eligible follow request'
                  : !ev.body
                    ? 'Non-text message'
                    : !match
                      ? 'No matching rule'
                      : null
      if (!reason && !dm) {
        const [already] =
          await tx`select id from mychats.events where thread=${thread.id} and kind='comment' and media=${ev.media} and reply is not null and status in ('queued','sending','accepted','unknown') limit 1`
        if (already) reason = 'Already replied on this media'
      }
      const language = match?.follow_gate ?? 'off'
      let nonce: string | null = null
      let reply: string | null = null
      if (match && !reason && language !== 'off') {
        const [campaign] = await tx`select exists(select 1 from mychats.events where thread=${thread.id}
          and rule_id=${match.id!} and revision=${match.revision!} and gate_stage in ('open','unlock')) as started,
          left(md5(${match.revision!}::text || ${link.generation}::text),8) as code`
        if (campaign.started) reason = 'Follow request already started'
        else {
          // Everyone sees the same invitation and typed campaign code. Only
          // the hidden button payload varies by prompt. Neither authorizes
          // a check without this sender's accepted, unconsumed invitation.
          nonce = campaign.code + crypto.randomUUID().slice(8)
          reply = promptFor(language, 'open', nonce).text
        }
      } else if (!reason && match) reply = match.reply
      const stage = reason ? null : prompt ? 'check' : nonce ? 'open' : null
      await tx`insert into mychats.events ${tx({
        thread: thread.id,
        external: ev.external,
        kind: ev.kind,
        media: ev.media,
        body: ev.body,
        occurred: new Date(ev.time),
        rule_id: prompt?.rule_id ?? match?.id ?? null,
        revision: prompt?.revision ?? match?.revision ?? null,
        reply,
        status: reason ? 'skipped' : 'queued',
        reason,
        gate_stage: stage,
        gate_generation: stage ? link.generation : null,
        gate_nonce: nonce,
        gate_parent: !reason && prompt ? prompt.id : null,
      })}`
    }
  })
}
export async function instagramFollowStatus(threadId: string): Promise<boolean | null> {
  // Only a retained, signed inbound DM establishes consent here. Imports and
  // public comments can create a thread but never supply this evidence.
  const eligible = async () => {
    const [row] = await sql`
      select t.person,c.account,c.generation,c.token_secret
      from mychats.threads t join mychats.channels c using(channel,account)
      where t.id=${threadId} and t.channel='instagram' and not t.stopped
        and c.instagram_login='unified' and c.label=${'@' + instagramHandle}
        and c.verified_at is not null and c.token_secret is not null
        and c.issue is null and c.expires>now()
        and exists (select 1 from mychats.events e
          where e.thread=t.id and e.kind='dm' and e.occurred=t.last_dm)`
    return row
  }
  const thread = await eligible()
  if (!thread) return null
  try {
    const token = await readSecret<Tokens>(sql, thread.token_secret)
    const result = await instagramFollows(thread.account, token, thread.person)
    if (result === null) return null
    // Don't hold a transaction across Graph. Discard results after an opt-out,
    // erasure or account change while the request was in flight.
    const current = await eligible()
    return current?.generation === thread.generation &&
      current.person === thread.person &&
      current.token_secret === thread.token_secret
      ? result
      : null
  } catch {
    // A profile denial says nothing about message access. No logs or channel writes.
    return null
  }
}
export async function manual(threadId: string, reply: string, requestId: string) {
  await sql.begin(async (tx) => {
    const [thread] =
      await tx`select t.* from mychats.threads t join mychats.channels c using(channel,account) where t.id=${threadId} and c.token_secret is not null for update of t`
    if (!thread || thread.stopped || !windowOpen(thread.channel, +thread.last_dm))
      throw new Problem('No open reply window for this contact.')
    await tx`update mychats.threads set paused=true,updated=now() where id=${thread.id}`
    await tx`insert into mychats.events(thread,external,kind,body,occurred,reply,status) values(${thread.id},${requestId},'manual','',now(),${reply},'queued') on conflict do nothing`
  })
}
// Reserve the inbound event before doing a profile GET. After the GET, lock
// and check the exact reservation again before materializing any reward.
async function claim(check?: { id: string; ref: string; follows: boolean | null }) {
  return await sql.begin(async (tx) => {
    const [event] = check
      ? await tx`select * from mychats.events where id=${check.id} and gate_stage='check' and status='sending' for update`
      : await tx`select * from mychats.events where status='queued' order by created,id for update skip locked limit 1`
    if (!event) return null
    const [thread] = await tx`select * from mychats.threads where id=${event.thread} for update`
    const [link] = await tx`select * from mychats.channels where channel=${thread.channel} for share`
    const automatic = event.kind !== 'manual'
    const comment = event.kind === 'comment'
    let language: GateLanguage | undefined
    let result: ReturnType<typeof replyAfterCheck> | undefined
    let reason: string | null = null
    if (
      !link.token_secret ||
      link.account !== thread.account ||
      link.issue ||
      (link.expires && +link.expires < Date.now())
    )
      reason = 'Reconnect channel'
    else if (thread.stopped || (automatic && thread.paused)) reason = 'Contact paused'
    else if (
      Date.now() - event.occurred > 3600000 ||
      (!comment && !windowOpen(thread.channel, +thread.last_dm))
    )
      reason = 'Reply expired'
    if (automatic && !reason) {
      const [live] =
        await tx`select follow_gate,follow_prompt,after_follow_reply,still_not_following_prompt,reply,unlock_url,unlock_title from mychats.rules where id=${event.rule_id} and revision=${event.revision} and enabled and account=${thread.account} and channel=${thread.channel} for share`
      if (!live) reason = 'Rule paused or edited'
      else if (event.gate_stage || live.follow_gate !== 'off') {
        if (
          thread.channel !== 'instagram' ||
          thread.person !== thread.destination ||
          !/^[1-9]\d{0,39}$/.test(thread.person) ||
          link.instagram_login !== 'unified' ||
          link.account !== Deno.env.get('MYCHATS_FOLLOW_UNLOCK_ACCOUNT') ||
          link.label !== '@' + instagramHandle ||
          !link.verified_at ||
          !link.expires ||
          link.generation !== event.gate_generation ||
          live.follow_gate === 'off' ||
          (live.unlock_title != null && Deno.env.get('MYCHATS_FOLLOW_WEBSITE_BUTTON') !== 'true') ||
          finalIssue(live as Rule) ||
          (check && link.token_secret !== check.ref) ||
          (comment
            ? event.gate_stage !== 'open' || !event.gate_nonce
            : event.gate_stage !== 'check' ||
              !event.gate_parent ||
              !windowOpen('instagram', +event.occurred))
        )
          reason = 'Follow check unavailable'
        else {
          language = live.follow_gate
          if (check) {
            const history = await checkHistory(
              tx,
              event.thread,
              event.rule_id,
              event.revision,
              event.gate_generation,
            )
            const limit =
              history.total + 1 >= maxChecks
                ? 'end'
                : history.recent + 1 >= checksPerMinute
                  ? 'wait'
                  : undefined
            result = replyAfterCheck(
              live.follow_gate,
              live as Rule,
              check.follows,
              history.asked,
              crypto.randomUUID(),
              limit,
            )
          }
        }
      }
    }
    if (!reason && thread.channel === 'tiktok') {
      const [quota] =
        await tx`select count(*) as count from mychats.events where thread=${thread.id} and status in ('accepted','sending','unknown') and claimed>now()-interval '48 hours'`
      if (+quota.count >= 10) reason = 'TikTok reply limit'
    }
    if (reason) {
      await tx`update mychats.events set status='skipped',reason=${reason} where id=${event.id}`
      return false
    }
    const token = await readSecret<Tokens>(tx, link.token_secret)
    let action: MessageAction | undefined
    if (language) {
      if (token.unified?.account !== thread.account || !token.access) {
        await tx`update mychats.events set status='skipped',reason='Follow check unavailable' where id=${event.id}`
        return false
      }
      if (result) {
        event.gate_stage = result.stage
        event.reply = result.text
        event.gate_nonce = result.nonce
        action = result.action
        const website = action && 'type' in action ? action : undefined
        await tx`update mychats.events set gate_stage=${event.gate_stage},gate_nonce=${event.gate_nonce},gate_button=${!!action && 'payload' in action},
          unlock_button=${website ? tx.json(website) : null},
          reply=${event.reply} where id=${event.id}`
      } else if (comment && Deno.env.get('MYCHATS_FOLLOW_OPENING_BUTTON') === 'true') {
        action = promptFor(language, 'open', event.gate_nonce).button
      }
    }
    if (!check)
      await tx`update mychats.events set status='sending',claimed=now(),gate_button=${!!action} where id=${event.id}`
    return { event, thread, token, ref: link.token_secret, action }
  })
}
export async function drain() {
  for (let i = 0; i < 20; i++) {
    let task = await claim()
    if (task === null) return
    if (!task) continue
    if (task.event.gate_stage === 'check') {
      const { thread, token, ref } = task
      const follows = await instagramFollows(thread.account, token, thread.person).catch(
        async (error) => {
          // A revoked grant cannot send even a neutral retry. Ordinary profile
          // failures still leave message access and the channel unchanged.
          if (error instanceof AccessRevoked) await markRevoked(ref, error)
          return null
        },
      )
      task = await claim({ id: task.event.id, ref: task.ref, follows })
      if (!task) continue
    }
    const { event, thread, token } = task
    try {
      const receipt = await send(
        thread.channel,
        token,
        thread.account,
        thread.destination,
        event.kind === 'comment' ? event.external : null,
        event.reply,
        task.action,
      )
      await sql`update mychats.events set status='accepted',provider_id=${receipt},finished=now() where id=${event.id}`
    } catch (e) {
      await markRevoked(task.ref, e)
      const known = e instanceof Problem
      await sql`update mychats.events set finished=now(),status=${known ? 'failed' : 'unknown'},reason=${known ? e.message : 'Check the provider inbox before responding'} where id=${event.id}`
    }
  }
}
export async function recover() {
  const expiring =
    await sql`select channel,generation from mychats.channels where token_secret is not null and instagram_login is distinct from 'unified' and expires<now()+interval '8 hours'`
  for (const { channel, generation } of expiring) {
    try {
      await renewToken(channel)
    } catch {
      await sql`update mychats.channels set issue='Token refresh failed. Reconnect.' where channel=${channel} and generation=${generation}`
    }
  }
  await drain()
}

// An explicitly requested, limited import. Does not enter the matcher, update a DM
// deadline or queue a send. Preserve original times and existing decisions on rescan.
export async function discover(account: string, post: string, items: Record<string, any>[]) {
  const now = Date.now()
  const candidates = items.flatMap((item) => {
    const actor = item.from?.id
    const occurred = Date.parse(item.timestamp)
    if (
      !actor ||
      String(actor) === account ||
      !item.id ||
      !Number.isFinite(occurred) ||
      occurred > now - 3600000 ||
      occurred < now - 30 * day
    )
      return []
    return [
      {
        person: String(actor),
        label: item.from.username || String(actor),
        external: String(item.id),
        body: String(item.text ?? '').slice(0, 10000),
        occurred: new Date(occurred).toISOString(),
      },
    ]
  })
  return await sql.begin(async (tx) => {
    const [current] =
      await tx`select account from mychats.channels where channel='instagram' and account=${account} and token_secret is not null for share`
    if (!current) throw new Problem('Account changed. Refresh the workspace.')
    // One thread upsert per person. A rescan does not change existing decisions
    // or create a new reply window. Use RETURNING to see newly created threads.
    const imported = await tx`
      with input as (
        select * from jsonb_to_recordset(${JSON.stringify(candidates)}::text::jsonb)
          as x(person text,label text,external text,body text,occurred timestamptz)
      ), people as (
        insert into mychats.threads as t(channel,account,person,label,destination,updated)
        select distinct on(person) 'instagram',${account},person,label,person,occurred
          from input order by person,occurred desc,external
        on conflict(channel,account,person) do update set updated=greatest(t.updated,excluded.updated)
        returning id,person
      )
      insert into mychats.events(thread,external,kind,media,body,occurred,status,reason)
        select p.id,i.external,'comment',${post},i.body,i.occurred,'skipped','Imported for review'
        from input i join people p using(person)
      on conflict(thread,kind,external) do nothing returning id`
    return {
      scanned: items.length,
      added: imported.length,
      skipped: items.length - candidates.length,
      known: candidates.length - imported.length,
    }
  })
}
