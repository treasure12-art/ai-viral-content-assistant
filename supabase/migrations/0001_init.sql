-- AI爆款内容分析助手 V2：Supabase 初始化（在 Supabase 控制台 SQL Editor 执行一次）
-- 表：records（历史/样本池/收藏/工作流统一记录，payload 为 jsonb）
-- 安全：启用 RLS，每人只能读写 user_id = auth.uid() 的行。

create table if not exists public.records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  type text not null check (type in ('workflow', 'analysis', 'note', 'favorite')),
  payload jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists records_user_created_idx
  on public.records (user_id, created_at desc);
create index if not exists records_user_type_idx
  on public.records (user_id, type, created_at desc);

alter table public.records enable row level security;

drop policy if exists "records_select_own" on public.records;
create policy "records_select_own" on public.records
  for select using (auth.uid() = user_id);

drop policy if exists "records_insert_own" on public.records;
create policy "records_insert_own" on public.records
  for insert with check (auth.uid() = user_id);

drop policy if exists "records_update_own" on public.records;
create policy "records_update_own" on public.records
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "records_delete_own" on public.records;
create policy "records_delete_own" on public.records
  for delete using (auth.uid() = user_id);

-- 可选：用量事件表（记录昂贵调用，用于额度审计/成本分析；服务端当前用内存限流，
-- 多实例部署时可改为写此表或 Redis。RLS 同样按用户隔离。）
create table if not exists public.usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete cascade,
  bucket text not null,
  created_at timestamptz not null default now()
);

create index if not exists usage_events_user_created_idx
  on public.usage_events (user_id, created_at desc);

alter table public.usage_events enable row level security;

drop policy if exists "usage_select_own" on public.usage_events;
create policy "usage_select_own" on public.usage_events
  for select using (auth.uid() = user_id);

drop policy if exists "usage_insert_own" on public.usage_events;
create policy "usage_insert_own" on public.usage_events
  for insert with check (auth.uid() = user_id);
