-- bellhive99.com - CAMPSITES (campgrounds, rated campsites, photos)
-- Safe to re-run. Applied to the bellhive99 Supabase project on Nov 29, 2026.
--
-- BUILT TO BE SPLIT OFF: everything lives in its own schema `campsites`, with no foreign keys
-- outside it (user ids are plain uuids). The ONLY places that touch bellhive tables are
-- campsites.can_view() / campsites.can_edit() below - swap those two for a stand-alone app.
--
-- Two kinds of data per campground / site:
--   * our own observations (rating, privacy, shade by time of day, bathroom distance, ...)
--   * "listed" data from recreation.gov (RIDB) in the ridb jsonb columns - refreshed by the
--     campsites edge function, never written over our own fields.
--
-- Access (ADMIN > Permissions): `campsites` = can see, `campsites_edit` = can add / change.
-- Admins always can. The page reads it through the Data API, so `campsites` must be listed
-- under Project Settings > Data API > Exposed schemas.

create schema if not exists campsites;

/* ---------- campgrounds ---------- */
create table if not exists campsites.campgrounds (
  id               text primary key check (id ~ '^[a-z0-9-]+$'),   -- slug, e.g. 'deerlick-creek'
  name             text not null,
  state            text,
  owner            text,                     -- USDA Forest Service, US Army Corps of Engineers, ...
  lat              double precision,
  lon              double precision,
  visited          boolean,                  -- null = not sure
  fee              text,
  power            boolean,
  water            boolean,
  reservations     boolean,
  phone            text,
  notes            text,
  docs             jsonb not null default '[]'::jsonb,   -- Dropbox paths of maps / brochures (PDF)
  photo_folder     text,                     -- Dropbox folder under _Main\Camping\Camp Grounds\CampGrounds
  map_image        text,
  smugmug_albums   jsonb not null default '[]'::jsonb,   -- [{key, path}]
  ridb_facility_id text,                     -- recreation.gov facility id
  ridb             jsonb,                    -- listed campground details from RIDB
  ridb_synced_at   timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  updated_by       uuid default auth.uid()
);

/* ---------- campsites ---------- */
create table if not exists campsites.sites (
  id                   uuid primary key default gen_random_uuid(),
  campground_id        text not null references campsites.campgrounds (id) on update cascade on delete cascade,
  site                 text not null,          -- as posted: '39', 'A1', 'T32'
  -- overall
  rating               numeric(2,1) check (rating is null or (rating between 1 and 5 and rating * 2 = round(rating * 2))),  -- half stars
  would_stay           text check (would_stay in ('yes', 'maybe', 'no')),
  pro                  text,
  con                  text,
  notes                text,
  -- privacy (top priority)
  privacy              smallint check (privacy between 1 and 5),        -- 1 Open .. 5 Secluded
  privacy_degrees      smallint check (privacy_degrees between 0 and 360),  -- how much of the circle is screened
  privacy_screening    text[] not null default '{}',   -- brush, separation, topography, water, ...
  privacy_sides        text[] not null default '{}',   -- which sides are private: left, front, right, back
  privacy_neighbor_ft  integer check (privacy_neighbor_ft >= 0),
  privacy_seasonal     text,                   -- e.g. 'opens up in winter'
  -- shade (top priority): none / partial / mostly / full
  shade                text check (shade in ('none', 'partial', 'mostly', 'full')),
  shade_morning        text check (shade_morning in ('none', 'partial', 'mostly', 'full')),
  shade_midday         text check (shade_midday in ('none', 'partial', 'mostly', 'full')),
  shade_afternoon      text check (shade_afternoon in ('none', 'partial', 'mostly', 'full')),
  shade_pad            text check (shade_pad in ('none', 'partial', 'mostly', 'full')),
  shade_living         text check (shade_living in ('none', 'partial', 'mostly', 'full')),
  canopy               text,                   -- pine, hardwood, mixed, ...
  -- bathroom (very important)
  bathroom_distance_ft integer check (bathroom_distance_ft >= 0),
  -- liked extras
  kid_friendly         boolean,
  dog_friendly         boolean,
  hammock_trees        boolean,
  -- layout and hookups (as we found them)
  on_water             boolean,
  water_access         boolean,
  fire_pit             boolean,
  picnic_table         boolean,
  deck                 boolean,
  tent_pad             text,
  pad_surface          text,
  water_hookup         boolean,
  power                boolean,
  power_amps           smallint,
  sewer                boolean,
  back_in              boolean,
  pull_through         boolean,
  lat                  double precision,
  lon                  double precision,
  -- listed (recreation.gov)
  ridb_campsite_id     text,
  ridb                 jsonb,
  ridb_synced_at       timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  updated_by           uuid default auth.uid(),
  unique (campground_id, site)
);
create index if not exists sites_campground_idx on campsites.sites (campground_id);
-- for databases made before half stars / privacy sides / water access were added
alter table campsites.sites alter column rating type numeric(2,1);
alter table campsites.sites drop constraint if exists sites_rating_check;
alter table campsites.sites drop constraint if exists sites_rating_half;
alter table campsites.sites add constraint sites_rating_half check (rating is null or (rating between 1 and 5 and rating * 2 = round(rating * 2)));
alter table campsites.sites add column if not exists privacy_sides text[] not null default '{}';
alter table campsites.sites add column if not exists water_access boolean;

