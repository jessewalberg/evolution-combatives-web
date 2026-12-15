begin;

create table if not exists public.answer_templates (
    id uuid primary key default gen_random_uuid(),
    title text not null check (btrim(title) <> ''),
    content text not null check (btrim(content) <> ''),
    category text not null default 'general',
    usage_count integer not null default 0 check (usage_count >= 0)
);
create index if not exists answer_templates_usage on public.answer_templates (usage_count desc);

create table if not exists public.response_metrics (
    id uuid primary key default gen_random_uuid(),
    admin_id uuid not null references public.profiles(id) on delete cascade,
    question_id uuid not null references public.questions(id) on delete cascade,
    template_used uuid references public.answer_templates(id) on delete set null,
    response_time_minutes integer not null check (response_time_minutes >= 0),
    created_at timestamptz not null default now()
);
create index if not exists response_metrics_admin on public.response_metrics (admin_id, created_at);
create index if not exists response_metrics_question on public.response_metrics (question_id);
create index if not exists response_metrics_template on public.response_metrics (template_used);

alter table public.answer_templates enable row level security;
alter table public.response_metrics enable row level security;
revoke all on public.answer_templates, public.response_metrics from public, anon, authenticated;
grant select on public.answer_templates to authenticated;
grant insert (admin_id, question_id, template_used, response_time_minutes) on public.response_metrics to authenticated;

drop policy if exists qa_read_templates on public.answer_templates;
create policy qa_read_templates on public.answer_templates for select to authenticated
    using ((select public.current_user_has_admin_role(array['super_admin', 'content_admin', 'support_admin'])));
drop policy if exists qa_write_metrics on public.response_metrics;
create policy qa_write_metrics on public.response_metrics for insert to authenticated
    with check (admin_id = (select auth.uid()) and
        (select public.current_user_has_admin_role(array['super_admin', 'content_admin', 'support_admin'])));

-- No client UPDATE grant or read-modify-write race.
create or replace function public.count_qa_template_use() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    update public.answer_templates set usage_count = usage_count + 1 where id = new.template_used;
    return new;
end;
$$;
revoke all on function public.count_qa_template_use() from public, anon, authenticated;
drop trigger if exists count_qa_template_use on public.response_metrics;
create trigger count_qa_template_use after insert on public.response_metrics
    for each row when (new.template_used is not null) execute function public.count_qa_template_use();

commit;
