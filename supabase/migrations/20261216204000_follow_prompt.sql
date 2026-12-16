set local lock_timeout = '3s';
alter table mychats.rules add column follow_prompt text
  check (follow_prompt is null or
    (follow_gate in ('he','en') and char_length(btrim(follow_prompt)) between 1 and 160
    and octet_length(follow_prompt) <= 600));
