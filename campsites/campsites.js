/* ============================================================
 * bellhive99.com - campsites/campsites.js
 * CAMPSITES: campgrounds, the campsites we rated, photos, and recreation.gov's listed details.
 * Talks to the outside world only through CS.data / CS.ui (campsites/data.js).
 *
 *   Campgrounds tab  one card per campground (visited first, best rated first)
 *   Sites tab        every campsite everywhere, filtered by what matters most to us:
 *                    privacy, shade and distance to the bathroom
 *   Map tab          every campground we have a location for
 *   #cg=<id>         one campground: facts, its site map, its sites (same filters)
 * A site opens in a window: photos, our notes, recreation.gov's listing; editors can change
 * our notes (recreation.gov's part is read-only and refreshed from there).
 * ============================================================ */
(function () {
  const { el, toast, modal } = CS.ui;
  const root = document.getElementById('cs');
  const acts = document.getElementById('cs-acts');
  const h1 = document.getElementById('cs-h1');

  const SHADE = ['none', 'partial', 'mostly', 'full'];
  const SHADE_LABEL = { none: 'No shade', partial: 'Partial shade', mostly: 'Mostly shaded', full: 'Full shade' };
  const PRIVACY_LABEL = { 1: 'Open', 2: 'A little', 3: 'Partly private', 4: 'Private', 5: 'Secluded' };
  const SORTS = {
    rating: { label: 'Best rated', fn: (a, b) => (b.rating || 0) - (a.rating || 0) || privacyScore(b) - privacyScore(a) || siteCmp(a, b) },
    privacy: { label: 'Most private', fn: (a, b) => privacyScore(b) - privacyScore(a) || (b.rating || 0) - (a.rating || 0) || siteCmp(a, b) },
    bathroom: { label: 'Closest bathroom', fn: (a, b) => (a.bathroom_distance_ft ?? 1e9) - (b.bathroom_distance_ft ?? 1e9) || siteCmp(a, b) },
    site: { label: 'Site number', fn: (a, b) => cgName(a).localeCompare(cgName(b)) || siteCmp(a, b) },
  };
  const S = {
    me: null, cgs: [], sites: [], photos: [], cgById: new Map(), sitesByCg: new Map(), photosBySite: new Map(), photosByCg: new Map(),
    view: 'campgrounds', q: '', state: '',
    f: { stars: 0, privacy: 0, shade: 0, bath: 0, water: false, photos: false, seen: true }, sort: 'rating', limit: 120,
  };
  const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null'); localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } };
  (function () {
    const p = store('bh-campsites') || {};
    if (['campgrounds', 'sites', 'map'].includes(p.view)) S.view = p.view;
    if (p.f) Object.assign(S.f, p.f);
    if (SORTS[p.sort]) S.sort = p.sort;
    if (typeof p.state === 'string') S.state = p.state;
  })();
  const remember = () => store('bh-campsites', { view: S.view, f: S.f, sort: S.sort, state: S.state });

  /* ---------- helpers ---------- */
  const ico = (n) => el('i', { class: 'ti ti-' + n, 'aria-hidden': 'true' });
  const plural = (n, one, many) => n.toLocaleString('en-US') + ' ' + (n === 1 ? one : many || one + 's');
  const fail = (e) => { console.error(e); toast(e.message || String(e), 'error'); };
  const cgName = (s) => (S.cgById.get(s.campground_id) || {}).name || s.campground_id;
  const siteCmp = (a, b) => String(a.site).localeCompare(String(b.site), 'en', { numeric: true });
  function stars(r) {
    if (r == null) return '';
    const full = Math.floor(r), half = r - full >= 0.5;
    return '★'.repeat(full) + (half ? '½' : '') + '☆'.repeat(Math.max(0, 5 - full - (half ? 1 : 0)));
  }
  const starEl = (r, cls) => (r == null ? null : el('span', { class: 'cs-stars ' + (cls || ''), title: r + ' of 5' }, stars(r)));
  const attr = (s, ...names) => { const a = (s.ridb && s.ridb.attributes) || {}; for (const n of names) if (a[n] != null && a[n] !== '') return a[n]; return null; };

  /* privacy 0..5 from whatever we wrote down */
  function privacyScore(s) {
    if (s.privacy) return s.privacy;
    if (s.privacy_degrees != null) return Math.round((s.privacy_degrees / 360) * 5 * 2) / 2;
    if (s.privacy_sides && s.privacy_sides.length) return Math.min(5, s.privacy_sides.length * 1.5);
    return 0;
  }
  function privacyText(s) {
    if (s.privacy) return PRIVACY_LABEL[s.privacy];
    if (s.privacy_degrees != null) return s.privacy_degrees + '° screened';
    if (s.privacy_sides && s.privacy_sides.length) return 'Private ' + s.privacy_sides.join(', ');
    return null;
  }
  /* shade: ours, else recreation.gov's yes / no */
  function shadeOf(s) {
    if (s.shade) return { v: s.shade, listed: false };
    const a = attr(s, 'Shade');
    if (a) return { v: /^y|full/i.test(a) ? 'mostly' : /part/i.test(a) ? 'partial' : /^n/i.test(a) ? 'none' : null, listed: true, raw: a };
    return { v: null };
  }
  const waterOf = (s) => (s.on_water ? 'On the water' : attr(s, 'Proximity to Water') || (s.water_access ? 'Water access' : null));
  function powerOf(s) {
    if (s.power_amps) return s.power_amps + ' amp';
    if (s.power === true) return 'Power';
    if (s.power === false) return 'No power';
    const a = attr(s, 'Electricity Hookup');
    return a ? (/^n/i.test(a) ? 'No power' : a + (/\d$/.test(a) ? ' amp' : '')) : null;
  }
  const ourPhotos = (s) => (S.photosBySite.get(s.id) || []).filter((p) => p.source !== 'ridb');
  const showable = (list) => list.filter((p) => p.medium_url || p.large_url || p.thumb_url);
  const seen = (s) => s.rating != null || !!s.notes || !!s.pro || ourPhotos(s).length > 0;

  /* ---------- data ---------- */
  async function load() {
    const d = await CS.data.load();
    S.cgs = d.campgrounds; S.sites = d.sites; S.photos = d.photos;
    index();
  }
  function index() {
    S.cgById = new Map(S.cgs.map((c) => [c.id, c]));
    S.sitesByCg = new Map(); S.photosBySite = new Map(); S.photosByCg = new Map();
    S.sites.forEach((s) => { if (!S.sitesByCg.has(s.campground_id)) S.sitesByCg.set(s.campground_id, []); S.sitesByCg.get(s.campground_id).push(s); });
    const order = { smugmug: 0, upload: 1, dropbox: 2, ridb: 3 };
    S.photos.sort((a, b) => (order[a.source] - order[b.source]) || String(a.taken_at || '').localeCompare(String(b.taken_at || '')) || String(a.file_name || '').localeCompare(String(b.file_name || '')));
    S.photos.forEach((p) => {
      if (p.site_id) { if (!S.photosBySite.has(p.site_id)) S.photosBySite.set(p.site_id, []); S.photosBySite.get(p.site_id).push(p); }
      if (!S.photosByCg.has(p.campground_id)) S.photosByCg.set(p.campground_id, []);
      S.photosByCg.get(p.campground_id).push(p);
    });
    S.cgs.forEach((c) => {
      const sites = S.sitesByCg.get(c.id) || [];
      const rated = sites.filter((s) => s.rating != null);
      c._rated = rated.length;
      c._best = rated.length ? Math.max(...rated.map((s) => Number(s.rating))) : null;
      c._sites = sites.length;
      c._photos = (S.photosByCg.get(c.id) || []).filter((p) => p.source !== 'ridb').length;
      const pics = showable(S.photosByCg.get(c.id) || []);
      // cover: a photo from the best rated site we have pictures of, else any
      const best = rated.slice().sort((a, b) => b.rating - a.rating).find((s) => showable(ourPhotos(s)).length);
      c._cover = (best && showable(ourPhotos(best))[0]) || pics.find((p) => p.source !== 'ridb') || pics[0] || null;
    });
    S.sites.forEach((s) => { s.rating = s.rating == null ? null : Number(s.rating); });
  }
  const states = () => [...new Set(S.cgs.map((c) => c.state).filter(Boolean))].sort();

  /* ---------- filtering ---------- */
  const words = () => S.q.toLowerCase().split(/\s+/).filter(Boolean);
  function cgsShown() {
    const w = words();
    return S.cgs.filter((c) => (!S.state || c.state === S.state) && w.every((x) => [c.name, c.state, c.owner, c.notes].join(' ').toLowerCase().includes(x)))
      .sort((a, b) => (b.visited === true) - (a.visited === true) || (b._best || 0) - (a._best || 0) || b._photos - a._photos || a.name.localeCompare(b.name));
  }
  function sitesShown(list) {
    const f = S.f, w = words();
    return list.filter((s) => {
      const c = S.cgById.get(s.campground_id) || {};
      if (S.state && c.state !== S.state && !S.openCg) return false;
      if (f.seen && !seen(s)) return false;
      if (f.stars && !(s.rating >= f.stars)) return false;
      if (f.privacy && privacyScore(s) < f.privacy) return false;
      if (f.shade) { const sh = shadeOf(s).v; if (!sh || SHADE.indexOf(sh) < f.shade) return false; }
      if (f.bath && !(s.bathroom_distance_ft != null && s.bathroom_distance_ft <= f.bath)) return false;
      if (f.water && !waterOf(s)) return false;
      if (f.photos && !showable(S.photosBySite.get(s.id) || []).length) return false;
      if (w.length && !w.every((x) => [c.name, s.site, s.pro, s.con, s.notes, s.ridb && s.ridb.loop].join(' ').toLowerCase().includes(x))) return false;
      return true;
    }).sort(SORTS[S.sort].fn);
  }

  /* ---------- page ---------- */
  function renderHead() {
    acts.innerHTML = '';
    const search = el('input', { type: 'search', class: 'lb-search', placeholder: S.openCg ? 'Search this campground…' : 'Search campgrounds and sites…', value: S.q });
    let t = null;
    search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { S.q = search.value; S.limit = 120; renderBody(); }, 150); });
    if (!S.openCg) {
      acts.append(el('select', { class: 'ty-select', 'aria-label': 'State', onchange: (e) => { S.state = e.target.value; remember(); renderBody(); } },
        el('option', { value: '' }, 'All states'), states().map((s) => el('option', { value: s, selected: s === S.state }, s))));
    }
    acts.append(search);
  }

  function renderStats() {
    const box = document.getElementById('cs-stats');
    if (!box) return;
    const visited = S.cgs.filter((c) => c.visited === true).length;
    const rated = S.sites.filter((s) => s.rating != null);
    const ours = S.photos.filter((p) => p.source !== 'ridb').length;
    const listed = S.sites.filter((s) => s.ridb).length;
    box.replaceChildren(el('div', { class: 'ty-tiles' },
      tile('Campgrounds', S.cgs.length, visited + ' visited'),
      tile('Sites rated', rated.length, rated.filter((s) => s.rating >= 4.5).length + ' rated 4½ or 5'),
      tile('Our photos', ours.toLocaleString('en-US'), plural(new Set(S.photos.filter((p) => p.site_id && p.source !== 'ridb').map((p) => p.site_id)).size, 'site') + ' pictured'),
      tile('recreation.gov', plural(S.cgs.filter((c) => c.ridb_facility_id).length, 'campground'), listed.toLocaleString('en-US') + ' listed sites')));
  }
  const tile = (label, value, sub) => el('div', { class: 'ty-tile' }, el('div', { class: 'ty-tile-label' }, label), el('div', { class: 'ty-tile-val' }, String(value)), el('div', { class: 'ty-tile-sub' }, sub || ' '));

  function renderBody() {
    const body = document.getElementById('cs-body');
    if (!body) return;
    body.innerHTML = '';
    if (S.openCg) return renderCampground(body, S.cgById.get(S.openCg));
    h1.textContent = 'Campgrounds';
    const tab = (k, label, icon, n) => el('button', { type: 'button', class: S.view === k ? 'on' : '', onclick: () => { S.view = k; S.limit = 120; remember(); renderBody(); } },
      ico(icon), label + (n != null ? ' ' : ''), n != null ? el('span', { class: 'ty-sub' }, n.toLocaleString('en-US')) : null);
    const cgs = cgsShown();
    const sites = S.view === 'sites' ? sitesShown(S.sites) : null;
    body.append(el('div', { class: 'cs-bar' },
      el('div', { class: 'cs-tabs' }, tab('campgrounds', 'Campgrounds', 'tent', cgs.length), tab('sites', 'Find a site', 'map-pin', sites ? sites.length : null), tab('map', 'Map', 'map', null))));
    if (S.view === 'campgrounds') body.append(cgGrid(cgs));
    else if (S.view === 'sites') { body.append(filterBar(true)); body.append(siteGrid(sites, true)); }
    else body.append(bigMap(cgs));
  }

  function cgGrid(list) {
    if (!list.length) return el('div', { class: 'bh-card bh-empty' }, 'No campgrounds match.');
    return el('div', { class: 'cs-grid' }, list.map((c) => el('div', { class: 'cs-card', role: 'button', tabindex: '0', onclick: () => openCg(c.id), onkeydown: (e) => { if (e.key === 'Enter') openCg(c.id); } },
      el('div', { class: 'cs-cover' }, c._cover ? el('img', { src: c._cover.medium_url || c._cover.thumb_url, alt: '', loading: 'lazy' }) : ico('tent'),
        c.visited === true ? el('span', { class: 'cs-flag ok' }, 'Visited') : c.visited === false ? el('span', { class: 'cs-flag' }, 'Not yet') : null,
        c.ridb_facility_id ? el('span', { class: 'cs-flag rg', title: 'Listed on recreation.gov' }, 'rec.gov') : null),
      el('div', { class: 'cs-card-body' },
        el('div', { class: 'cs-card-title' }, c.name),
        el('div', { class: 'ty-sub' }, [c.state, c.owner].filter(Boolean).join(' · ') || ' '),
        el('div', { class: 'cs-card-meta' }, c._best != null ? starEl(c._best) : null,
          el('span', { class: 'ty-sub' }, [c._rated ? plural(c._rated, 'site') + ' rated' : null, c._photos ? plural(c._photos, 'photo') : null].filter(Boolean).join(' · ') || (c._sites ? plural(c._sites, 'site') : 'No notes yet')))))));
  }

  function filterBar(all) {
    const f = S.f;
    const sel = (key, label, opts) => el('select', { class: 'ty-select', 'aria-label': label, onchange: (e) => { f[key] = Number(e.target.value); S.limit = 120; remember(); renderBody(); } },
      opts.map(([v, t]) => el('option', { value: v, selected: f[key] === v }, t)));
    const chk = (key, label, title) => el('label', { class: 'cs-chk', title }, el('input', { type: 'checkbox', checked: f[key], onchange: (e) => { f[key] = e.target.checked; S.limit = 120; remember(); renderBody(); } }), label);
    return el('div', { class: 'cs-filters' },
      sel('privacy', 'Privacy', [[0, 'Privacy: any'], [2.5, 'Privacy: some'], [3.5, 'Privacy: private'], [4.5, 'Privacy: secluded']]),
      sel('shade', 'Shade', [[0, 'Shade: any'], [1, 'Shade: partial+'], [2, 'Shade: mostly+'], [3, 'Shade: full']]),
      sel('bath', 'Bathroom', [[0, 'Bathroom: any'], [100, 'Bathroom: ≤ 100 ft'], [200, 'Bathroom: ≤ 200 ft'], [300, 'Bathroom: ≤ 300 ft']]),
      sel('stars', 'Rating', [[0, 'Rating: any'], [3, '3★ and up'], [4, '4★ and up'], [4.5, '4½★ and up'], [5, '5★ only']]),
      chk('water', 'On the water'), chk('photos', 'Has photos'),
      chk('seen', all ? 'Only sites we saw' : 'Only sites we saw', 'Hide sites that are only listed on recreation.gov'),
      el('span', { class: 'sp' }),
      el('select', { class: 'ty-select', 'aria-label': 'Sort', onchange: (e) => { S.sort = e.target.value; remember(); renderBody(); } },
        Object.keys(SORTS).map((k) => el('option', { value: k, selected: k === S.sort }, 'Sort: ' + SORTS[k].label))));
  }

  function siteGrid(list, showCg) {
    if (!list.length) return el('div', { class: 'bh-card bh-empty' }, 'No sites match. Try loosening the filters' + (S.f.seen ? ', or untick "Only sites we saw"' : '') + '.');
    const shown = list.slice(0, S.limit);
    return el('div', null,
      el('div', { class: 'cs-count' }, plural(list.length, 'site')),
      el('div', { class: 'cs-sites' }, shown.map((s) => siteCard(s, showCg))),
      list.length > shown.length ? el('div', { class: 'lb-more' }, el('button', { class: 'bh-btn', type: 'button', onclick: () => { S.limit += 240; renderBody(); } }, 'Show more (' + (list.length - shown.length) + ' left)')) : null);
  }
  function siteCard(s, showCg) {
    const pics = showable(S.photosBySite.get(s.id) || []);
    const p = pics.find((x) => x.source !== 'ridb') || pics[0];
    const sh = shadeOf(s), pv = privacyText(s), w = waterOf(s), pw = powerOf(s);
    return el('div', { class: 'cs-site', role: 'button', tabindex: '0', onclick: () => openSite(s), onkeydown: (e) => { if (e.key === 'Enter') openSite(s); } },
      el('div', { class: 'cs-site-pic' }, p ? el('img', { src: p.thumb_url || p.medium_url, alt: '', loading: 'lazy' }) : ico('photo-off'),
        pics.length > 1 ? el('span', { class: 'cs-pic-n' }, ico('photo'), pics.length) : null),
      el('div', { class: 'cs-site-body' },
        el('div', { class: 'cs-site-title' }, el('b', null, 'Site ' + s.site), starEl(s.rating)),
        showCg ? el('div', { class: 'ty-sub' }, cgName(s)) : (s.ridb && s.ridb.loop ? el('div', { class: 'ty-sub' }, s.ridb.loop) : null),
        el('div', { class: 'cs-tags' },
          pv ? el('span', { class: 'cs-tag pv' }, ico('eye-off'), pv) : null,
          sh.v ? el('span', { class: 'cs-tag sh' + (sh.listed ? ' listed' : ''), title: sh.listed ? 'recreation.gov: Shade ' + sh.raw : '' }, ico('trees'), SHADE_LABEL[sh.v]) : null,
          s.bathroom_distance_ft != null ? el('span', { class: 'cs-tag bt' }, ico('toilet-paper'), s.bathroom_distance_ft + ' ft') : null,
          w ? el('span', { class: 'cs-tag wt' }, ico('ripple'), w) : null,
          pw ? el('span', { class: 'cs-tag' }, ico('plug'), pw) : null),
        s.pro || s.con ? el('div', { class: 'cs-procon' }, s.pro ? el('span', { class: 'pro' }, '+ ' + s.pro) : null, s.con ? el('span', { class: 'con' }, '− ' + s.con) : null) : null));
  }

  /* ---------- one campground ---------- */
  function openCg(id) { location.hash = 'cg=' + encodeURIComponent(id); }
  function route() {
    const m = location.hash.match(/^#cg=(.+)$/);
    const id = m ? decodeURIComponent(m[1]) : null;
    S.openCg = id && S.cgById.has(id) ? id : null;
    S.q = ''; S.limit = 120;
    renderHead(); renderBody();
    window.scrollTo(0, 0);
  }

  function renderCampground(body, c) {
    h1.textContent = c.name;
    const L = c.ridb || {};
    const sites = S.sitesByCg.get(c.id) || [];
    const yesNo = (v) => (v === true ? 'Yes' : v === false ? 'No' : null);
    const facts = [
      ['State', c.state], ['Run by', c.owner], ['Fee', c.fee], ['Power', yesNo(c.power)], ['Water', yesNo(c.water)],
      ['Reservations', yesNo(c.reservations) || (c.ridb_facility_id ? (L.reservable ? 'Yes - recreation.gov' : 'No') : null)],
      ['Phone', c.phone], ['Stay limit', L.stay_limit],
    ].filter(([, v]) => v);
    const cover = c._cover;
    body.append(
      el('div', { class: 'cs-back' }, el('button', { class: 'bh-btn sm', type: 'button', onclick: () => { location.hash = ''; } }, ico('arrow-left'), 'All campgrounds')),
      el('div', { class: 'bh-card cs-cg' },
        el('div', { class: 'cs-cg-cover' }, cover ? el('img', { src: cover.large_url || cover.medium_url, alt: '' }) : ico('tent')),
        el('div', { class: 'cs-cg-info' },
          el('div', { class: 'cs-cg-flags' },
            c.visited === true ? el('span', { class: 'cs-flag ok' }, 'Visited') : c.visited === false ? el('span', { class: 'cs-flag' }, 'Not visited yet') : null,
            c._best != null ? starEl(c._best, 'lg') : null),
          el('dl', { class: 'cs-facts' }, facts.flatMap(([k, v]) => [el('dt', null, k), el('dd', null, String(v))])),
          c.notes ? el('p', { class: 'cs-notes' }, c.notes) : null,
          el('div', { class: 'cs-cg-acts' },
            c.ridb_facility_id ? el('a', { class: 'bh-btn sm', href: L.url || ('https://www.recreation.gov/camping/campgrounds/' + c.ridb_facility_id), target: '_blank', rel: 'noopener' }, ico('external-link'), 'recreation.gov') : null,
            c.lat != null ? el('a', { class: 'bh-btn sm', href: 'https://www.google.com/maps/dir/?api=1&destination=' + c.lat + ',' + c.lon, target: '_blank', rel: 'noopener' }, ico('route'), 'Directions') : null,
            S.me.edit ? el('button', { class: 'bh-btn sm', type: 'button', onclick: () => editCampground(c) }, ico('pencil'), 'Edit') : null,
            S.me.edit ? el('button', { class: 'bh-btn sm', type: 'button', onclick: () => recGov(c) }, ico('world-download'), c.ridb_facility_id ? 'Refresh from recreation.gov' : 'Find on recreation.gov') : null),
          c.docs && c.docs.length ? el('div', { class: 'ty-sub lb-wrap cs-docs' }, ico('file-type-pdf'), ' In Dropbox (Camping\\Camp Grounds\\CampGrounds): ' + c.docs.map((d) => d.split('\\').pop()).join(', ')) : null)),
      L.description ? el('details', { class: 'bh-card cs-desc' }, el('summary', null, 'About this campground (recreation.gov)'), el('p', null, L.description), L.directions ? el('p', { class: 'ty-sub lb-wrap' }, 'Directions: ' + L.directions) : null) : null);
    const mapped = sites.filter((s) => s.lat != null);
    if (mapped.length) body.append(siteMap(c, mapped));
    if (!sites.length) { body.append(el('div', { class: 'bh-card bh-empty' }, 'No sites written down here yet.')); return; }
    body.append(filterBar(false), siteGrid(sitesShown(sites), false));
  }

  /* ---------- maps (Leaflet, loaded the first time a map is shown) ---------- */
  let leaflet = null;
  function needLeaflet() {
    if (leaflet) return leaflet;
    leaflet = new Promise((res, rej) => {
      const css = el('link', { rel: 'stylesheet', href: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css' });
      const js = el('script', { src: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js' });
      js.onload = () => res(window.L); js.onerror = () => { leaflet = null; rej(new Error('The map could not load.')); };
      document.head.append(css, js);
    });
    return leaflet;
  }
  function mapBox(cls, draw) {
    const box = el('div', { class: 'cs-map ' + (cls || '') }, el('div', { class: 'bh-empty' }, 'Loading map…'));
    needLeaflet().then((L) => { box.innerHTML = ''; const m = L.map(box, { scrollWheelZoom: false }); L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m); draw(L, m); setTimeout(() => m.invalidateSize(), 50); })
      .catch((e) => { box.replaceChildren(el('div', { class: 'bh-empty' }, e.message)); });
    return box;
  }
  const dot = (L, color, size) => L.divIcon({ className: 'cs-dot', html: '<span style="background:' + color + ';width:' + size + 'px;height:' + size + 'px"></span>', iconSize: [size, size] });
  function bigMap(list) {
    const pts = list.filter((c) => c.lat != null && c.lon != null);
    const missing = list.length - pts.length;
    return el('div', null,
      mapBox('lg', (L, m) => {
        const b = [];
        pts.forEach((c) => {
          const color = c.visited === true ? (c._best >= 4.5 ? '#1e7e4a' : '#e9a21f') : '#948a77';
          const pop = el('div', { class: 'cs-pop' }, el('b', null, c.name), el('div', null, [c.state, c.owner].filter(Boolean).join(' · ')),
            c._best != null ? el('div', { class: 'cs-stars' }, stars(c._best)) : null,
            el('button', { class: 'bh-btn sm', type: 'button', onclick: () => openCg(c.id) }, 'Open'));
          L.marker([c.lat, c.lon], { icon: dot(L, color, 16), title: c.name }).bindPopup(pop).addTo(m);
          b.push([c.lat, c.lon]);
        });
        if (b.length) m.fitBounds(b, { padding: [30, 30] }); else m.setView([33.5, -86], 6);
      }),
      el('div', { class: 'cs-legend ty-sub' }, el('span', { class: 'k g' }), 'Visited, a 4½–5★ site', el('span', { class: 'k y' }), 'Visited', el('span', { class: 'k n' }), 'Not visited / not sure',
        missing ? el('span', null, ' · ' + plural(missing, 'campground') + ' without a location') : null));
  }
  function siteMap(c, mapped) {
    return mapBox('', (L, m) => {
      const b = [];
      mapped.forEach((s) => {
        const color = s.rating >= 4.5 ? '#1e7e4a' : s.rating != null ? '#e9a21f' : seen(s) ? '#5f8fbf' : '#b9b2a3';
        const pop = el('div', { class: 'cs-pop' }, el('b', null, 'Site ' + s.site), s.rating != null ? el('div', { class: 'cs-stars' }, stars(s.rating)) : null,
          el('button', { class: 'bh-btn sm', type: 'button', onclick: () => openSite(s) }, 'Open'));
        L.marker([s.lat, s.lon], { icon: dot(L, color, s.rating != null ? 14 : 10), title: 'Site ' + s.site }).bindPopup(pop).addTo(m);
        b.push([s.lat, s.lon]);
      });
      m.fitBounds(b, { padding: [25, 25], maxZoom: 17 });
    });
  }

  /* ---------- one site ---------- */
  function openSite(s) {
    const c = S.cgById.get(s.campground_id) || {};
    const all = showable(S.photosBySite.get(s.id) || []);
    const dropbox = (S.photosBySite.get(s.id) || []).filter((p) => p.source === 'dropbox').length;
    let i = 0;
    const big = el('img', { class: 'cs-big', alt: '' });
    const cap = el('div', { class: 'ty-sub cs-cap' });
    const thumbs = el('div', { class: 'cs-thumbs' });
    const show = (k) => {
      i = (k + all.length) % all.length;
      const p = all[i];
      big.src = p.large_url || p.medium_url || p.thumb_url;
      cap.replaceChildren((i + 1) + ' of ' + all.length + ' · ' + (p.source === 'ridb' ? 'recreation.gov' : 'our photo') + (p.taken_at ? ' · ' + new Date(p.taken_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '') + ' ',
        p.web_url ? el('a', { class: 'bh-link', href: p.web_url, target: '_blank', rel: 'noopener' }, p.source === 'smugmug' ? 'Open in SmugMug' : 'Open') : '');
      [...thumbs.children].forEach((t, k2) => t.classList.toggle('on', k2 === i));
    };
    all.forEach((p, k) => thumbs.append(el('img', { src: p.thumb_url || p.medium_url, alt: '', loading: 'lazy', onclick: () => show(k) })));
    const gallery = all.length ? el('div', { class: 'cs-gallery' },
      el('div', { class: 'cs-big-wrap' }, big,
        all.length > 1 ? el('button', { class: 'cs-nav prev', type: 'button', 'aria-label': 'Previous photo', onclick: () => show(i - 1) }, ico('chevron-left')) : null,
        all.length > 1 ? el('button', { class: 'cs-nav next', type: 'button', 'aria-label': 'Next photo', onclick: () => show(i + 1) }, ico('chevron-right')) : null),
      cap, all.length > 1 ? thumbs : null) : el('div', { class: 'cs-nopic' }, ico('photo-off'), 'No photos of this site' + (dropbox ? ' online - ' + plural(dropbox, 'photo') + ' in Dropbox (Ultimate Campgrounds)' : '') + '.');

    const yes = (v) => (v === true ? 'Yes' : v === false ? 'No' : null);
    const sh = shadeOf(s);
    const ours = [
      ['Rating', s.rating != null ? stars(s.rating) + '  (' + s.rating + ')' : null],
      ['Would stay', s.would_stay], ['Good', s.pro], ['Not so good', s.con],
      ['Privacy', [s.privacy ? s.privacy + ' of 5 - ' + PRIVACY_LABEL[s.privacy] : null, s.privacy_degrees != null ? s.privacy_degrees + '° screened' : null,
        s.privacy_sides && s.privacy_sides.length ? 'private ' + s.privacy_sides.join(', ') : null,
        s.privacy_screening && s.privacy_screening.length ? 'by ' + s.privacy_screening.join(', ') : null,
        s.privacy_neighbor_ft != null ? 'neighbors ' + s.privacy_neighbor_ft + ' ft' : null, s.privacy_seasonal].filter(Boolean).join(' · ') || null],
      ['Shade', [s.shade ? SHADE_LABEL[s.shade] : null, s.shade_morning ? 'morning: ' + s.shade_morning : null, s.shade_midday ? 'midday: ' + s.shade_midday : null,
        s.shade_afternoon ? 'afternoon: ' + s.shade_afternoon : null, s.shade_pad ? 'tent pad: ' + s.shade_pad : null, s.shade_living ? 'living area: ' + s.shade_living : null, s.canopy].filter(Boolean).join(' · ') || null],
      ['Bathroom', s.bathroom_distance_ft != null ? s.bathroom_distance_ft + ' ft' : null],
      ['Water', [s.on_water ? 'on the water' : null, s.water_access ? 'water access' : null].filter(Boolean).join(', ') || null],
      ['Kids / dogs / hammocks', [yes(s.kid_friendly) && 'kids: ' + yes(s.kid_friendly), yes(s.dog_friendly) && 'dogs: ' + yes(s.dog_friendly), yes(s.hammock_trees) && 'hammock trees: ' + yes(s.hammock_trees)].filter(Boolean).join(' · ') || null],
      ['Hookups', [s.power_amps ? s.power_amps + ' amp' : yes(s.power) && 'power: ' + yes(s.power), yes(s.water_hookup) && 'water: ' + yes(s.water_hookup), yes(s.sewer) && 'sewer: ' + yes(s.sewer)].filter(Boolean).join(' · ') || null],
      ['Layout', [s.tent_pad && 'tent pad: ' + s.tent_pad, s.pad_surface && 'pad: ' + s.pad_surface, s.deck ? 'deck' : null, s.fire_pit ? 'fire pit' : null, s.picnic_table ? 'picnic table' : null,
        s.pull_through ? 'pull-through' : s.back_in ? 'back-in' : null].filter(Boolean).join(' · ') || null],
      ['Notes', s.notes],
    ].filter(([, v]) => v);
    const R = s.ridb;
    const listed = R ? Object.entries(R.attributes || {}).filter(([, v]) => v != null && v !== '').sort(([a], [b]) => a.localeCompare(b)) : [];
    const m = modal({
      title: c.name + ' · Site ' + s.site, wide: true,
      body: [gallery,
        el('div', { class: 'cs-cols' },
          el('div', null, el('h3', { class: 'cs-h3' }, 'Our notes'),
            ours.length ? el('dl', { class: 'cs-facts' }, ours.flatMap(([k, v]) => [el('dt', null, k), el('dd', null, v)])) : el('div', { class: 'ty-sub' }, 'Nothing written down yet.'),
            !s.shade && sh.listed ? el('div', { class: 'ty-sub lb-wrap' }, 'recreation.gov lists shade: ' + sh.raw) : null),
          R ? el('div', null, el('h3', { class: 'cs-h3' }, 'Listed on recreation.gov'),
            el('dl', { class: 'cs-facts' },
              [['Type', R.type], ['Loop', R.loop], ['Accessible', R.accessible ? 'Yes' : null],
                ['Equipment', (R.equipment || []).map((e) => e.name + (e.max_length ? ' (' + e.max_length + ' ft)' : '')).join(', ') || null]]
                .concat(listed).filter(([, v]) => v).flatMap(([k, v]) => [el('dt', null, k), el('dd', null, String(v))])),
            el('a', { class: 'bh-link', href: R.url, target: '_blank', rel: 'noopener' }, 'See / book on recreation.gov')) : null)],
      buttons: [S.me.edit ? { label: 'Edit our notes', onClick: (close) => { close(); editSite(s); } } : null, { label: 'Close', primary: true }].filter(Boolean),
    });
    if (all.length) {
      show(0);
      const key = (e) => { if (!m.overlay.isConnected) return document.removeEventListener('keydown', key); if (e.key === 'ArrowRight') show(i + 1); if (e.key === 'ArrowLeft') show(i - 1); };
      document.addEventListener('keydown', key);
    }
  }

  /* ---------- editing (Campsites - edit) ---------- */
  function editSite(s) {
    const F = {};
    const txt = (k, ph) => (F[k] = el('input', { value: s[k] ?? '', placeholder: ph || '' }));
    const num = (k, ph) => (F[k] = el('input', { type: 'number', min: 0, value: s[k] ?? '', placeholder: ph || '' }));
    const pick = (k, opts) => (F[k] = el('select', null, opts.map(([v, t]) => el('option', { value: v, selected: String(s[k] ?? '') === String(v) }, t))));
    const tri = (k) => pick(k, [['', '—'], ['true', 'Yes'], ['false', 'No']]);
    const shadeSel = (k) => pick(k, [['', '—'], ...SHADE.map((v) => [v, v])]);
    const boxes = (k, opts) => { F[k] = opts.map((o) => el('input', { type: 'checkbox', value: o, checked: (s[k] || []).includes(o) })); return el('div', { class: 'cs-boxes' }, F[k].map((b) => el('label', null, b, b.value))); };
    F.notes = el('textarea', { rows: 3, class: 'ty-notes' }); F.notes.value = s.notes || '';
    const field = (label, input) => el('label', { class: 'bh-field' }, el('span', null, label), input);
    const ratings = [['', '—']]; for (let r = 1; r <= 5; r += 0.5) ratings.push([r, stars(r) + ' ' + r]);
    const err = el('div', { class: 'bh-err' });
    modal({
      title: 'Edit Site ' + s.site + ' · ' + cgName(s), wide: true,
      body: [
        el('div', { class: 'cs-form' },
          field('Rating', pick('rating', ratings)), field('Would stay again', pick('would_stay', [['', '—'], ['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']])),
          field('Good', txt('pro', 'e.g. Privacy, on water')), field('Not so good', txt('con', 'e.g. Far from bathroom'))),
        el('h3', { class: 'cs-h3' }, 'Privacy'),
        el('div', { class: 'cs-form' },
          field('Overall', pick('privacy', [['', '—'], ...Object.entries(PRIVACY_LABEL).map(([v, t]) => [v, v + ' - ' + t])])),
          field('Degrees screened (0–360)', num('privacy_degrees')), field('Nearest neighbor (ft)', num('privacy_neighbor_ft')),
          field('Seasonal change', txt('privacy_seasonal', 'e.g. opens up in winter'))),
        field('Private sides', boxes('privacy_sides', ['left', 'front', 'right', 'back'])),
        field('Screened by', boxes('privacy_screening', ['brush', 'trees', 'separation', 'topography', 'water'])),
        el('h3', { class: 'cs-h3' }, 'Shade and bathroom'),
        el('div', { class: 'cs-form' },
          field('Overall', shadeSel('shade')), field('Morning', shadeSel('shade_morning')), field('Midday', shadeSel('shade_midday')), field('Afternoon', shadeSel('shade_afternoon')),
          field('Tent pad', shadeSel('shade_pad')), field('Living area', shadeSel('shade_living')), field('Canopy', txt('canopy', 'pine, hardwood…')), field('Bathroom (ft)', num('bathroom_distance_ft'))),
        el('h3', { class: 'cs-h3' }, 'The site'),
        el('div', { class: 'cs-form' },
          field('On the water', tri('on_water')), field('Water access', tri('water_access')), field('Kid friendly', tri('kid_friendly')), field('Dog friendly', tri('dog_friendly')),
          field('Hammock trees', tri('hammock_trees')), field('Fire pit', tri('fire_pit')), field('Picnic table', tri('picnic_table')), field('Deck', tri('deck')),
          field('Power', tri('power')), field('Amps', num('power_amps')), field('Water hookup', tri('water_hookup')), field('Sewer', tri('sewer')),
          field('Pull-through', tri('pull_through')), field('Back-in', tri('back_in')), field('Tent pad', txt('tent_pad', 'gravel, sand…')), field('Pad surface', txt('pad_surface'))),
        field('Notes', F.notes), err],
      buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async (close) => {
        const patch = {};
        for (const [k, inp] of Object.entries(F)) {
          if (Array.isArray(inp)) { patch[k] = inp.filter((b) => b.checked).map((b) => b.value); continue; }
          const v = inp.value.trim();
          if (inp.tagName === 'SELECT' && (v === 'true' || v === 'false')) patch[k] = v === 'true';
          else if (inp.type === 'number' || k === 'rating' || k === 'privacy') patch[k] = v === '' ? null : Number(v);
          else patch[k] = v === '' ? null : v;
        }
        if (patch.privacy_degrees != null && (patch.privacy_degrees < 0 || patch.privacy_degrees > 360)) { err.textContent = 'Degrees screened must be 0 to 360.'; return; }
        try {
          const row = await CS.data.saveSite(s.id, patch);
          Object.assign(s, row); s.rating = s.rating == null ? null : Number(s.rating);
          index(); close(); toast('Saved', 'ok'); renderStats(); renderBody(); openSite(s);
        } catch (e) { err.textContent = e.message; }
      } }],
    });
  }

  function editCampground(c) {
    const F = {
      name: el('input', { value: c.name }), visited: el('select', null, [['', 'Not sure'], ['true', 'Yes'], ['false', 'No']].map(([v, t]) => el('option', { value: v, selected: String(c.visited ?? '') === v }, t))),
      fee: el('input', { value: c.fee || '' }), phone: el('input', { value: c.phone || '' }), owner: el('input', { value: c.owner || '' }),
      lat: el('input', { type: 'number', step: 'any', value: c.lat ?? '' }), lon: el('input', { type: 'number', step: 'any', value: c.lon ?? '' }), notes: el('textarea', { rows: 3, class: 'ty-notes' }),
    };
    F.notes.value = c.notes || '';
    const err = el('div', { class: 'bh-err' });
    const field = (label, input) => el('label', { class: 'bh-field' }, el('span', null, label), input);
    modal({
      title: 'Edit ' + c.name, wide: true,
      body: [el('div', { class: 'cs-form' }, field('Name', F.name), field('Visited', F.visited), field('Run by', F.owner), field('Fee', F.fee), field('Phone', F.phone),
        field('Latitude', F.lat), field('Longitude', F.lon)), field('Notes', F.notes), err],
      buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async (close) => {
        if (!F.name.value.trim()) { err.textContent = 'A campground needs a name.'; return; }
        const n = (v) => (v === '' ? null : Number(v));
        const patch = { name: F.name.value.trim(), visited: F.visited.value === '' ? null : F.visited.value === 'true', owner: F.owner.value.trim() || null, fee: F.fee.value.trim() || null,
          phone: F.phone.value.trim() || null, lat: n(F.lat.value), lon: n(F.lon.value), notes: F.notes.value.trim() || null };
        try { Object.assign(c, await CS.data.saveCampground(c.id, patch)); index(); close(); toast('Saved', 'ok'); renderStats(); renderBody(); }
        catch (e) { err.textContent = e.message; }
      } }],
    });
  }

  /* recreation.gov: find + link, or refresh what is linked */
  function recGov(c) {
    const out = el('div', { class: 'cs-rg' });
    const msg = el('div', { class: 'ty-sub lb-wrap' });
    let m = null;
    const sync = async () => {
      msg.textContent = 'Pulling the listing and every campsite from recreation.gov… (up to a minute for big campgrounds)';
      out.innerHTML = '';
      try {
        const r = await CS.data.call('ridb_sync', { campground_id: c.id });
        msg.textContent = r.facility + ': ' + plural(r.campsites, 'campsite') + ' listed (' + r.matched + ' matched ours, ' + r.added + ' new' + (r.skipped ? ', ' + r.skipped + ' non-campsites skipped' : '') + '), ' + plural(r.photos, 'photo') + '.';
        await load(); renderStats(); renderBody();
      } catch (e) { msg.textContent = e.message; }
    };
    const search = async (q) => {
      msg.textContent = 'Searching recreation.gov…'; out.innerHTML = '';
      try {
        const r = await CS.data.call('ridb_search', q ? { query: q } : { campground_id: c.id });
        msg.textContent = r.candidates.length ? 'Pick the one that is this campground:' : 'Nothing found. Try other words.';
        out.replaceChildren(...r.candidates.map((x) => el('div', { class: 'cs-rg-item' },
          el('div', null, el('b', null, x.name), el('div', { class: 'ty-sub' }, [x.miles != null ? x.miles + ' mi away' : null, x.reservable ? 'reservable' : 'first come', 'id ' + x.facility_id].filter(Boolean).join(' · '))),
          el('a', { class: 'bh-link', href: x.url, target: '_blank', rel: 'noopener' }, 'View'),
          el('button', { class: 'bh-btn sm primary', type: 'button', onclick: async () => {
            try { await CS.data.call('ridb_link', { campground_id: c.id, facility_id: x.facility_id }); c.ridb_facility_id = x.facility_id; await sync(); } catch (e) { msg.textContent = e.message; }
          } }, 'This one'))));
      } catch (e) { msg.textContent = e.message; }
    };
    const q = el('input', { placeholder: 'Other words to search, e.g. "shaefer heard"' });
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') search(q.value.trim()); });
    m = modal({
      title: 'recreation.gov · ' + c.name, wide: true,
      body: [el('p', { class: 'bh-note' }, 'Listed details (hookups, pad size, RV length, map location, official photos) come from recreation.gov and are kept apart from our notes - nothing we wrote is ever changed.'),
        c.ridb_facility_id ? null : el('div', { class: 'cs-rg-q' }, q, el('button', { class: 'bh-btn', type: 'button', onclick: () => search(q.value.trim()) }, ico('search'), 'Search')),
        msg, out],
      buttons: [c.ridb_facility_id ? { label: 'Unlink', onClick: async () => {
        try { await CS.data.call('ridb_link', { campground_id: c.id, facility_id: '' }); c.ridb_facility_id = null; m.close(); toast('Unlinked - listed details stay until the next refresh', 'ok'); renderBody(); } catch (e) { fail(e); }
      } } : null, { label: 'Close', primary: true }].filter(Boolean),
    });
    if (c.ridb_facility_id) sync(); else search();
  }

  /* ---------- boot ---------- */
  (async function () {
    try {
      S.me = await CS.data.start();
      if (!S.me) return;
      if (!S.me.view) {
        root.replaceChildren(el('div', { class: 'bh-card bh-empty' }, el('b', null, 'Campsites is not turned on for your account.'), el('div', { class: 'ty-sub lb-wrap', style: 'margin-top:6px' }, 'An admin can turn it on under ADMIN › Permissions.')));
        return;
      }
      await load();
      root.replaceChildren(el('div', { id: 'cs-stats' }), el('div', { id: 'cs-body' }));
      renderStats();
      window.addEventListener('hashchange', route);
      route();
    } catch (e) {
      root.replaceChildren(el('div', { class: 'bh-alert' }, e.message || String(e)));
    }
  })();
})();
