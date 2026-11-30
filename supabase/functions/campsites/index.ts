// bellhive99.com - campsites edge function (CAMPSITES)
//
// Pulls the "listed" details of federal campgrounds from recreation.gov's official RIDB API
// (https://ridb.recreation.gov) into the campsites schema. Our own observations are never
// written over: RIDB data goes into the ridb / ridb_* columns, and lat / lon / phone are only
// filled where we have nothing. Sites RIDB lists that we have never rated are added (empty
// apart from the listed data), so a campground shows its whole layout.
//
//   status                                  -> { ridb_key: true/false, can_edit }
//   ridb_search { campground_id | query, state? } -> RIDB campgrounds that could be this one
//   ridb_link { campground_id, facility_id }      -> remember the match ('' clears it)
//   ridb_auto { campground_id }             -> search and link only a clear match
//   ridb_sync { campground_id }             -> fetch the linked facility + every campsite, save them
// Every action needs Campsites - edit (ADMIN > Permissions) or the Admin role.
//
// Secret: RIDB_API_KEY (Project Settings > Edge Functions > Secrets).
// RIDB allows about 50 requests a minute; the page calls one campground at a time.
// Deploy with "Verify JWT" OFF - the function checks the caller itself.
//
// SPLITTING OFF: the only bellhive-specific code is canEdit() (profiles / user_permissions).
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const RIDB = 'https://ridb.recreation.gov/api/v1';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NOT_CAMPSITE = /management|picnic|shelter|day use|parking|anchorage|zone/i;

/* '039' -> '39', 'A001' -> 'A1', 't32' -> 'T32'; anything else is kept as posted */
export function siteKey(name: unknown): string {
  const s = String(name ?? '').trim().toUpperCase().replace(/^(SITE|CAMPSITE)\s*#?\s*/, '');
  const m = s.match(/^([A-Z]{0,3})0*(\d+)([A-Z]?)$/);
  return m ? m[1] + m[2] + m[3] : s;
}
/* 'Clear Creek Recreation Area' / 'CLEAR CREEK (AL)' -> 'clear creek' */
const core = (s: unknown) => String(s ?? '').toLowerCase()
  .replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9 ]/g, ' ')
  .replace(/\b(campground|campgrounds|camp ground|recreation area|rec area|park|state park|day use|area|the|cg)\b/g, ' ')
  .replace(/\s+/g, ' ').trim();
