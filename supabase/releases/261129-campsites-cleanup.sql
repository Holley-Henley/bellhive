-- bellhive99.com - campsites cleanup, Nov 29, 2026 (paste into Supabase > SQL Editor > Run)
-- Removes only rows that hold nothing of ours:
--   * "sites" the first recreation.gov pull added that are not campsites (host / management
--     sites, picnic pavilions, Amity's group shelters) and have no rating, notes or own photos
--   * the empty Georgia "Amity" campground (merged into Amity, AL)
-- Safe to re-run.

delete from campsites.photos p
 using campsites.sites s
 where p.site_id = s.id and p.source = 'ridb'
   and (s.ridb->>'type' ~* '(management|picnic|shelter)' or (s.campground_id = 'amity-al' and s.ridb is not null))
   and s.rating is null and s.notes is null
   and not exists (select 1 from campsites.photos o where o.site_id = s.id and o.source <> 'ridb');

delete from campsites.sites s
 where (s.ridb->>'type' ~* '(management|picnic|shelter)' or (s.campground_id = 'amity-al' and s.ridb is not null))
   and s.rating is null and s.notes is null
   and not exists (select 1 from campsites.photos o where o.site_id = s.id);

delete from campsites.campgrounds c
 where c.id = 'amity-ga'
   and not exists (select 1 from campsites.sites where campground_id = c.id)
   and not exists (select 1 from campsites.photos where campground_id = c.id);

select (select count(*) from campsites.campgrounds) campgrounds, (select count(*) from campsites.sites) sites, (select count(*) from campsites.photos) photos;
