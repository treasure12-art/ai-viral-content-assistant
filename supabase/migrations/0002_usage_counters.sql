-- AI爆款内容分析助手 V2.1：跨实例持久化限流/额度计数
-- 在 Supabase 控制台 SQL Editor 执行一次（在 0001 之后）。
--
-- 设计：
-- - usage_counters 按 (key, window_start) 分桶计数，key 形如
--   "<user_id>:rate:<bucket>"（每分钟窗口）或 "<user_id>:quota:daily"（每天窗口，UTC）。
-- - consume_usage() 用 INSERT ... ON CONFLICT DO UPDATE 原子递增并返回新计数：
--   并发请求在同一行上串行化，每个请求拿到唯一递增计数，服务端只放行计数 ≤ 上限的请求，
--   因此多实例并发下也不会超扣放行。
-- - 函数为 security definer 以便写表，但强制校验 key 前缀 = auth.uid()，
--   登录用户只能给自己计数，无法刷别人的额度；表本身启用 RLS 且不开放直接读写策略。
-- - peek_usage() 只读当前计数（状态展示用），同样校验前缀。

create table if not exists public.usage_counters (
  key text not null,
  window_start timestamptz not null,
  count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (key, window_start)
);

alter table public.usage_counters enable row level security;
-- 不创建任何直接读写策略：普通用户无法直接访问此表，只能通过下方函数。

create or replace function public.consume_usage(p_key text, p_window_start timestamptz)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'consume_usage requires authentication';
  end if;
  if p_key not like auth.uid()::text || ':%' then
    raise exception 'usage key must be prefixed with your own user id';
  end if;
  insert into public.usage_counters (key, window_start, count, updated_at)
  values (p_key, p_window_start, 1, now())
  on conflict (key, window_start)
  do update set count = public.usage_counters.count + 1, updated_at = now()
  returning count into v_count;
  return v_count;
end;
$$;

create or replace function public.peek_usage(p_key text, p_window_start timestamptz)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'peek_usage requires authentication';
  end if;
  if p_key not like auth.uid()::text || ':%' then
    raise exception 'usage key must be prefixed with your own user id';
  end if;
  select count into v_count
  from public.usage_counters
  where key = p_key and window_start = p_window_start;
  return coalesce(v_count, 0);
end;
$$;

revoke all on function public.consume_usage(text, timestamptz) from public;
revoke all on function public.peek_usage(text, timestamptz) from public;
grant execute on function public.consume_usage(text, timestamptz) to authenticated;
grant execute on function public.peek_usage(text, timestamptz) to authenticated;

-- 可选清理：旧窗口计数行可定期删除（在 SQL Editor 手动或用 pg_cron）：
-- delete from public.usage_counters where window_start < now() - interval '7 days';
