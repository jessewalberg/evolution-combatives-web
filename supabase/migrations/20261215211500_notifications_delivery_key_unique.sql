begin;

with ranked as (
    select
        id,
        row_number() over (
            partition by user_id, (metadata->>'delivery_key')
            order by created_at asc, id asc
        ) as rn
    from public.notifications
    where metadata is not null
      and (metadata->>'delivery_key') is not null
)
delete from public.notifications as n
using ranked as r
where n.id = r.id
  and r.rn > 1;

create unique index if not exists notifications_user_id_delivery_key_idx
    on public.notifications (user_id, (metadata->>'delivery_key'))
    where metadata is not null and (metadata->>'delivery_key') is not null;

commit;
