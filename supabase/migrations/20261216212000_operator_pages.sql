set local lock_timeout='3s';
create index rules_page on mychats.rules(priority desc,updated desc,id desc);
create index thread_messages_page on mychats.events(thread,created desc,id desc);
create index recovery_post_page on mychats.events(media,occurred desc,id desc)
  where kind='comment' and status not in ('queued','sending');
create index activity_status_page on mychats.events(status,created desc,id desc);