/* ---------- photos (references only - the files stay in SmugMug / Dropbox) ---------- */
create table if not exists campsites.photos (
  id             uuid primary key default gen_random_uuid(),
  campground_id  text not null references campsites.campgrounds (id) on update cascade on delete cascade,
  site_id        uuid references campsites.sites (id) on delete set null,   -- null = campground photo
  site_label     text,                        -- site id read from the file name
  source         text not null check (source in ('smugmug', 'dropbox', 'upload', 'ridb')),
  source_key     text not null,               -- SmugMug ImageKey / Dropbox path / ...
  album_key      text,
  file_name      text,
  taken_at       timestamptz,
  thumb_url      text,
  medium_url     text,
  large_url      text,
  web_url        text,
  width          integer,
  height         integer,
  created_at     timestamptz not null default now(),
  unique (source, source_key)
);
create index if not exists photos_campground_idx on campsites.photos (campground_id);
create index if not exists photos_site_idx on campsites.photos (site_id);

/* ---------- updated_at ---------- */
create or replace function campsites.touch()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end $$;
drop trigger if exists campgrounds_touch on campsites.campgrounds;
create trigger campgrounds_touch before update on campsites.campgrounds for each row execute function campsites.touch();
drop trigger if exists sites_touch on campsites.sites;
create trigger sites_touch before update on campsites.sites for each row execute function campsites.touch();

/* ---------- who can see / edit (the only bellhive-specific part) ---------- */
create or replace function campsites.can_view()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
     where p.id = auth.uid() and p.active
       and (p.role = 'admin'
            or coalesce((select (u.permissions ->> 'campsites')::boolean from public.user_permissions u where u.user_id = p.id), false)
            or coalesce((select (u.permissions ->> 'campsites_edit')::boolean from public.user_permissions u where u.user_id = p.id), false)));
$$;
create or replace function campsites.can_edit()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
     where p.id = auth.uid() and p.active
       and (p.role = 'admin'
            or coalesce((select (u.permissions ->> 'campsites_edit')::boolean from public.user_permissions u where u.user_id = p.id), false)));
$$;
revoke all on function campsites.can_view(), campsites.can_edit(), campsites.touch() from public, anon;
grant execute on function campsites.can_view(), campsites.can_edit() to authenticated;

/* ---------- row level security ---------- */
revoke all on schema campsites from public, anon;
grant usage on schema campsites to authenticated, service_role;
revoke all on all tables in schema campsites from anon, authenticated;
grant select, insert, update, delete on all tables in schema campsites to authenticated;
grant all on all tables in schema campsites to service_role;

alter table campsites.campgrounds enable row level security;
alter table campsites.sites enable row level security;
alter table campsites.photos enable row level security;

do $$
declare t text;
begin
  foreach t in array array['campgrounds', 'sites', 'photos'] loop
    execute format('drop policy if exists %1$s_read on campsites.%1$s', t);
    execute format('create policy %1$s_read on campsites.%1$s for select to authenticated using ((select campsites.can_view()))', t);
    execute format('drop policy if exists %1$s_write on campsites.%1$s', t);
    execute format('create policy %1$s_write on campsites.%1$s for all to authenticated using ((select campsites.can_edit())) with check ((select campsites.can_edit()))', t);
  end loop;
end $$;
