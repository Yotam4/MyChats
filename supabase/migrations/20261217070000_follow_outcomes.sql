-- NULL means "reuse the current original". Old and duplicated rules need no backfill.
set local lock_timeout = '3s';
alter table mychats.rules
  add column after_follow_reply text
    check (after_follow_reply is null or
      (follow_gate in ('he','en') and btrim(after_follow_reply)<>''
       and octet_length(after_follow_reply)<=1000
       and (unlock_title is null or char_length(after_follow_reply)<=640)
       and (unlock_title is not null or unlock_url is null
            or octet_length(after_follow_reply || E'\n' || unlock_url)<=1000))),
  add column still_not_following_prompt text
    check (still_not_following_prompt is null or
      (follow_gate in ('he','en') and char_length(btrim(still_not_following_prompt)) between 1 and 160
       and octet_length(still_not_following_prompt)<=600));

-- Bound the retry and prior-request lookup to one conversation and campaign.
create index gate_checks on mychats.events(thread,rule_id,revision,gate_generation,finished)
  where gate_stage in ('follow','unknown') and status='accepted';
