/* SHEREHE HUB: link previews + short redirects.
   /i/<event>/<guest>/<type>  -> the guest's invitation page (bots get a poster preview)
   /m/<event>                 -> the venue's Google Maps link (bots get the same poster preview)
   /c/<collection>            -> a photo collection (bots get the cover photo as preview)
   /r/<event>/<guest>/<type>/<y|n> -> one-tap RSVP: opens the invitation and saves the answer there (robots only get the preview)
   V127.87: /i/ previews show the guest's own card (generated-cards/<event>/og/<guest>.jpg) when the app saved one
   (link-preview robots see the event poster, title and venue name; never the map link)
   V127.92: /v/<slug> -> a provider page in the Event Marketplace (Soko la Sherehe); robots get the provider's photo, name and area */
const SB = 'https://ajxybsfhckdxzslpsnjb.supabase.co';
const KEY = 'sb_publishable_nCCKoniOySrH3SnxwEkupg_GfsmdBp5';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOT = /bot|crawl|spider|facebookexternalhit|facebot|whatsapp|telegram|slack|discord|twitter|linkedin|skype|embedly|preview|imessage|applebot|pinterest|viber|vkshare|google-read|bingpreview/i;
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function meta(e) {
  const r = await fetch(SB + '/rest/v1/rpc/get_public_event_meta', {
    method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_event_id: e })
  });
  if (!r.ok) return null;
  return await r.json();
}
async function colMeta(id) {
  const r = await fetch(SB + '/rest/v1/rpc/get_public_collection', {
    method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_id: id })
  });
  if (!r.ok) return null;
  const j = await r.json();
  return j && j.collection ? j.collection : null;
}
function safeHttp(u) { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch (e) { return ''; } }

async function vendor(req, res, slug, origin) {
  if (!/^[a-z0-9-]{3,60}$/i.test(slug)) { res.statusCode = 302; res.setHeader('Location', '/'); return res.end(); }
  const ua = String(req.headers['user-agent'] || '');
  const q = req.query || {};
  if (!(BOT.test(ua) || q.preview === '1')) {
    res.statusCode = 302; res.setHeader('Location', '/#soko/' + encodeURIComponent(slug)); res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Vary', 'User-Agent');
    return res.end();
  }
  let title = 'SHEREHE HUB \u2014 Soko la Sherehe', desc = 'Wahudumu wa sherehe kote Tanzania / Event services across Tanzania', img = origin + '/icon-512.png', big = false;
  try {
    const r = await fetch(SB + '/rest/v1/soko_vendors?select=business_name,region,district,about,cover_url,category_id&status=eq.approved&slug=eq.' + encodeURIComponent(slug) + '&limit=1', { headers: { apikey: KEY, Authorization: 'Bearer ' + KEY } });
    const j = r.ok ? await r.json() : [];
    const v = j && j[0];
    if (v) {
      let cat = '';
      try { const c = await fetch(SB + '/rest/v1/soko_categories?select=sw,en&id=eq.' + encodeURIComponent(v.category_id), { headers: { apikey: KEY, Authorization: 'Bearer ' + KEY } }); const cj = c.ok ? await c.json() : []; if (cj[0]) cat = cj[0].sw + ' / ' + cj[0].en; } catch (x) { /* no category name */ }
      title = String(v.business_name).slice(0, 80);
      desc = [cat, [v.region, v.district].filter(Boolean).join(', ')].filter(Boolean).join(' \u2014 ') + ' \u2014 SHEREHE HUB';
      const p = safeHttp(String(v.cover_url || '').replace(/_t\.jpg($|\?)/, '.jpg$1'));
      if (p) { img = p; big = true; }
    }
  } catch (x) { /* keep the default preview */ }
  const url = origin + '/v/' + encodeURIComponent(slug);
  const html = '<!doctype html><html lang="sw"><head><meta charset="utf-8"><title>' + esc(title) + '</title>' +
    '<meta property="og:type" content="website"><meta property="og:site_name" content="SHEREHE HUB TZ">' +
    '<meta property="og:title" content="' + esc(title) + '"><meta property="og:description" content="' + esc(desc) + '">' +
    '<meta property="og:url" content="' + esc(url) + '"><meta property="og:image" content="' + esc(img) + '">' +
    (big ? '' : '<meta property="og:image:width" content="512"><meta property="og:image:height" content="512">') +
    '<meta name="twitter:card" content="' + (big ? 'summary_large_image' : 'summary') + '"><meta name="twitter:title" content="' + esc(title) + '"><meta name="twitter:image" content="' + esc(img) + '">' +
    '<meta name="description" content="' + esc(desc) + '"></head><body><a href="' + esc(url) + '">' + esc(title) + '</a></body></html>';
  res.statusCode = 200; res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=3600'); res.setHeader('Vary', 'User-Agent');
  return res.end(html);
}

