begin;

create table if not exists public.notifications (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references public.profiles(id) on delete cascade,
    title text not null,
    message text not null,
    type text not null,
    category text not null,
    metadata jsonb not null,
    read boolean not null default false,
    created_at timestamptz not null default now()
);
create table if not exists public.system_logs (
    id uuid primary key default gen_random_uuid(),
    level text not null,
    category text not null,
    message text not null,
    metadata jsonb not null,
    created_at timestamptz not null default now()
);
create table if not exists public.webhook_logs (
    id uuid primary key default gen_random_uuid(),
    cloudflare_video_id text not null,
    event_type text not null,
    resolution text,
    error_code text,
    error_message text,
    success boolean not null,
    created_at timestamptz not null default now()
);

alter table public.notifications enable row level security;
alter table public.system_logs enable row level security;
alter table public.webhook_logs enable row level security;
revoke all on public.notifications, public.system_logs, public.webhook_logs from public, anon, authenticated;
grant select, insert on public.notifications, public.system_logs, public.webhook_logs to service_role;
grant select, update (read) on public.notifications to authenticated;
drop policy if exists stream_notice_owner on public.notifications;
create policy stream_notice_owner on public.notifications to authenticated
    using (user_id = (select auth.uid()) and (select public.current_user_admin_role()) is not null);
commit;
