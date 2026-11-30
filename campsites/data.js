/* ============================================================
 * bellhive99.com - campsites/data.js
 * The ONLY file in campsites/ that talks to bellhive (BH.*). Everything else uses CS.data and
 * CS.ui, so the app can be split off by replacing this one file (and campsites.can_view() /
 * can_edit() in supabase/campsites.sql).
 *
 *   CS.ui                    el / toast / modal
 *   await CS.data.start()    -> { user, admin, view, edit } or null (sent to sign in)
 *   await CS.data.load()     -> { campgrounds, sites, photos }
 *   CS.data.saveSite(id, patch) / CS.data.saveCampground(id, patch) -> the saved row
 *   CS.data.call(action, payload)   the campsites edge function (recreation.gov)
 * ============================================================ */
(function () {
  const CS = (window.CS = window.CS || {});
  CS.ui = BH.ui;
  const db = () => BH.sb.schema('campsites');

  async function all(table, cols, order) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db().from(table).select(cols).order(order).range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }

  CS.data = {
    async start() {
      const { user } = await BH.init();
      if (!user) { BH.requireLogin(); return null; }
      if (BH.loadPerms) await BH.loadPerms();
      const admin = BH.isAdmin();
      const can = (k) => !!(BH.perms && BH.perms[k] === true);
      if (BH.track) BH.track('campsites');
      return { user, admin, view: admin || can('campsites') || can('campsites_edit'), edit: admin || can('campsites_edit') };
    },
    async load() {
      try {
        const [campgrounds, sites, photos] = await Promise.all([
          all('campgrounds', '*', 'id'),
          all('sites', '*', 'id'),
          all('photos', 'id, campground_id, site_id, site_label, source, file_name, taken_at, thumb_url, medium_url, large_url, web_url, width, height', 'id'),
        ]);
        return { campgrounds, sites, photos };
      } catch (e) {
        if (/schema|not exposed|Invalid schema|PGRST106/i.test(e.message || '')) throw new Error('The campsites data is not reachable yet: add "campsites" under Supabase > Project Settings > Data API > Exposed schemas.');
        throw e;
      }
    },
    async saveSite(id, patch) {
      const { data, error } = await db().from('sites').update(patch).eq('id', id).select().single();
      if (error) throw error;
      return data;
    },
    async saveCampground(id, patch) {
      const { data, error } = await db().from('campgrounds').update(patch).eq('id', id).select().single();
      if (error) throw error;
      return data;
    },
    call(action, payload) { return BH.callFunction('campsites', Object.assign({ action }, payload)); },
  };
})();