module.exports = async (req, res) => {
  try {
    const q = req.query || {};
    const k = String(q.k || ''), e = String(q.e || ''), g = String(q.g || ''), t = String(q.t || 'Single'), a = String(q.a || '');
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'www.sherehehubtz.com';
    const origin = 'https://' + host;
    if (k === 'v') return vendor(req, res, String(q.s || ''), origin);
    if (!UUID.test(e) || ((k === 'i' || k === 'r') && !UUID.test(g)) || (k === 'r' && a !== 'y' && a !== 'n') || (k !== 'i' && k !== 'r' && k !== 'm' && k !== 'c')) { res.statusCode = 302; res.setHeader('Location', '/'); return res.end(); }
    const ua = String(req.headers['user-agent'] || '');
    const bot = BOT.test(ua) || q.preview === '1';

    if (!bot) {
      let to = '/';
      if (k === 'r') to = '/#invite=' + encodeURIComponent(e) + '&guest=' + encodeURIComponent(g) + '&type=' + encodeURIComponent(t) + '&rsvp=' + (a === 'y' ? 'yes' : 'no');
      else if (k === 'i') to = '/#invite=' + encodeURIComponent(e) + '&guest=' + encodeURIComponent(g) + '&type=' + encodeURIComponent(t);
      else if (k === 'c') to = '/#collection=' + encodeURIComponent(e);
      else if (k === 'm') { const m = await meta(e); to = (m && safeHttp(m.maps)) || '/'; }
      res.statusCode = 302; res.setHeader('Location', to); res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Vary', 'User-Agent');
      return res.end();
    }

    /* link-preview robots: the event poster (falls back to the SHEREHE HUB logo when the event has none) */
    const url = origin + (k === 'm' ? '/m/' + e : k === 'c' ? '/c/' + e : k === 'r' ? '/r/' + e + '/' + g + '/' + encodeURIComponent(t) + '/' + a : '/i/' + e + '/' + g + '/' + encodeURIComponent(t));
    let title = 'SHEREHE HUB \u2014 Event Invitation Management';
    let desc = 'Create events, manage guests, send WhatsApp/SMS invitations with QR cards and check guests in on the day.';
    let img = origin + '/icon-512.png', big = false;
    if (k === 'c') {
      try {
        const c = await colMeta(e);
        if (c) {
          const p = safeHttp(c.cover_thumb || c.cover_url || '');
          title = String(c.title || 'Photo collection').slice(0, 80);
          desc = [c.studio_name, c.shoot_date].filter(Boolean).map(x => String(x).slice(0, 60)).join(' \u2014 ');
          desc = (desc ? desc + ' \u2014 ' : '') + 'Tazama picha / View photos';
          if (p) { img = p; big = true; }
        }
      } catch (x) { /* keep the default preview */ }
    } else try {
      const m = await meta(e);
      if (m) {
        const p = safeHttp((/double/i.test(t) && m.poster_url_double) || m.poster_url || m.poster_url_double || '');
        if (m.name) { title = String(m.name).slice(0, 80); desc = 'Umealikwa / You are invited' + (m.venue ? ' \u2014 ' + String(m.venue).slice(0, 80) : ''); }
        if (p) { img = p; big = true; }
        /* V127.87: the guest's own card (name + QR + code), saved by the app before the link was sent */
        if (k === 'i' || k === 'r') {
          const own = SB + '/storage/v1/object/public/generated-cards/' + e + '/og/' + g + '.jpg';
          try {
            const h = await fetch(own, { method: 'HEAD' });
            if (h.ok) { const lm = Date.parse(h.headers.get('last-modified') || '') || 0; img = own + (lm ? '?v=' + lm : ''); big = true; desc = 'Kadi yako ya mwaliko / Your invitation card' + (m.venue ? ' \u2014 ' + String(m.venue).slice(0, 80) : ''); }
          } catch (x) { /* keep the poster */ }
        }
      }
    } catch (x) { /* keep the default preview */ }
    const html = '<!doctype html><html lang="sw"><head><meta charset="utf-8"><title>' + esc(title) + '</title>' +
      '<meta property="og:type" content="website"><meta property="og:site_name" content="SHEREHE HUB TZ">' +
      '<meta property="og:title" content="' + esc(title) + '"><meta property="og:description" content="' + esc(desc) + '">' +
      '<meta property="og:url" content="' + esc(url) + '"><meta property="og:image" content="' + esc(img) + '">' +
      (big ? '' : '<meta property="og:image:width" content="512"><meta property="og:image:height" content="512">') +
      '<meta name="twitter:card" content="' + (big ? 'summary_large_image' : 'summary') + '"><meta name="twitter:title" content="' + esc(title) + '"><meta name="twitter:image" content="' + esc(img) + '">' +
      '<meta name="description" content="' + esc(desc) + '"></head><body><a href="' + esc(url) + '">' + esc(title) + '</a></body></html>';
    res.statusCode = 200; res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=3600'); res.setHeader('Vary', 'User-Agent');
    return res.end(html);
  } catch (err) {
    res.statusCode = 302; res.setHeader('Location', '/'); return res.end();
  }
};
