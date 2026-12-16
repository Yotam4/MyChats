-- Existing drafts and active rules keep their exact message. A URL without
-- a label selects plain text. A labeled URL selects a single website button.
set local lock_timeout = '3s';
alter table mychats.rules
  add column unlock_url text,
  add column unlock_title text,
  add constraint unlock_link_scope check (
    (unlock_url is null and unlock_title is null) or
    (follow_gate in ('he','en') and unlock_url is not null
      and unlock_url ~* '^https://[^/[:space:]]' and char_length(unlock_url)<=2048
      and ((unlock_title is null and octet_length(reply || E'\n' || unlock_url)<=1000)
        or (unlock_title is not null and char_length(btrim(unlock_title)) between 1 and 20
          and char_length(reply)<=640)))
  );

-- Preserve the attempted message in the Inbox even after a rule edit.
alter table mychats.events add column unlock_button jsonb
  check (unlock_button is null or
    (gate_stage is not distinct from 'unlock' and kind='dm'
      and unlock_button @> '{"type":"web_url"}'::jsonb));
