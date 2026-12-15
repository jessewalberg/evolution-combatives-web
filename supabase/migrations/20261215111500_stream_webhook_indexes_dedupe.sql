begin;

alter table public.webhook_logs
    add column if not exists delivery_key text;

create index if not exists notifications_user_id_created_at_idx
    on public.notifications (user_id, created_at desc);

create index if not exists webhook_logs_cloudflare_video_id_created_at_idx
    on public.webhook_logs (cloudflare_video_id, created_at desc);

create unique index if not exists webhook_logs_delivery_key_success_idx
    on public.webhook_logs (delivery_key)
    where delivery_key is not null and success = true;

commit;
