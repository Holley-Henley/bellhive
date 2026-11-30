-- bellhive99.com - release notes for Nov 29, 2026 (paste into Supabase > SQL Editor > Run)
-- Safe to re-run: an existing ver is updated instead of duplicated.

insert into public.release_notes (ver, items) values
('261129.01', jsonb_build_array(
  'Music Library: a big Play panel under the tiles plays everything the current tab shows (library, genre, artist and search), in that tab''s sort order.',
  'Music Library: Shuffle and Repeat (Off / All / One song) are remembered in your browser and match the player bar''s buttons.',
  'Music Library: shuffle mixes the whole list; the Queue window shows only the songs around the one playing.'
)),
('261129.02', jsonb_build_array(
  'Music Library: the player''s play/pause and previous/next buttons were blank (missing icons); they now show solid play, pause, previous and next symbols.',
  'Music Library: the big panel button is now a (+) - "Add current selections to playlist and play" adds what is shown to the end of the playlist and plays it.'
))
on conflict (ver) do update set items = excluded.items;