const miles = (a: number, b: number, c: number, d: number) => {
  const r = (x: number) => (x * Math.PI) / 180, R = 3958.8;
  const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const strip = (html: unknown) => String(html ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

async function ridb(path: string, key: string, params: Record<string, string | number> = {}) {
  const u = new URL(RIDB + path);
  Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, String(v)));
  for (let tries = 0; ; tries++) {
    const r = await fetch(u, { headers: { apikey: key, accept: 'application/json' } });
    if (r.status === 429 && tries < 3) { await wait(3000 * (tries + 1)); continue; }
    if (r.status === 401 || r.status === 403) throw new Error('recreation.gov refused the RIDB_API_KEY (' + r.status + ').');
    if (!r.ok) throw new Error('recreation.gov answered ' + r.status + ' for ' + path);
    return await r.json();
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  let secret = '';
  try { secret = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}')['default'] || ''; } catch { /* fall back */ }
  if (!secret) secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!secret) return json({ error: 'Server keys are not configured.' }, 500);
  const admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
  const db = admin.schema('campsites');

  // ---- who is calling, and may they edit campsites? ----
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return json({ error: 'Not signed in.' }, 401);
  const { data: who, error: whoErr } = await admin.auth.getUser(jwt);
  if (whoErr || !who?.user) return json({ error: 'Not signed in.' }, 401);
  async function canEdit(uid: string) {
    const { data: me } = await admin.from('profiles').select('active, role').eq('id', uid).single();
    if (!me || !me.active) return false;
    if (me.role === 'admin') return true;
    const { data: p } = await admin.from('user_permissions').select('permissions').eq('user_id', uid).maybeSingle();
    return !!(p && p.permissions && p.permissions.campsites_edit === true);
  }
  const editor = await canEdit(who.user.id);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty */ }
  const action = String(body.action || '');
  const key = Deno.env.get('RIDB_API_KEY') || '';
  if (action === 'status') return json({ ridb_key: !!key, can_edit: editor });
  if (!editor) return json({ error: 'You need Campsites - edit to do that.' }, 403);
  if (!key) return json({ error: 'RIDB_API_KEY is not set (Project Settings > Edge Functions > Secrets).' }, 500);

  const getCg = async (id: unknown) => {
    const { data, error } = await db.from('campgrounds').select('*').eq('id', String(id || '')).single();
    if (error || !data) throw new Error('No such campground.');
    return data;
  };

  /* candidates: by name in the state, plus anything within 10 miles if we know where it is */
  async function search(cg: { name?: string; state?: string; lat?: number; lon?: number } | null, query?: string, state?: string) {
    const name = core(query || cg?.name);
    const st = state || cg?.state || '';
    const seen = new Map<string, any>();
    const add = (list: any[]) => list.forEach((f) => { if (f && f.FacilityID && !seen.has(f.FacilityID)) seen.set(f.FacilityID, f); });
    if (name) add((await ridb('/facilities', key, { query: name, ...(st ? { state: st } : {}), limit: 50 })).RECDATA || []);
    if (cg?.lat != null && cg?.lon != null) add((await ridb('/facilities', key, { latitude: cg.lat, longitude: cg.lon, radius: 10, limit: 50 })).RECDATA || []);
    const words = name.split(' ').filter(Boolean);
    return [...seen.values()]
      .filter((f) => /campground/i.test(f.FacilityTypeDescription || ''))
      .map((f) => {
        const fn = core(f.FacilityName);
        const hit = words.length ? words.filter((w) => fn.split(' ').includes(w)).length / words.length : 0;
        const d = cg?.lat != null && f.FacilityLatitude ? miles(cg.lat!, cg.lon!, f.FacilityLatitude, f.FacilityLongitude) : null;
        return { facility_id: String(f.FacilityID), name: f.FacilityName, type: f.FacilityTypeDescription, reservable: !!f.Reservable,
          lat: f.FacilityLatitude || null, lon: f.FacilityLongitude || null, miles: d == null ? null : Math.round(d * 10) / 10,
          name_match: Math.round(hit * 100), url: 'https://www.recreation.gov/camping/campgrounds/' + f.FacilityID };
      })
      .sort((a, b) => b.name_match - a.name_match || (a.miles ?? 999) - (b.miles ?? 999))
      .slice(0, 12);
  }

  try {
    if (action === 'ridb_search') {
      const cg = body.campground_id ? await getCg(body.campground_id) : null;
      return json({ candidates: await search(cg, body.query ? String(body.query) : undefined, body.state ? String(body.state) : undefined) });
    }

    if (action === 'ridb_link') {
      const cg = await getCg(body.campground_id);
      const fid = String(body.facility_id || '').trim();
      if (fid && !/^\d+$/.test(fid)) return json({ error: 'Bad facility id.' }, 400);
      const { error } = await db.from('campgrounds').update({ ridb_facility_id: fid || null }).eq('id', cg.id);
      if (error) throw error;
      return json({ ok: true, facility_id: fid || null });
    }

    if (action === 'ridb_auto') {
      const cg = await getCg(body.campground_id);
      if (cg.ridb_facility_id) return json({ linked: true, facility_id: cg.ridb_facility_id, already: true });
      const c = await search(cg);
      // clear match: every word of our name in theirs, and (if we know where both are) within 5 miles;
      // and no second candidate that is just as good
      const good = c.filter((x) => x.name_match === 100 && (x.miles == null || x.miles <= 5));
      if (good.length === 1) {
        const { error } = await db.from('campgrounds').update({ ridb_facility_id: good[0].facility_id }).eq('id', cg.id);
        if (error) throw error;
        return json({ linked: true, facility_id: good[0].facility_id, name: good[0].name, candidates: c.slice(0, 5) });
      }
      return json({ linked: false, reason: good.length ? 'more than one clear match' : 'no clear match', candidates: c.slice(0, 5) });
    }

    if (action === 'ridb_sync') {
      const cg = await getCg(body.campground_id);
      if (!cg.ridb_facility_id) return json({ error: 'Link this campground to recreation.gov first.' }, 400);
      const fid = cg.ridb_facility_id;
      const f = await ridb('/facilities/' + fid, key, { full: 'true' });
      const listed = {
        facility_id: fid, name: f.FacilityName || null, type: f.FacilityTypeDescription || null,
        description: strip(f.FacilityDescription).slice(0, 4000) || null, directions: strip(f.FacilityDirections).slice(0, 2000) || null,
        phone: f.FacilityPhone || null, email: f.FacilityEmail || null, reservable: !!f.Reservable, reservation_url: f.FacilityReservationURL || null,
        stay_limit: f.StayLimit || null, ada: f.FacilityAdaAccess || null, lat: f.FacilityLatitude || null, lon: f.FacilityLongitude || null,
        url: 'https://www.recreation.gov/camping/campgrounds/' + fid,
        media: (f.MEDIA || []).filter((m: any) => m.URL && /image/i.test(m.MediaType || 'image')).slice(0, 20).map((m: any) => ({ url: m.URL, title: m.Title || '' })),
      };
      const cgPatch: Record<string, unknown> = { ridb: listed, ridb_synced_at: new Date().toISOString() };
      if (cg.lat == null && listed.lat) { cgPatch.lat = listed.lat; cgPatch.lon = listed.lon; }
      if (!cg.phone && listed.phone) cgPatch.phone = listed.phone;
      { const { error } = await db.from('campgrounds').update(cgPatch).eq('id', cg.id); if (error) throw error; }

      // every campsite, 50 at a time
      const sites: any[] = [];
      for (let offset = 0; offset < 5000; offset += 50) {
        const page = await ridb('/facilities/' + fid + '/campsites', key, { limit: 50, offset });
        const list = page.RECDATA || [];
        sites.push(...list);
        const total = page.METADATA?.RESULTS?.TOTAL_COUNT ?? 0;
        if (!list.length || sites.length >= total) break;
        await wait(400);
      }
      const { data: ours, error: oursErr } = await db.from('sites').select('id, site, lat, lon').eq('campground_id', cg.id);
      if (oursErr) throw oursErr;
      const byKey = new Map((ours || []).map((s: any) => [siteKey(s.site), s]));
      const now = new Date().toISOString();
      let matched = 0, added = 0, photos = 0, skipped = 0;
      const media: any[] = [];
      // not campsites: host / staff sites, picnic areas, shelters, day use
      const camp = sites.filter((s) => !NOT_CAMPSITE.test(String(s.CampsiteType || '')) && !/^X+\d*$/i.test(String(s.CampsiteName || '')));
      skipped = sites.length - camp.length;
      // '62D' (double site) matches our '62' when nothing else claims 62
      const bases = new Map<string, number>();
      camp.forEach((s) => { const b = siteKey(s.CampsiteName).replace(/(\d)[A-Z]$/, '$1'); bases.set(b, (bases.get(b) || 0) + 1); });
      for (const s of camp) {
        let k = siteKey(s.CampsiteName);
        if (!k) continue;
        const base = k.replace(/(\d)[A-Z]$/, '$1');
        if (!byKey.has(k) && base !== k && byKey.has(base) && bases.get(base) === 1) k = base;
        const attrs: Record<string, string> = {};
        (s.ATTRIBUTES || []).forEach((a: any) => { if (a.AttributeName) attrs[a.AttributeName] = a.AttributeValue; });
        const r = {
          campsite_id: String(s.CampsiteID), name: s.CampsiteName, type: s.CampsiteType || null, loop: s.Loop || null,
          use: s.TypeOfUse || null, accessible: !!s.CampsiteAccessible, reservable: !!s.CampsiteReservable,
          lat: s.CampsiteLatitude || null, lon: s.CampsiteLongitude || null, attributes: attrs,
          equipment: (s.PERMITTEDEQUIPMENT || []).map((e: any) => ({ name: e.EquipmentName, max_length: e.MaxLength })),
          url: 'https://www.recreation.gov/camping/campsites/' + s.CampsiteID,
        };
        const mine = byKey.get(k);
        const patch: Record<string, unknown> = { ridb_campsite_id: r.campsite_id, ridb: r, ridb_synced_at: now };
        let id: string;
        if (mine) {
          if (mine.lat == null && r.lat) { patch.lat = r.lat; patch.lon = r.lon; }
          const { error } = await db.from('sites').update(patch).eq('id', mine.id);
          if (error) throw error;
          id = mine.id; matched++;
        } else {
          const { data, error } = await db.from('sites').insert({ campground_id: cg.id, site: k, lat: r.lat, lon: r.lon, ...patch }).select('id').single();
          if (error) throw error;
          id = data.id; added++;
          byKey.set(k, { id, site: k });
        }
        (s.ENTITYMEDIA || []).filter((m: any) => m.URL).slice(0, 6).forEach((m: any) => media.push({
          campground_id: cg.id, site_id: id, site_label: k, source: 'ridb', source_key: String(m.EntityMediaID || m.URL),
          file_name: m.Title || null, thumb_url: m.URL, medium_url: m.URL, large_url: m.URL, web_url: r.url, width: m.Width || null, height: m.Height || null,
        }));
      }
      for (let k = 0; k < media.length; k += 200) {
        const { error } = await db.from('photos').upsert(media.slice(k, k + 200), { onConflict: 'source,source_key' });
        if (error) throw error;
      }
      photos = media.length;
      return json({ ok: true, facility: listed.name, campsites: camp.length, skipped, matched, added, photos });
    }

    return json({ error: 'Unknown action: ' + action }, 400);
  } catch (e) {
    return json({ error: (e as Error).message || String(e) }, 500);
  }
});
