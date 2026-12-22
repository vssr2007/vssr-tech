-- VSSR Tech Database Schema (Supabase Free Tier)
-- Run this entire script in Supabase -> SQL Editor -> New Query -> Run

-- 1. Enable UUID extension
create extension if not exists "pgcrypto";

-- 2. Admin helper table (insert your admin email below!)
create table if not exists public.admin_users (
  email text primary key
);

-- TODO: Replace with your real admin email before or after running:
insert into public.admin_users (email)
values ('vssrp2007@gmail.com')
on conflict (email) do nothing;

create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from public.admin_users
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

-- 3. Posts table (draft, published, scheduled)
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  category text not null check (category in ('AI', 'Research', 'Tech News')),
  status text not null default 'draft' check (status in ('draft', 'published', 'scheduled')),
  ai_generated boolean not null default false,
  publish_date date not null default current_date,
  read_time text not null default '3 min read',
  tldr text not null,
  body text not null,
  source_name text default '',
  source_url text default '',
  comments_enabled boolean not null default true,
  likes_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_posts_status_date on public.posts (status, publish_date desc);
create unique index if not exists idx_posts_source_url_unique on public.posts (source_url) where source_url is not null and source_url <> '';

-- 4. Comments table
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  author_name text not null,
  body text not null check (char_length(body) between 1 and 1500),
  created_at timestamptz not null default now()
);

create index if not exists idx_comments_post on public.comments (post_id, created_at desc);

-- 5. Per-user Likes table
create table if not exists public.likes (
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

-- Keep likes_count in sync automatically
create or replace function public.sync_likes_count()
returns trigger
language plpgsql
security definer
as $$
begin
  if (tg_op = 'INSERT') then
    update public.posts set likes_count = likes_count + 1 where id = new.post_id;
    return new;
  elsif (tg_op = 'DELETE') then
    update public.posts set likes_count = greatest(0, likes_count - 1) where id = old.post_id;
    return old;
  end if;
  return null;
end;
$$;

drop trigger if exists trg_sync_likes_count on public.likes;
create trigger trg_sync_likes_count
after insert or delete on public.likes
for each row execute function public.sync_likes_count();

-- 6. Per-user Bookmarks (Saved) table
create table if not exists public.bookmarks (
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

-- 7. Site settings table (single row id = 1)
create table if not exists public.site_settings (
  id integer primary key default 1 check (id = 1),
  invite_only boolean not null default false,
  invite_code text not null default 'family2026',
  updated_at timestamptz not null default now()
);

insert into public.site_settings (id, invite_only, invite_code)
values (1, false, 'family2026')
on conflict (id) do nothing;

-- 8. Row Level Security (RLS)
alter table public.admin_users enable row level security;
alter table public.posts enable row level security;
alter table public.comments enable row level security;
alter table public.likes enable row level security;
alter table public.bookmarks enable row level security;
alter table public.site_settings enable row level security;

-- admin_users: only admin can read
create policy "admin_users_read_admin" on public.admin_users
  for select using (public.is_admin());

-- posts: anyone can read published posts; admin has full access
create policy "posts_read_published" on public.posts
  for select using (
    status = 'published' and publish_date <= current_date
    or public.is_admin()
  );

create policy "posts_admin_insert" on public.posts
  for insert with check (public.is_admin());

create policy "posts_admin_update" on public.posts
  for update using (public.is_admin()) with check (public.is_admin());

create policy "posts_admin_delete" on public.posts
  for delete using (public.is_admin());

-- comments: anyone can read comments on published posts; signed-in users can comment when enabled; admin can delete any
create policy "comments_read_all" on public.comments
  for select using (
    exists (select 1 from public.posts p where p.id = post_id and (p.status = 'published' or public.is_admin()))
  );

create policy "comments_insert_reader" on public.comments
  for insert with check (
    auth.role() = 'authenticated'
    and exists (
      select 1 from public.posts p
      where p.id = post_id
        and p.status = 'published'
        and p.comments_enabled = true
    )
  );

create policy "comments_delete_owner_or_admin" on public.comments
  for delete using (public.is_admin() or auth.uid() = user_id);

-- likes: users manage only their own likes
create policy "likes_read_own" on public.likes
  for select using (auth.uid() = user_id);

create policy "likes_insert_own" on public.likes
  for insert with check (auth.uid() = user_id);

create policy "likes_delete_own" on public.likes
  for delete using (auth.uid() = user_id);

-- bookmarks: users manage only their own bookmarks
create policy "bookmarks_read_own" on public.bookmarks
  for select using (auth.uid() = user_id);

create policy "bookmarks_insert_own" on public.bookmarks
  for insert with check (auth.uid() = user_id);

create policy "bookmarks_delete_own" on public.bookmarks
  for delete using (auth.uid() = user_id);

-- site_settings: public can check invite_only flag (or use API); only admin updates
create policy "settings_read_all" on public.site_settings
  for select using (true);

create policy "settings_admin_update" on public.site_settings
  for update using (public.is_admin()) with check (public.is_admin());
