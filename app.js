{
/* =========================================================
   CineTrack: live catalog from TMDB, personal library kept in the browser.
   ========================================================= */
const CFG = Object.assign({region: 'EG', language: 'en-US', tmdbToken: '', omdbKey: ''}, window.CINETRACK_CONFIG || {});
const API = 'https://api.themoviedb.org/3', IMG = 'https://image.tmdb.org/t/p/';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const pdate = s => { const [y,m,d] = String(s).split('-').map(Number); return new Date(y, (m||1)-1, d||1); };
const TODAY = ymd(new Date());
const shift = n => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
const fmt = s => s ? pdate(s).toLocaleDateString(undefined, {day:'numeric', month:'short', year:'numeric'}) : '';
const days = s => Math.round((pdate(s) - pdate(TODAY)) / 864e5);
const DAYSEED = Math.round(pdate(TODAY).getTime() / 864e5);
const yr = s => s ? s.slice(0, 4) : '';
const hm = m => m ? (m >= 60 ? `${Math.floor(m/60)} h${m%60 ? ' ' + (m%60) + ' min' : ''}` : `${m} min`) : '';
const ini = n => String(n || '?').split(/\s+/).filter(Boolean).slice(0,2).map(w => w[0]).join('').toUpperCase();
const COUNTRY = new Intl.DisplayNames(['en'], {type: 'region'});
const cname = c => { try { return COUNTRY.of(c); } catch (e) { return c; } };
const LANG = new Intl.DisplayNames(['en'], {type: 'language'});
const lname = c => { try { return LANG.of(c); } catch (e) { return c; } };

/* ---------- state (browser) ---------- */
const KEY = 'cinetrack.v2', OLDKEY = 'cinetrack.v1';
const blank = () => ({v:2, watch:[], hist:[], rate:{}, fp:[], fg:[], conn:{}, seen:[], prof:{name:'', bio:'', fav:[]}, myrev:{}, meta:{}, pn:{}, cn:{}, set:{region: CFG.region, lang: CFG.language}});
// With Supabase set in config.js, each person signs in and their data lives in their account.
const SB = CFG.supabase?.url && CFG.supabase?.key ? {url: CFG.supabase.url.replace(/\/+$/, ''), key: CFG.supabase.key} : null, AUTHK = 'cinetrack.auth';
const FB = SB;
let AUTH = null, LOCKED = !!FB;
if (FB) try { AUTH = JSON.parse(localStorage.getItem(AUTHK) || 'null'); } catch (e) {}
let S = blank();
if (!FB) try { const raw = localStorage.getItem(KEY); if (raw) S = Object.assign(blank(), JSON.parse(raw)); else { const old = localStorage.getItem(OLDKEY); if (old) S = Object.assign(blank(), {legacy: JSON.parse(old)}); } } catch (e) {}
S.set = Object.assign({region: CFG.region, lang: CFG.language}, S.set);
let saveT = 0;
const localKey = () => FB ? (AUTH && !LOCKED ? KEY + '.' + AUTH.uid : null) : KEY;
const persist = () => { const k = localKey(); if (!k) return; try { localStorage.setItem(k, JSON.stringify(S)); } catch (e) { pruneCache(true); try { localStorage.setItem(k, JSON.stringify(S)); } catch (_) { if (!FB) toast('Your browser storage is full; recent changes may not be kept.'); } } };
const save = () => { if (LOCKED) return; S.upd = Date.now(); clearTimeout(saveT); saveT = setTimeout(() => { persist(); if (FB) queuePush(); }, 150); };
addEventListener('pagehide', persist);

/* ---------- accounts: Supabase Auth and a row-level-secured table, over REST ---------- */
let pushT = 0, pushing = false, dirty = false, syncState = 'saved';
const sbHead = (tok, extra = {}) => ({apikey: SB.key, 'Content-Type': 'application/json', ...(tok ? {Authorization: 'Bearer ' + tok} : {}), ...extra});
async function sbAuth(path, body, method = 'POST', tok = null) {
  let r; try { r = await fetch(`${SB.url}/auth/v1/${path}`, {method, headers: sbHead(tok), body: body ? JSON.stringify(body) : undefined}); } catch (e) { throw new Error('NETWORK'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_code || j.code || j.error || 'HTTP_' + r.status);
  return j;
}
function setAuth(j) {
  AUTH = {uid: j.user?.id || AUTH?.uid, email: j.user?.email || AUTH?.email || '', tok: j.access_token, refresh: j.refresh_token, exp: Date.now() + ((+j.expires_in || 3600) - 120) * 1000};
  localStorage.setItem(AUTHK, JSON.stringify(AUTH));
}
async function token() {
  if (AUTH.exp > Date.now()) return AUTH.tok;
  let r; try { r = await fetch(`${SB.url}/auth/v1/token?grant_type=refresh_token`, {method: 'POST', headers: sbHead(), body: JSON.stringify({refresh_token: AUTH.refresh})}); } catch (e) { throw new Error('NETWORK'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status >= 400 && r.status < 500 && r.status !== 429) signOut('Your session ended. Please sign in again.', true); throw new Error('SESSION'); }
  setAuth(j); return AUTH.tok;
}
async function db(path, opt = {}, again = true) {
  let r; try { r = await fetch(`${SB.url}/rest/v1/${path}`, {...opt, headers: sbHead(await token(), opt.headers || {})}); } catch (e) { if (e.message === 'SESSION') throw e; throw new Error('NETWORK'); }
  if (r.status === 401 && again) { AUTH.exp = 0; return db(path, opt, false); }
  return r;
}
let baseRev = null, conflicts = 0; // the cloud copy's version this device last saw; a save only succeeds on top of it
async function cloudLoad() {
  const r = await db(`cinetrack_data?id=eq.${AUTH.uid}&select=data,rev`);
  if (!r.ok) throw new Error('LOAD_' + r.status);
  const row = (await r.json())[0];
  baseRev = row ? row.rev : null;
  return row ? row.data : null;
}
// combine this device's data with a newer copy saved elsewhere, keeping additions from both
function mergeState(mine, theirs) {
  const m = Object.assign(blank(), theirs), uni = (a, b) => [...new Set([...(a || []), ...(b || [])])];
  m.watch = uni(theirs.watch, mine.watch).filter(k => !(mine.hist || []).some(h => h.k === k) || (mine.watch || []).includes(k));
  const seenAt = new Set((theirs.hist || []).map(h => h.at));
  m.hist = [...(theirs.hist || []), ...(mine.hist || []).filter(h => !seenAt.has(h.at))];
  for (const f of ['rate', 'myrev', 'conn', 'meta', 'pn', 'cn']) m[f] = Object.assign({}, theirs[f], mine[f]);
  for (const f of ['fp', 'fg', 'seen']) m[f] = uni(theirs[f], mine[f]);
  m.prof = mine.prof || theirs.prof; m.set = mine.set || theirs.set;
  m.upd = Math.max(mine.upd || 0, theirs.upd || 0, Date.now());
  return m;
}
function setSync(st) { syncState = st; const el = $('#syncst'); if (el) el.textContent = syncText(); $('#me')?.classList.toggle('unsynced', st === 'error'); }
const syncText = () => ({saved: 'All changes are saved to your account.', saving: 'Saving to your account…', error: 'Not saved to your account yet. CineTrack will keep trying while this page is open.'})[syncState];
function queuePush() { if (!AUTH || LOCKED) return; dirty = true; clearTimeout(pushT); pushT = setTimeout(cloudPush, 1200); }
async function cloudPush() {
  clearTimeout(pushT); pushT = 0;
  if (!AUTH || LOCKED) return;
  if (pushing) { dirty = true; return; }
  pushing = true; dirty = false; setSync('saving');
  const used = new Set([...S.hist.map(h => h.k), ...S.watch, ...Object.keys(S.rate), ...Object.keys(S.myrev)]);
  for (const k of Object.keys(S.meta)) if (!used.has(k)) delete S.meta[k];
  let failed = false;
  try {
    const data = JSON.parse(JSON.stringify(S));
    if (JSON.stringify(data).length > 1.8e6) throw new Error('TOO_BIG');
    let r, ok;
    if (baseRev === null) {
      r = await db('cinetrack_data', {method: 'POST', headers: {Prefer: 'return=representation'}, body: JSON.stringify({id: AUTH.uid, data, rev: 1})});
      ok = r.status === 201; if (ok) baseRev = 1;
      else if (r.status !== 409) throw new Error('SAVE_' + r.status);
    } else {
      r = await db(`cinetrack_data?id=eq.${AUTH.uid}&rev=eq.${baseRev}`, {method: 'PATCH', headers: {Prefer: 'return=representation'}, body: JSON.stringify({data, rev: baseRev + 1, updated_at: new Date().toISOString()})});
      if (!r.ok) throw new Error('SAVE_' + r.status);
      ok = (await r.json()).length === 1; if (ok) baseRev++;
    }
    if (!ok) {
      // another device saved first: merge both and save again
      if (++conflicts > 3) throw new Error('CONFLICT');
      const c = await cloudLoad();
      if (c) { S = mergeState(S, c); persist(); if (!LOCKED) { render(true); refreshNotes(); } }
      dirty = true; return;
    }
    conflicts = 0; setSync('saved');
  } catch (e) {
    failed = true; dirty = true; setSync('error');
    if (e.message === 'TOO_BIG') toast('Your account data is too large to save. Remove some history and try again.');
    else if (e.message !== 'SESSION') setTimeout(() => { if (dirty && !pushT) cloudPush(); }, 15000);
  } finally { pushing = false; if (dirty && !failed) queuePush(); }
}
let pulledAt = 0;
async function cloudPull() {
  // pick up changes made on another device
  if (!FB || !AUTH || LOCKED || pushT || pushing || dirty || Date.now() - pulledAt < 5000) return;
  pulledAt = Date.now();
  try { const c = await cloudLoad(); if (c && (c.upd || 0) > (S.upd || 0) && !pushT && !pushing && !dirty) { S = Object.assign(blank(), c); persist(); render(true); refreshNotes(); fillMeta(); } } catch (e) {}
}
document.addEventListener('visibilitychange', () => {
  if (!FB || !AUTH || LOCKED) return;
  if (document.hidden) { persist(); if (pushT || dirty) cloudPush(); } else cloudPull();
});
addEventListener('focus', cloudPull);
setInterval(() => { if (!document.hidden) cloudPull(); }, 60000);
addEventListener('beforeunload', e => { if (FB && (pushT || pushing || dirty) && AUTH && !LOCKED) { cloudPush(); e.preventDefault(); } });

const AUTHMSG = {user_already_exists: 'An account with this email already exists. Sign in instead.', email_exists: 'An account with this email already exists. Sign in instead.', invalid_credentials: 'That email and password do not match.', weak_password: 'Use a password of at least 6 characters.', email_address_invalid: 'Enter a valid email address.', validation_failed: 'Check the email and password and try again.', INVALID_EMAIL: 'Enter a valid email address.', MISSING_PASSWORD: 'Enter your password.', WEAK_PASSWORD: 'Use a password of at least 6 characters.', over_request_rate_limit: 'Too many attempts. Wait a few minutes and try again.', over_email_send_rate_limit: 'Too many emails were sent just now. Wait an hour and try again.', signup_disabled: 'New accounts are switched off for this site.', user_banned: 'This account has been disabled.', same_password: 'Choose a password different from your current one.', NETWORK: 'Could not reach the sign-in service. Check your connection.'};
async function drawLogin(mode = 'in', msg = '') {
  LOCKED = true; document.body.classList.add('locked'); document.title = 'Sign in · CineTrack';
  const T = {in: ['Sign in', 'Your watchlist, history, ratings and stats are waiting in your account.', 'Sign in'], up: ['Create your account', 'Free. Your lists follow you to any browser or phone.', 'Create account'], reset: ['Reset your password', 'We will email you a link to choose a new password.', 'Send reset link']}[mode];
  $('#view').innerHTML = `<div class="auth"><div class="authbg" id="authbg"></div><div class="authbox fade">
    <h1>${T[0]}</h1><p class="muted">${T[1]}</p>
    <form id="authf" novalidate>${mode === 'up' ? '<label>Name<input name="name" maxlength="60" autocomplete="name" placeholder="How you appear on reviews"></label>' : ''}
      <label>Email<input name="email" type="email" autocomplete="email" required></label>
      ${mode !== 'reset' ? `<label>Password<input name="pw" type="password" minlength="6" autocomplete="${mode === 'up' ? 'new-password' : 'current-password'}" required></label>` : ''}
      <p class="err" id="autho" role="alert">${esc(msg)}</p>
      <button class="pri" type="submit">${T[2]}</button></form>
    <p class="small muted">${mode === 'in' ? 'New to CineTrack? <a href="#" data-auth="up">Create an account</a><br><a href="#" data-auth="reset">Forgot your password?</a>' : '<a href="#" data-auth="in">Back to sign in</a>'}</p></div></div>`;
  $$('[data-auth]').forEach(a => a.onclick = e => { e.preventDefault(); drawLogin(a.dataset.auth); });
  $('#authf input')?.focus();
  $('#authf').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target), email = String(f.get('email') || '').trim(), pw = String(f.get('pw') || ''), out = $('#autho'), btn = e.target.querySelector('button');
    if (!/^\S+@\S+\.\S+$/.test(email)) { out.textContent = AUTHMSG.INVALID_EMAIL; return; }
    if (mode !== 'reset' && pw.length < 6) { out.textContent = mode === 'up' ? AUTHMSG.WEAK_PASSWORD : AUTHMSG.MISSING_PASSWORD; return; }
    btn.disabled = true; out.textContent = '';
    try {
      if (mode === 'reset') { try { await sbAuth('recover?redirect_to=' + encodeURIComponent(location.origin + location.pathname), {email}); } catch (err) { if (err.message === 'NETWORK' || /rate_limit/.test(err.message)) throw err; } drawLogin('in'); toast('If that email has an account, a reset link is on its way.'); return; }
      const j = mode === 'up' ? await sbAuth('signup', {email, password: pw, data: {name: String(f.get('name') || '').trim()}}) : await sbAuth('token?grant_type=password', {email, password: pw});
      if (!j.access_token) { drawLogin('in', 'Check your email to confirm your account, then sign in.'); return; }
      setAuth(j);
      await startSession(mode === 'up' ? String(f.get('name') || '').trim() : null);
    } catch (err) { out.textContent = AUTHMSG[err.message] || 'Something went wrong (' + err.message + '). Try again.'; btn.disabled = false; }
  };
  tm('/trending/movie/week', {}, 6 * H).then(j => { const r = (j.results || []).find(x => x.backdrop_path); const bg = $('#authbg'); if (r && bg) bg.style.backgroundImage = `url(${img(r.backdrop_path, 'w1280')})`; }).catch(() => {});
}
async function startSession(newName) {
  $('#view').innerHTML = `<div class="page">${empty('Opening your account…')}</div>`;
  const k = KEY + '.' + AUTH.uid;
  let local = null; try { local = JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) {}
  let cloud = null, reached = true;
  try { cloud = await cloudLoad(); } catch (e) { if (e.message === 'SESSION') return; reached = false; }
  if (!reached && !local) { $('#view').innerHTML = `<div class="page">${empty('Could not load your account. Check your connection and try again.', '<button class="pri" id="retry">Try again</button> <button id="so">Sign out</button>')}</div>`; $('#retry').onclick = () => startSession(newName); $('#so').onclick = () => signOut(); return; }
  // changes this device made offline are merged into the account copy rather than replacing it
  let s = cloud && local && (local.upd || 0) > (cloud.upd || 0) ? mergeState(local, cloud) : cloud || local, push = reached && s !== cloud;
  if (!s) { s = {}; push = true; if (newName !== null) try { const old = localStorage.getItem(OLDKEY); if (old) s = {legacy: JSON.parse(old)}; } catch (e) {} }
  // a list kept in this browser before accounts existed joins the account on the first sign-in here
  let anon = null; try { anon = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
  if (anon && ((anon.watch || []).length || (anon.hist || []).length || Object.keys(anon.rate || {}).length || (anon.fp || []).length || (anon.fg || []).length || Object.keys(anon.myrev || {}).length || Object.keys(anon.conn || {}).length)) {
    const acc = Object.assign(blank(), s);
    s = mergeState(Object.assign(blank(), anon), acc);
    s.prof = acc.prof?.name ? acc.prof : (anon.prof?.name ? anon.prof : acc.prof); s.set = acc.set || anon.set;
    if (acc.legacy) s.legacy = acc.legacy;
    push = reached; if (reached) localStorage.removeItem(KEY);
    const n = (anon.watch || []).length + new Set((anon.hist || []).map(h => h.k)).size;
    setTimeout(() => toast(`Added what was saved in this browser to your account (${n} title${n === 1 ? '' : 's'})`), 800);
  }
  S = Object.assign(blank(), s);
  S.set = Object.assign({region: CFG.region, lang: CFG.language}, S.set);
  if (newName) S.prof.name = newName;
  LOCKED = false; document.body.classList.remove('locked');
  if (push) { S.upd = S.upd || Date.now(); persist(); cloudPush(); } else persist();
  if (!reached) setSync('error');
  boot();
}
async function delAccount(pw) {
  const out = $('#delo');
  try {
    setAuth(await sbAuth('token?grant_type=password', {email: AUTH.email, password: pw}));
    clearTimeout(pushT); pushT = 0; dirty = false;
    const r = await db('rpc/delete_my_account', {method: 'POST', body: '{}'}); if (!r.ok) throw new Error('DELETE_' + r.status);
    localStorage.removeItem(KEY + '.' + AUTH.uid); dlg.close(); await signOut('Your account and its data were deleted.', true);
  } catch (err) { if (out) out.textContent = AUTHMSG[err.message] || 'Could not delete the account (' + err.message + '). Try again.'; }
}
async function signOut(msg, expired) {
  if (!expired && (pushT || dirty || pushing)) { await cloudPush(); if (dirty) { toast('Your latest changes are not saved yet. Check your connection and try again.'); return; } }
  // a manual sign-out leaves nothing personal in this browser; an expired session keeps unsaved changes for the next sign-in
  if (AUTH && !expired) { localStorage.removeItem(KEY + '.' + AUTH.uid); fetch(`${SB.url}/auth/v1/logout`, {method: 'POST', headers: sbHead(AUTH.tok)}).catch(() => {}); }
  localStorage.removeItem(AUTHK); AUTH = null; S = blank(); baseRev = null; conflicts = 0; clearTimeout(pushT); pushT = 0; dirty = false;
  $('#notes').hidden = true; NOTES = []; bell();
  history.replaceState(null, '', location.pathname + location.search);
  drawLogin('in', msg || '');
  if (!msg) toast('Signed out');
}

/* ---------- API with caching, de-duplication and a concurrency limit ---------- */
const mem = new Map(), inflight = new Map(), CP = 'ct.c.';
const H = 36e5;
function cget(k) {
  const m = mem.get(k); if (m && m.x > Date.now()) return m.v;
  try { const r = localStorage.getItem(CP + k); if (r) { const e = JSON.parse(r); if (e.x > Date.now()) { mem.set(k, e); return e.v; } localStorage.removeItem(CP + k); } } catch (e) {}
}
function cset(k, v, ttl) {
  const e = {x: Date.now() + ttl, v}; mem.set(k, e);
  const s = JSON.stringify(e); if (s.length > 250000) return;
  try { localStorage.setItem(CP + k, s); } catch (err) { pruneCache(); try { localStorage.setItem(CP + k, s); } catch (_) {} }
}
function pruneCache(all) {
  try {
    const ks = Object.keys(localStorage).filter(k => k.startsWith(CP));
    const ents = ks.map(k => { let x = 0; try { x = JSON.parse(localStorage.getItem(k)).x; } catch (e) {} return [k, x]; }).sort((a,b) => a[1] - b[1]);
    ents.slice(0, all ? ents.length : Math.ceil(ents.length / 2)).forEach(([k]) => localStorage.removeItem(k));
  } catch (e) {}
}
let active = 0; const waiting = [];
const slot = () => new Promise(r => { if (active < 6) { active++; r(); } else waiting.push(r); });
const free = () => { const n = waiting.shift(); if (n) n(); else active--; };
async function tm(path, params = {}, ttl = 6 * H) {
  if (!CFG.tmdbToken) throw new Error('no-token');
  const p = Object.assign({language: S.set.lang}, params);
  const qs = Object.keys(p).filter(k => p[k] !== '' && p[k] != null).sort().map(k => `${k}=${encodeURIComponent(p[k])}`).join('&');
  const key = path + '?' + qs;
  const hit = cget(key); if (hit !== undefined) return hit;
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    await slot();
    try {
      for (let i = 0; ; i++) {
        const r = await fetch(`${API}${path}?${qs}`, {headers: {Authorization: 'Bearer ' + CFG.tmdbToken, Accept: 'application/json'}});
        if (r.status === 429 && i < 3) { await new Promise(res => setTimeout(res, 800 * (i + 1))); continue; }
        if (!r.ok) throw new Error('tmdb ' + r.status);
        const j = await r.json(); cset(key, j, ttl); return j;
      }
    } finally { free(); inflight.delete(key); }
  })();
  inflight.set(key, job); return job;
}
const img = (p, w = 'w342') => p ? IMG + w + p : '';
const srcset = (p, ws) => p ? ws.map(w => `${IMG}w${w}${p} ${w}w`).join(', ') : '';

/* ---------- items ---------- */
const ITEMS = new Map();
let GENRES = {};
function item(r, mt, extra) {
  mt = r.media_type || mt || (r.first_air_date !== undefined || (r.name && !r.title) ? 'tv' : 'movie');
  if (mt !== 'movie' && mt !== 'tv') return null;
  const it = {mt, id: r.id, k: `${mt}:${r.id}`, t: r.title || r.name || '', ot: r.original_title || r.original_name || '', d: r.release_date || r.first_air_date || '', p: r.poster_path || '', b: r.backdrop_path || '', ov: r.overview || '', va: r.vote_average || 0, vc: r.vote_count || 0, pop: r.popularity || 0,
    g: r.genre_ids || (r.genres || []).map(g => g.id), lang: r.original_language || '', oc: r.origin_country || (r.production_countries || []).map(c => c.iso_3166_1)};
  if (extra) Object.assign(it, extra);
  const old = ITEMS.get(it.k); if (old && old.eg && !it.eg) it.eg = true;
  if (it.oc && it.oc.includes('EG')) it.eg = true;
  ITEMS.set(it.k, it); return it;
}
const metaOf = k => S.meta[k] || ITEMS.get(k);
const seenKeys = () => new Set(S.hist.map(h => h.k));
const gname = id => GENRES[id] || '';
async function loadGenres() {
  const [a, b] = await Promise.all([tm('/genre/movie/list', {}, 168 * H), tm('/genre/tv/list', {}, 168 * H)]);
  for (const g of [...a.genres, ...b.genres]) GENRES[g.id] = g.name;
}
async function details(mt, id) {
  return tm(`/${mt}/${id}`, {append_to_response: 'credits,videos,recommendations,similar,watch/providers,external_ids,reviews,' + (mt === 'movie' ? 'release_dates' : 'content_ratings'), include_video_language: S.set.lang.slice(0,2) + ',en,null'}, 24 * H);
}
async function ensureMeta(k) {
  if (S.meta[k]?.full) return S.meta[k];
  const [mt, id] = k.split(':');
  try { const d = await details(mt, id); S.meta[k] = metaFrom(d, mt); save(); return S.meta[k]; }
  catch (e) { const it = ITEMS.get(k); if (it && !S.meta[k]) { S.meta[k] = {mt, t: it.t, d: it.d, p: it.p, b: it.b, g: it.g.map(gname).filter(Boolean), gid: it.g, oc: it.oc || [], lang: it.lang, eg: it.eg}; save(); } return S.meta[k]; }
}
function metaFrom(d, mt) {
  const crew = d.credits?.crew || [], cast = (d.credits?.cast || []).slice(0, 6);
  const dirs = mt === 'movie' ? crew.filter(c => c.job === 'Director') : (d.created_by || []);
  const pe = [...dirs.slice(0,2), ...cast].map(p => { S.pn[p.id] = {n: p.name, p: p.profile_path || ''}; return p.id; });
  if (d.belongs_to_collection) S.cn[d.belongs_to_collection.id] = {n: d.belongs_to_collection.name, p: d.belongs_to_collection.poster_path || '', b: d.belongs_to_collection.backdrop_path || ''};
  return {full: 1, mt, t: d.title || d.name, d: d.release_date || d.first_air_date || '', p: d.poster_path || '', b: d.backdrop_path || '',
    rt: mt === 'movie' ? (d.runtime || 0) : ((d.episode_run_time || [])[0] || d.last_episode_to_air?.runtime || 40),
    g: (d.genres || []).map(g => g.name), gid: (d.genres || []).map(g => g.id), oc: d.origin_country || (d.production_countries || []).map(c => c.iso_3166_1), lang: d.original_language,
    ep: d.number_of_episodes || 0, ns: d.number_of_seasons || 0, pe, c: d.belongs_to_collection?.id || 0, nx: d.next_episode_to_air?.air_date || ''};
}
const isEg = m => !!m && (m.eg || (m.oc || []).includes('EG'));

/* ---------- discovery presets: every row and "see all" page is a live TMDB query ---------- */
const ARAB = 'SA|AE|LB|MA|TN|DZ|JO|SY|IQ|PS|KW|QA|BH|OM|LY|SD|YE';
const rand = (n, salt = 0) => ((DAYSEED + salt) % n) + 1;
const P = {
  trending:      () => ({t: 'Trending this week', s: 'What the world is watching across films and series', path: '/trending/all/week'}),
  trendingDay:   () => ({t: 'Trending today', path: '/trending/movie/day'}),
  egTop10:       () => ({t: 'Top 10 streaming in Egypt', s: 'Most popular titles on services available in Egypt right now', path: '/discover/movie', q: {watch_region: 'EG', with_watch_monetization_types: 'flatrate', sort_by: 'popularity.desc', 'vote_count.gte': 300}}),
  egTrending:    () => ({t: 'Trending in Egypt', s: 'Egyptian films people are watching now', path: '/discover/movie', eg: 1, q: {with_origin_country: 'EG', sort_by: 'popularity.desc', 'primary_release_date.gte': shift(-1100), 'primary_release_date.lte': TODAY, 'vote_count.gte': 2}}),
  egPopular:     () => ({t: 'Popular Egyptian movies', path: '/discover/movie', eg: 1, q: {with_origin_country: 'EG', sort_by: 'popularity.desc', 'vote_count.gte': 3}}),
  egNew:         () => ({t: 'New Egyptian releases', path: '/discover/movie', eg: 1, q: {with_origin_country: 'EG', sort_by: 'primary_release_date.desc', 'primary_release_date.lte': TODAY, 'vote_count.gte': 2}}),
  egClassics:    () => ({t: 'Egyptian classics', s: 'Highly rated films from before 1995', path: '/discover/movie', eg: 1, q: {with_origin_country: 'EG', sort_by: 'vote_average.desc', 'vote_count.gte': 10, 'primary_release_date.lte': '1994-12-31'}}),
  egTop:         () => ({t: 'Highest-rated Egyptian films', path: '/discover/movie', eg: 1, q: {with_origin_country: 'EG', sort_by: 'vote_average.desc', 'vote_count.gte': 60}}),
  egComedy:      () => ({t: 'Egyptian comedies', path: '/discover/movie', eg: 1, q: {with_origin_country: 'EG', with_genres: 35, sort_by: 'popularity.desc'}}),
  egAction:      () => ({t: 'Egyptian action and thrillers', path: '/discover/movie', eg: 1, q: {with_origin_country: 'EG', with_genres: '28|53|80', sort_by: 'popularity.desc'}}),
  egSeries:      () => ({t: 'Egyptian series', path: '/discover/tv', mt: 'tv', eg: 1, q: {with_origin_country: 'EG', sort_by: 'popularity.desc'}}),
  egSeriesTop:   () => ({t: 'Highest-rated Egyptian series', path: '/discover/tv', mt: 'tv', eg: 1, q: {with_origin_country: 'EG', sort_by: 'vote_average.desc', 'vote_count.gte': 15}}),
  arab:          () => ({t: 'Arab cinema beyond Egypt', s: 'From the Gulf, the Levant and the Maghreb', path: '/discover/movie', q: {with_origin_country: ARAB, sort_by: 'popularity.desc', 'vote_count.gte': 5}}),
  arabic:        () => ({t: 'Arabic-language films', path: '/discover/movie', q: {with_original_language: 'ar', sort_by: 'popularity.desc'}}),
  intlHits:      () => ({t: 'International hits', s: 'The biggest films of the last two years', path: '/discover/movie', q: {sort_by: 'revenue.desc', 'primary_release_date.gte': shift(-730), 'primary_release_date.lte': TODAY}}),
  nowPlaying:    () => ({t: 'In cinemas now', s: 'Playing in ' + cname(S.set.region), path: '/movie/now_playing', q: {region: S.set.region}}),
  latest:        () => ({t: 'Latest releases', path: '/discover/movie', q: {sort_by: 'popularity.desc', 'primary_release_date.gte': shift(-60), 'primary_release_date.lte': TODAY, 'vote_count.gte': 10}}),
  upcoming:      () => ({t: 'Coming soon', s: 'Upcoming in ' + cname(S.set.region), path: '/movie/upcoming', q: {region: S.set.region}}),
  upcomingWorld: () => ({t: 'Most anticipated', path: '/discover/movie', q: {sort_by: 'popularity.desc', 'primary_release_date.gte': shift(1)}}),
  popular:       () => ({t: 'Popular movies', path: '/movie/popular', q: {region: S.set.region}}),
  topRated:      () => ({t: 'Top rated of all time', path: '/discover/movie', q: {sort_by: 'vote_average.desc', 'vote_count.gte': 5000}}),
  recentlyAdded: () => ({t: 'Recently added to streaming', s: 'New digital releases from the last two months', path: '/discover/movie', q: {with_release_type: '4', 'release_date.gte': shift(-60), 'release_date.lte': TODAY, sort_by: 'popularity.desc', region: 'US', 'vote_count.gte': 50}}),
  classics:      () => ({t: 'Classics worth watching', s: 'Landmark films from before 1980', path: '/discover/movie', q: {sort_by: 'vote_average.desc', 'vote_count.gte': 1500, 'primary_release_date.lte': '1979-12-31', page: rand(4)}}),
  hiddenGems:    () => ({t: 'Hidden gems', s: 'Loved by the few who found them', path: '/discover/movie', q: {sort_by: 'vote_average.desc', 'vote_average.gte': 7.4, 'vote_count.gte': 80, 'vote_count.lte': 900, page: rand(8, 3)}}),
  british:       () => ({t: 'British cinema', path: '/discover/movie', q: {with_origin_country: 'GB', sort_by: 'popularity.desc', 'vote_count.gte': 50}}),
  european:      () => ({t: 'European cinema', path: '/discover/movie', q: {with_origin_country: 'FR|DE|IT|ES|SE|DK|NO|PL|BE|NL|AT|PT|GR|IE|FI|CZ|HU|RO', sort_by: 'popularity.desc', 'vote_count.gte': 100}}),
  asian:         () => ({t: 'From Korea, Japan and India', path: '/discover/movie', q: {with_origin_country: 'KR|JP|IN', sort_by: 'popularity.desc', 'vote_count.gte': 100}}),
  turkish:       () => ({t: 'Turkish and Iranian cinema', path: '/discover/movie', q: {with_origin_country: 'TR|IR', sort_by: 'popularity.desc', 'vote_count.gte': 20}}),
  tvTrending:    () => ({t: 'Trending series', path: '/trending/tv/week', mt: 'tv'}),
  tvPopular:     () => ({t: 'Popular series', path: '/tv/popular', mt: 'tv'}),
  tvTop:         () => ({t: 'Top rated series', path: '/tv/top_rated', mt: 'tv'}),
  tvAiring:      () => ({t: 'New episodes this week', path: '/tv/on_the_air', mt: 'tv'}),
  tvKorean:      () => ({t: 'K-dramas', path: '/discover/tv', mt: 'tv', q: {with_origin_country: 'KR', sort_by: 'popularity.desc', 'vote_count.gte': 30}}),
  tvArab:        () => ({t: 'Arab series', path: '/discover/tv', mt: 'tv', q: {with_original_language: 'ar', sort_by: 'popularity.desc'}}),
  tvTurkish:     () => ({t: 'Turkish series', path: '/discover/tv', mt: 'tv', q: {with_origin_country: 'TR', sort_by: 'popularity.desc'}}),
  tvBritish:     () => ({t: 'British series', path: '/discover/tv', mt: 'tv', q: {with_origin_country: 'GB', sort_by: 'popularity.desc', 'vote_count.gte': 50}}),
  myServices:    () => ({t: 'On your services', s: 'Popular now on the platforms you use', path: '/discover/movie', q: {watch_region: S.set.region, with_watch_providers: Object.keys(S.conn).filter(x => /^\d+$/.test(x)).join('|'), with_watch_monetization_types: 'flatrate', sort_by: 'popularity.desc'}}),
  genre:         g => ({t: (GENRES[g] || 'Genre') + ' films', path: '/discover/movie', q: {with_genres: g, sort_by: 'popularity.desc', 'vote_count.gte': 50}}),
  decade:        d => ({t: `Egyptian films of the ${d}s`, path: '/discover/movie', eg: 1, q: {with_origin_country: 'EG', 'primary_release_date.gte': `${d}-01-01`, 'primary_release_date.lte': `${+d+9}-12-31`, sort_by: 'vote_count.desc'}}),
};
async function fetchPreset(pr, page = 1) {
  const q = Object.assign({}, pr.q || {}); q.page = page + (pr.q?.page ? pr.q.page - 1 : 0);
  q.include_adult = false;
  const j = await tm(pr.path, q, pr.path.includes('trending') ? 2 * H : 6 * H);
  return {items: (j.results || []).map(r => item(r, pr.mt, pr.eg ? {eg: true} : null)).filter(Boolean), pages: Math.min(j.total_pages || 1, 500), total: j.total_results || 0};
}

/* ---------- personalisation ---------- */
function seeds() {
  const latest = {};
  for (const h of S.hist) if (!latest[h.k] || latest[h.k] < h.date) latest[h.k] = h.date;
  const w = k => { const r = S.rate[k]; return r ? r - 2 : 1.2; };
  const out = Object.keys(latest).map(k => ({k, w: w(k), date: latest[k]})).filter(x => x.w > 0);
  for (const k of S.watch) if (!latest[k]) out.push({k, w: .6, date: ''});
  return out;
}
function tasteGenres() {
  const G = {};
  for (const s of seeds()) { const m = S.meta[s.k]; if (m?.gid) for (const g of m.gid) G[g] = (G[g] || 0) + s.w; }
  return Object.entries(G).sort((a,b) => b[1] - a[1]).map(([g]) => +g);
}
function tastePeople() {
  const C = {};
  for (const s of seeds()) { const m = S.meta[s.k]; if (m?.pe) m.pe.forEach((p, i) => { C[p] = (C[p] || 0) + s.w * (i < 3 ? 1 : .6); }); }
  for (const p of S.fp) C[p] = (C[p] || 0) + 3;
  return Object.entries(C).filter(([,v]) => v >= 2).sort((a,b) => b[1] - a[1]).map(([p]) => +p);
}
const notSeen = items => { const s = seenKeys(); return items.filter(i => !s.has(i.k)); };
async function recsFor(k) {
  const [mt, id] = k.split(':');
  const j = await tm(`/${mt}/${id}/recommendations`, {}, 24 * H);
  let items = (j.results || []).map(r => item(r, mt)).filter(Boolean);
  if (items.length < 6) { const s = await tm(`/${mt}/${id}/similar`, {}, 24 * H); items = items.concat((s.results || []).map(r => item(r, mt)).filter(Boolean)); }
  return items;
}
async function recommendedForYou() {
  const sd = seeds().sort((a,b) => b.w - a.w || (b.date > a.date ? 1 : -1)).slice(0, 6);
  const score = new Map();
  const lists = await Promise.all(sd.map(s => recsFor(s.k).catch(() => [])));
  lists.forEach((l, i) => l.forEach((it, j) => { const v = (score.get(it.k)?.v || 0) + sd[i].w * (1 - j / 30) + it.va / 20; score.set(it.k, {it, v}); }));
  const seen = seenKeys(), wl = new Set(S.watch);
  return [...score.values()].filter(x => !seen.has(x.it.k) && !wl.has(x.it.k)).sort((a,b) => b.v - a.v).map(x => x.it);
}

/* ---------- rendering helpers ---------- */
function card(it, sub) {
  if (!it) return '';
  const seen = seenKeys().has(it.k), onl = S.watch.includes(it.k), r = S.rate[it.k];
  const up = it.d && it.d > TODAY;
  const s = sub ?? [yr(it.d) || (up ? 'Upcoming' : ''), (it.g || []).slice(0,1).map(g => typeof g === 'number' ? gname(g) : g).join('')].filter(Boolean).join(' · ');
  return `<a class="card fade" href="#${it.mt}/${it.id}" title="${esc(it.t)}"><div class="pf">${it.p ? `<img loading="lazy" decoding="async" src="${img(it.p, 'w342')}" srcset="${srcset(it.p, [185, 342, 500])}" sizes="(max-width:600px) 40vw, 190px" alt="" onload="this.classList.add('ld')">` : `<span class="np">${esc(it.t)}</span>`}
    ${up ? `<span class="b">${days(it.d) <= 90 ? 'In ' + days(it.d) + ' days' : fmt(it.d)}</span>` : seen ? '<span class="b">Watched</span>' : it.va && it.vc > 4 ? `<span class="b">★ ${it.va.toFixed(1)}</span>` : ''}
    ${r ? `<span class="b r">${'★'.repeat(r)}</span>` : ''}${isEg(it) ? '<span class="b eg">Egypt</span>' : ''}
    <button class="qa ${onl ? 'on' : ''}" data-a="watch" data-k="${it.k}" aria-label="${onl ? 'Remove from' : 'Add to'} my list">${onl ? '✓' : '+'}</button></div>
    <div class="ct">${esc(it.t)}</div><div class="cs">${esc(s)}</div></a>`;
}
function landCard(it, sub, prog) {
  return `<a class="card lcard fade" href="#${it.mt}/${it.id}"><div class="pf">${it.b ? `<img loading="lazy" src="${img(it.b, 'w780')}" alt="" onload="this.classList.add('ld')">` : `<span class="np">${esc(it.t)}</span>`}${prog != null ? `<span class="prog"><i style="width:${Math.min(100, prog * 100)}%"></i></span>` : ''}</div><div class="ct">${esc(it.t)}</div><div class="cs">${esc(sub || '')}</div></a>`;
}
const personCard = (p, sub) => `<a class="pc fade" href="#person/${p.id}"><div class="ph">${p.profile_path || p.p ? `<img loading="lazy" src="${img(p.profile_path || p.p, 'w185')}" alt="">` : `<span class="ini">${esc(ini(p.name || p.n))}</span>`}</div><b>${esc(p.name || p.n)}</b><span>${esc(sub || '')}</span></a>`;
const skel = (n = 8, land) => Array.from({length: n}, () => `<div><div class="sk" style="aspect-ratio:${land ? '16/9' : '2/3'}"></div><div class="sk" style="height:12px;margin-top:10px;width:70%"></div></div>`).join('');
const empty = (msg, btn = '') => `<div class="empty"><p>${msg}</p>${btn}</div>`;
const stars = (k, v) => `<span class="stars" role="group" aria-label="Your rating">${[1,2,3,4,5].map(i => `<button type="button" data-a="rate" data-k="${k}" data-v="${i}" class="${i <= (v || 0) ? 'on' : ''}" aria-label="${i} star${i > 1 ? 's' : ''}">★</button>`).join('')}</span>`;
const track = (inner, cls = '') => `<div class="rw"><button class="arr l" data-a="scroll" data-v="-1" aria-label="Scroll left">‹</button><div class="track ${cls}">${inner}</div><button class="arr r" data-a="scroll" data-v="1" aria-label="Scroll right">›</button></div>`;

/* Lazy rows: each row loads when it scrolls near the screen. */
let ROWS = {}, rowN = 0;
function rowSec(title, loader, opt = {}) {
  const id = 'r' + (++rowN);
  ROWS[id] = {loader, opt};
  return `<section class="rowsec" id="${id}" data-row="${id}"><div class="rh"><div><h2>${title}</h2>${opt.s ? `<p>${esc(opt.s)}</p>` : ''}</div>${opt.more ? `<a href="${opt.more}">See all</a>` : ''}</div>
   ${track(skel(opt.land ? 4 : 8, opt.land), `${opt.land ? 'land' : ''} ${opt.top ? 'top' : ''} ${opt.ppl ? 'ppl' : ''}`)}</section>`;
}
const presetRow = (name, arg, opt = {}) => { const pr = P[name](arg); return rowSec(esc(opt.t || pr.t), async () => { const r = await fetchPreset(pr); return opt.notSeen ? notSeen(r.items) : r.items; }, Object.assign({s: pr.s, more: `#browse/${name}${arg != null ? '/' + arg : ''}`}, opt)); };
const rowIO = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { rowIO.unobserve(e.target); fillRow(e.target); } }, {rootMargin: '600px 0px'});
async function fillRow(sec) {
  const R = ROWS[sec.dataset.row]; if (!R) return;
  const tr = sec.querySelector('.track');
  try {
    let items = await R.loader();
    if (!items || !items.length) { sec.remove(); return; }
    items = items.filter((x, i, a) => x && a.findIndex(y => (y.k || y.id) === (x.k || x.id)) === i);
    if (!R.opt.render) items = items.filter(x => x.p);
    items = items.slice(0, R.opt.max || 20);
    if (!items.length) { sec.remove(); return; }
    tr.innerHTML = R.opt.render ? items.map(R.opt.render).join('') : R.opt.top ? items.slice(0, 10).map((it, i) => `<div class="tcard"><span class="n">${i + 1}</span>${card(it)}</div>`).join('') : items.map(it => card(it)).join('');
  } catch (e) { tr.innerHTML = `<p class="err">${e.message === 'no-token' ? 'Add your TMDB token in config.js to load titles.' : 'Could not load this row. Check your connection.'}</p>`; }
}
function hookRows() { $$('[data-row]').forEach(s => rowIO.observe(s)); }

/* ---------- views ---------- */
const V = {};
let HERO = [], heroI = 0, heroT = 0;

V.home = () => {
  const sd = seeds(), recent = S.hist.slice().sort((a,b) => (b.date + b.at) > (a.date + a.at) ? 1 : -1);
  const uniq = [...new Set(recent.map(h => h.k))];
  const bw = uniq.filter(k => (S.rate[k] || 4) >= 3).slice(0, 2);
  const tg = tasteGenres(), tp = tastePeople();
  const cont = continueWatching();
  let h = `<section class="hero" id="hero"><div class="slide on"><div class="bd sk"></div></div></section><div class="rows">`;
  if (cont.length) h += rowSec('Continue watching', async () => cont, {land: true, render: c => landCard(c.it, c.sub, c.prog)});
  if (bw[0]) h += rowSec(`Because you watched ${esc(metaOf(bw[0])?.t || '')}`, async () => notSeen(await recsFor(bw[0])));
  h += rowSec(sd.length ? 'Recommended for you' : 'Start here', async () => sd.length ? recommendedForYou() : (await fetchPreset(P.trendingDay())).items, {s: sd.length ? 'Based on what you watch, rate and add to your list' : 'Rate or log a few titles and this row becomes yours'});
  h += presetRow('egTop10', null, {top: true});
  h += presetRow('trending');
  h += presetRow('egTrending');
  h += presetRow('nowPlaying');
  if (tg[0]) h += presetRow('genre', tg[0], {t: `Because you like ${GENRES[tg[0]] || 'this genre'}`, notSeen: true});
  h += presetRow('egPopular');
  h += presetRow('intlHits');
  if (bw[1]) h += rowSec(`Because you watched ${esc(metaOf(bw[1])?.t || '')}`, async () => notSeen(await recsFor(bw[1])));
  h += rowSec('Hidden gems', async () => { const pr = P.hiddenGems(); if (tg.length) pr.q.with_genres = tg.slice(0, 2).join('|'); return notSeen((await fetchPreset(pr)).items); }, {s: tg.length ? 'Little-known films in the genres you watch most' : 'Loved by the few who found them', more: '#browse/hiddenGems'});
  if (tp[0]) h += rowSec(`Because you like ${esc(S.pn[tp[0]]?.n || '')}`, async () => { const j = await tm(`/person/${tp[0]}/combined_credits`, {}, 24 * H); return notSeen([...(j.cast || []), ...(j.crew || []).filter(c => c.job === 'Director')].filter(c => c.poster_path && c.vote_count > 20).sort((a,b) => b.popularity - a.popularity).map(r => item(r)).filter(Boolean)); }, {more: `#person/${tp[0]}`});
  if (Object.keys(S.conn).some(x => /^\d+$/.test(x))) h += presetRow('myServices');
  h += presetRow('recentlyAdded');
  h += presetRow('upcoming');
  h += presetRow('egClassics');
  h += presetRow('classics');
  h += presetRow('tvTrending');
  h += presetRow('egSeries');
  h += presetRow('arab');
  h += presetRow('british');
  h += presetRow('european');
  h += presetRow('asian');
  h += presetRow('topRated');
  return h + '</div>';
};
async function loadHero() {
  try {
    const [t, e] = await Promise.all([fetchPreset(P.trendingDay()), fetchPreset(P.egTrending())]);
    const a = t.items.filter(i => i.b).slice(0, 5), b = e.items.filter(i => i.b).slice(0, 2);
    HERO = [a[0], b[0], a[1], a[2], b[1], a[3]].filter(Boolean);
    heroI = 0; drawHero();
  } catch (err) { const h = $('#hero'); if (h) h.innerHTML = `<div class="slide on"><div class="in"><h1>CineTrack</h1><p class="err">${CFG.tmdbToken ? 'TMDB could not be reached. Check your connection and reload.' : 'Add your TMDB token in config.js to load the catalog.'}</p></div></div>`; }
}
function drawHero() {
  const el = $('#hero'); if (!el || !HERO.length) return;
  el.innerHTML = HERO.map((it, i) => { const w = S.watch.includes(it.k); return `<div class="slide ${i === heroI ? 'on' : ''}">
    <div class="bd" style="background-image:url('${img(it.b, 'w1280')}')"></div>
    <div class="in"><p class="kick">${isEg(it) ? 'Trending in Egypt' : it.mt === 'tv' ? 'Trending series' : 'Trending today'}</p><h1>${esc(it.t)}</h1>
    <p class="facts">${it.va ? `<span class="score">★ ${it.va.toFixed(1)}</span>` : ''}<span>${yr(it.d)}</span><span>${esc(it.g.slice(0,3).map(gname).filter(Boolean).join(' · '))}</span>${isEg(it) ? '<span class="tag">Egypt</span>' : ''}</p>
    <p class="ov">${esc(it.ov)}</p>
    <div class="row"><button class="pri" data-a="trailer" data-k="${it.k}">▶ Trailer</button><a class="btn glass" href="#${it.mt}/${it.id}">More info</a><button class="glass" data-a="watch" data-k="${it.k}">${w ? '✓ On my list' : '+ My list'}</button></div></div></div>`; }).join('') +
    `<div class="dots">${HERO.map((_, i) => `<button data-a="hero" data-v="${i}" class="${i === heroI ? 'on' : ''}" aria-label="Show slide ${i + 1}"></button>`).join('')}</div>`;
}
function heroGo(i) { heroI = (i + HERO.length) % HERO.length; $$('#hero .slide').forEach((s, j) => s.classList.toggle('on', j === heroI)); $$('#hero .dots button').forEach((s, j) => s.classList.toggle('on', j === heroI)); }

function continueWatching() {
  const out = [], tv = {};
  for (const h of S.hist) { const m = S.meta[h.k]; if (m?.mt === 'tv') { tv[h.k] ||= {n: 0, last: ''}; tv[h.k].n += h.ep ? 1 : (h.n || 1); if (h.date > tv[h.k].last) tv[h.k].last = h.date; } }
  for (const [k, v] of Object.entries(tv)) { const m = S.meta[k]; if (m.ep && v.n < m.ep) out.push({it: Object.assign({}, m, {k, mt: 'tv', id: k.split(':')[1]}), sub: `${v.n} of ${m.ep} episodes`, prog: v.n / m.ep, last: v.last}); }
  return out.sort((a,b) => b.last > a.last ? 1 : -1);
}

V.movies = () => `<div class="page" style="padding-bottom:0"><h1>Movies</h1></div><div class="rows flat">${['latest','nowPlaying','popular','intlHits','upcoming','topRated','hiddenGems','classics','recentlyAdded','british','european','asian','turkish','arab'].map(n => presetRow(n)).join('')}${[28, 35, 18, 27, 878, 53, 10749, 16, 99].map(g => presetRow('genre', g)).join('')}</div>`;
V.series = () => `<div class="page" style="padding-bottom:0"><h1>Series</h1></div><div class="rows flat">${['tvTrending','tvAiring','tvPopular','egSeries','egSeriesTop','tvArab','tvTurkish','tvKorean','tvBritish','tvTop'].map(n => presetRow(n)).join('')}</div>`;
V.egypt = () => `<div class="page" style="padding-bottom:0"><h1>Egyptian cinema and television</h1><p class="muted">Every row is a live query of TMDB titles produced in Egypt.</p><div class="row"><a class="btn" href="#discover/eg">Browse every Egyptian title</a>${[1940, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020].map(d => `<a class="chip" href="#browse/decade/${d}">${d}s</a>`).join('')}</div></div>
  <div class="rows flat">${presetRow('egTrending')}${presetRow('egNew')}${presetRow('egPopular')}${presetRow('egTop')}${rowSec('Egyptian stars', egStars, {ppl: true, render: p => personCard(p, p.sub)})}${presetRow('egClassics')}${presetRow('egComedy')}${presetRow('egAction')}${presetRow('egSeries')}${presetRow('egSeriesTop')}${presetRow('arab')}</div>`;
async function egStars() {
  const r = await fetchPreset(P.egPopular());
  const cr = await Promise.all(r.items.slice(0, 12).map(i => tm(`/movie/${i.id}/credits`, {}, 48 * H).catch(() => ({cast: []}))));
  const C = new Map();
  cr.forEach((c, j) => (c.cast || []).slice(0, 4).forEach(p => { const e = C.get(p.id) || {id: p.id, name: p.name, profile_path: p.profile_path, n: 0, sub: r.items[j].t}; e.n++; C.set(p.id, e); }));
  return [...C.values()].filter(p => p.profile_path).sort((a,b) => b.n - a.n);
}

/* browse a preset or the discover tool: infinite scroll */
let FEED = null;
function feedPage(title, sub, fetcher, controls = '') {
  FEED = {fetcher, page: 0, pages: 1, busy: false, seen: new Set()};
  return `<div class="page"><h1>${title}</h1>${sub ? `<p class="muted">${sub}</p>` : ''}${controls}<p class="muted small" id="fcount"></p><div class="grid" id="feed">${skel(12)}</div><div class="sentinel" id="sent"></div></div>`;
}
async function feedMore() {
  if (!FEED || FEED.busy || FEED.page >= FEED.pages) return;
  const f = FEED; f.busy = true; const s = $('#sent'); if (s) s.innerHTML = '<div class="spin"></div>';
  try {
    const r = await f.fetcher(f.page + 1);
    if (f !== FEED) return;
    f.page++; f.pages = r.pages;
    const g = $('#feed'); if (f.page === 1) g.innerHTML = '';
    const html = r.items.filter(i => { const id = i.k || ('p' + i.id); if (f.seen.has(id)) return false; f.seen.add(id); return true; }).map(i => i.person ? personCard(i, i.known) : card(i)).join('');
    g.insertAdjacentHTML('beforeend', html);
    if (f.page === 1) { $('#fcount').textContent = r.total ? `${r.total.toLocaleString()} results` : ''; if (!r.items.length) g.innerHTML = empty('Nothing matches. Try fewer filters.'); }
    if (s) s.innerHTML = f.page >= f.pages ? (f.page > 1 ? 'You reached the end.' : '') : '';
  } catch (e) { if (s) s.innerHTML = `<button data-a="feedretry">Could not load more. Retry</button>`; }
  f.busy = false;
  const s2 = $('#sent'); if (s2 && f === FEED && f.page < f.pages && s2.getBoundingClientRect().top < innerHeight + 800) feedMore();
}
const feedIO = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) feedMore(); }, {rootMargin: '900px 0px'});

V.browse = (name, arg) => { if (!P[name]) return V.notfound(); const pr = P[name](arg); return feedPage(esc(pr.t), esc(pr.s || ''), p => fetchPreset(pr, p)); };

const COUNTRIES = [['','All countries'],['EG','Egypt'],['ARAB','Arab world (all Arab countries)'],['ar','Arabic language'],['US','United States'],['GB','United Kingdom'],['FR','France'],['DE','Germany'],['IT','Italy'],['ES','Spain'],['SE','Sweden'],['DK','Denmark'],['TR','Turkey'],['IR','Iran'],['SA','Saudi Arabia'],['AE','United Arab Emirates'],['LB','Lebanon'],['MA','Morocco'],['TN','Tunisia'],['DZ','Algeria'],['JO','Jordan'],['PS','Palestine'],['SY','Syria'],['IN','India'],['KR','South Korea'],['JP','Japan'],['CN','China'],['HK','Hong Kong'],['MX','Mexico'],['BR','Brazil'],['AR','Argentina'],['NG','Nigeria'],['ZA','South Africa'],['RU','Russia'],['AU','Australia'],['CA','Canada']];
let DF = {mt: 'movie', c: '', g: '', sort: 'popularity.desc', dec: '', prov: ''};
let PROVS = [];
V.discover = arg => {
  if (arg === 'eg') DF = Object.assign({}, DF, {c: 'EG'});
  const gl = Object.entries(GENRES).filter(([id]) => DF.mt === 'movie' ? ![10759, 10762, 10763, 10764, 10765, 10766, 10767, 10768].includes(+id) : ![28, 12, 14, 27, 10749, 878, 53, 10752, 36, 10402, 10770].includes(+id));
  const decs = []; for (let d = 2020; d >= 1900; d -= 10) decs.push(d);
  const myIds = Object.keys(S.conn).filter(x => /^\d+$/.test(x));
  const controls = `<div class="filters">
    <label>Type<select id="f-mt"><option value="movie">Films</option><option value="tv" ${DF.mt === 'tv' ? 'selected' : ''}>Series</option></select></label>
    <label>Country or region<select id="f-c">${COUNTRIES.map(([v, l]) => `<option value="${v}" ${DF.c === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>Genre<select id="f-g"><option value="">All genres</option>${gl.sort((a,b) => a[1].localeCompare(b[1])).map(([id, n]) => `<option value="${id}" ${+DF.g === +id ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
    <label>Decade<select id="f-dec"><option value="">Any time</option><option value="up" ${DF.dec === 'up' ? 'selected' : ''}>Upcoming</option>${decs.map(d => `<option value="${d}" ${+DF.dec === d ? 'selected' : ''}>${d}s</option>`).join('')}</select></label>
    <label>Sort by<select id="f-sort">${[['popularity.desc','Most popular'],['vote_average.desc','Highest rated'],['primary_release_date.desc','Newest'],['primary_release_date.asc','Oldest'],['vote_count.desc','Most voted'],['revenue.desc','Highest grossing']].map(([v, l]) => `<option value="${v}" ${DF.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>Streaming in ${esc(cname(S.set.region))}<select id="f-prov"><option value="">Any or none</option><option value="mine" ${DF.prov === 'mine' ? 'selected' : ''} ${myIds.length ? '' : 'disabled'}>My services</option>${PROVS.slice(0, 40).map(p => `<option value="${p.provider_id}" ${+DF.prov === p.provider_id ? 'selected' : ''}>${esc(p.provider_name)}</option>`).join('')}</select></label>
  </div>`;
  return feedPage('Discover', 'Every film and series on TMDB, filtered your way.', discoverFetch, controls);
};
async function discoverFetch(page) {
  const mt = DF.mt, dk = mt === 'movie' ? 'primary_release_date' : 'first_air_date';
  const q = {sort_by: DF.sort.replace('primary_release_date', dk).replace('revenue.desc', mt === 'tv' ? 'popularity.desc' : 'revenue.desc'), include_adult: false};
  if (DF.c === 'ar') q.with_original_language = 'ar'; else if (DF.c === 'ARAB') q.with_origin_country = 'EG|' + ARAB; else if (DF.c) q.with_origin_country = DF.c;
  if (DF.g) q.with_genres = DF.g;
  if (DF.dec === 'up') q[dk + '.gte'] = shift(1); else if (DF.dec) { q[dk + '.gte'] = `${DF.dec}-01-01`; q[dk + '.lte'] = `${+DF.dec + 9}-12-31`; }
  if (DF.sort.startsWith('vote_average')) q['vote_count.gte'] = DF.c ? 15 : 200;
  if (DF.sort.includes('date.desc') && DF.dec !== 'up') q[dk + '.lte'] = q[dk + '.lte'] && q[dk + '.lte'] < TODAY ? q[dk + '.lte'] : TODAY;
  if (DF.prov) { q.watch_region = S.set.region; q.with_watch_providers = DF.prov === 'mine' ? Object.keys(S.conn).filter(x => /^\d+$/.test(x)).join('|') : DF.prov; q.with_watch_monetization_types = 'flatrate|free|ads|rent|buy'; }
  return fetchPreset({path: '/discover/' + mt, mt, eg: DF.c === 'EG', q}, page);
}

V.search = qs => {
  const q = decodeURIComponent(qs || '');
  $('#q').value = q;
  return feedPage(`Results for “${esc(q)}”`, 'Films, series and people', async page => {
    const j = await tm('/search/multi', {query: q, page, include_adult: false}, 6 * H);
    const items = (j.results || []).map(r => r.media_type === 'person' ? Object.assign({person: 1, known: (r.known_for || []).map(k => k.title || k.name).slice(0, 2).join(', ')}, r) : item(r)).filter(Boolean);
    return {items, pages: Math.min(j.total_pages || 1, 500), total: j.total_results};
  });
};

/* ---------- title page ---------- */
V.title = (mt, id) => { setTimeout(() => drawTitle(mt, id)); return `<div id="tp"><section class="dh"><div class="bd sk"></div><div class="in"><div class="poster sk"></div><div><div class="sk" style="height:56px;width:60%"></div><div class="sk" style="height:16px;width:40%;margin-top:16px"></div></div></div></section></div>`; };
async function drawTitle(mt, id) {
  let d;
  try { d = await details(mt, id); } catch (e) { $('#tp') && ($('#tp').innerHTML = `<div class="page">${empty('This title could not be loaded.', '<a class="btn pri" href="#home">Go home</a>')}</div>`); return; }
  if (location.hash !== `#${mt}/${id}` || !$('#tp')) return;
  const k = `${mt}:${id}`, it = item(d, mt);
  if (S.hist.some(h => h.k === k) || S.watch.includes(k) || S.rate[k]) { S.meta[k] = metaFrom(d, mt); save(); }
  document.title = `${it.t} · CineTrack`;
  const crew = d.credits?.crew || [], cast = d.credits?.cast || [];
  const dirs = mt === 'movie' ? crew.filter(c => c.job === 'Director') : (d.created_by || []);
  const writers = crew.filter(c => ['Screenplay', 'Writer', 'Novel'].includes(c.job)).filter((p, i, a) => a.findIndex(x => x.id === p.id) === i).slice(0, 3);
  const rd = d.release_dates?.results || [];
  const cert = mt === 'movie' ? ((rd.find(r => r.iso_3166_1 === S.set.region)?.release_dates || []).find(x => x.certification) || (rd.find(r => r.iso_3166_1 === 'US')?.release_dates || []).find(x => x.certification))?.certification : (d.content_ratings?.results || []).find(r => r.iso_3166_1 === 'US')?.rating;
  const prov = d['watch/providers']?.results?.[S.set.region] || {};
  const pl = [...(prov.flatrate || []).map(p => ({...p, kind: 'Stream'})), ...(prov.free || []).map(p => ({...p, kind: 'Free'})), ...(prov.ads || []).map(p => ({...p, kind: 'With ads'})), ...(prov.rent || []).map(p => ({...p, kind: 'Rent'})), ...(prov.buy || []).map(p => ({...p, kind: 'Buy'}))].filter((p, i, a) => a.findIndex(x => x.provider_id === p.provider_id) === i);
  const hs = S.hist.filter(h => h.k === k), onl = S.watch.includes(k), mine = S.myrev[k];
  const runtime = mt === 'movie' ? hm(d.runtime) : `${d.number_of_seasons} season${d.number_of_seasons > 1 ? 's' : ''} · ${d.number_of_episodes} episodes`;
  const tr = pickTrailer(d), imdb = d.external_ids?.imdb_id, revs = d.reviews?.results || [];
  const recs = (d.recommendations?.results || []).map(r => item(r, mt)).filter(Boolean);
  const sim = (d.similar?.results || []).map(r => item(r, mt)).filter(Boolean);
  const eps = hs.reduce((a, h) => a + (h.ep ? 1 : (h.n || 1)), 0);
  const ot = d.original_title || d.original_name, ar = ot && ot !== it.t ? ot : '';
  const released = it.d && it.d <= TODAY;
  $('#tp').innerHTML = `<section class="dh"><div class="bd" style="background-image:url('${img(d.backdrop_path, 'original')}')"></div><div class="in">
    <div class="poster">${d.poster_path ? `<img src="${img(d.poster_path, 'w500')}" alt="${esc(it.t)} poster">` : ''}</div>
    <div><p class="gold" style="font-weight:800;margin:0 0 8px">${mt === 'tv' ? 'Series' : 'Film'}${(d.origin_country || []).length ? ' · ' + esc(d.origin_country.map(cname).join(', ')) : ''}</p>
    <h1>${esc(it.t)}</h1>${ar ? `<p class="${d.original_language === 'ar' ? 'ar' : ''}" lang="${esc(d.original_language)}" style="font-size:21px;margin:-6px 0 10px;color:#ddd">${esc(ar)}</p>` : ''}
    ${d.tagline ? `<p class="tl">${esc(d.tagline)}</p>` : ''}
    <p class="facts">${d.vote_count ? `<span class="score" title="TMDB user score">★ ${d.vote_average.toFixed(1)}<small class="muted">&nbsp;TMDB · ${d.vote_count.toLocaleString()} votes</small></span>` : ''}<span id="imdbScore"></span><span>${yr(it.d) || 'Upcoming'}</span>${cert ? `<span class="tag">${esc(cert)}</span>` : ''}<span>${esc(runtime)}</span><span>${esc((d.genres || []).map(g => g.name).join(' · '))}</span></p>
    <p style="font-size:17px">${esc(d.overview || 'No overview yet.')}</p>
    <p class="muted" style="margin-bottom:16px">${dirs.length ? `${mt === 'tv' ? 'Created by' : 'Directed by'} ${dirs.map(p => `<a href="#person/${p.id}">${esc(p.name)}</a>`).join(', ')}` : ''}${writers.length ? ` · Written by ${writers.map(p => `<a href="#person/${p.id}">${esc(p.name)}</a>`).join(', ')}` : ''}</p>
    <div class="row">${tr ? `<button class="pri" data-a="trailer" data-k="${k}">▶ Play trailer</button>` : ''}<button class="${onl ? 'on-btn' : 'glass'}" data-a="watch" data-k="${k}">${onl ? '✓ On my list' : '+ My list'}</button>
      ${released ? `<button class="glass" data-a="log" data-k="${k}">${hs.length ? 'Log again' : 'Log a watch'}</button>` : ''}
      <button class="glass" data-a="review" data-k="${k}">${mine ? 'Edit review' : 'Review'}</button>${imdb ? `<a class="btn ghost" href="https://www.imdb.com/title/${esc(imdb)}/" target="_blank" rel="noopener">IMDb ↗</a>` : ''}</div>
    ${released ? `<div class="row" style="margin-top:10px"><span class="muted small">Your rating</span>${stars(k, S.rate[k])}</div>` : `<p class="gold" style="margin-top:10px">Releases ${fmt(it.d) || 'date to be announced'}. Add it to your list for a reminder.</p>`}
    ${hs.length ? `<p class="small gold" style="margin-top:8px">${mt === 'tv' ? `${eps} of ${d.number_of_episodes} episodes logged` : `Watched ${hs.length} time${hs.length > 1 ? 's' : ''}, last on ${fmt(hs.map(h => h.date).sort().pop())}`}</p>` : ''}
    </div></div></section>
  <div class="sect two">
    <div><h2>Where to watch in ${esc(cname(S.set.region))}</h2>
      ${pl.length ? `<div class="provs">${pl.map(p => `<a class="prov ${S.conn[p.provider_id] ? 'mine' : ''}" href="${esc(prov.link || '#')}" target="_blank" rel="noopener"><img src="${img(p.logo_path, 'w92')}" alt=""><span>${esc(p.provider_name)}<br><small class="muted">${p.kind}</small></span></a>`).join('')}</div><p class="small muted" style="margin-top:8px">Availability from JustWatch.</p>` : `<p class="muted">Not listed on streaming services in ${esc(cname(S.set.region))} yet.</p>`}</div>
    <div class="box"><dl class="kv">
      <dt>Released</dt><dd>${fmt(it.d) || 'To be announced'}</dd>
      <dt>Original title</dt><dd>${esc(ot)}</dd>
      <dt>Language</dt><dd>${esc(lname(d.original_language))}</dd>
      ${(d.production_countries || []).length ? `<dt>Countries</dt><dd>${esc(d.production_countries.map(c => c.name).join(', '))}</dd>` : ''}
      ${d.budget ? `<dt>Budget</dt><dd>$${d.budget.toLocaleString()}</dd>` : ''}${d.revenue ? `<dt>Box office</dt><dd>$${d.revenue.toLocaleString()}</dd>` : ''}
      ${(d.networks || []).length ? `<dt>Network</dt><dd>${esc(d.networks.map(n => n.name).join(', '))}</dd>` : ''}
      ${(d.production_companies || []).length ? `<dt>Studios</dt><dd>${esc(d.production_companies.slice(0, 3).map(c => c.name).join(', '))}</dd>` : ''}
    </dl></div>
  </div>
  ${cast.length ? `<section class="rowsec"><div class="rh"><h2>Cast</h2></div>${track(cast.slice(0, 24).map(p => personCard(p, p.character)).join(''), 'ppl')}</section>` : ''}
  ${mt === 'tv' ? `<div class="sect"><h2>Seasons and episodes</h2><div class="seasons">${(d.seasons || []).filter(s => s.season_number > 0 || d.seasons.length === 1).map(s => `<div class="season"><button data-a="season" data-k="${k}" data-v="${s.season_number}"><span><b>${esc(s.name)}</b> <span class="muted small">${s.episode_count} episodes${s.air_date ? ' · ' + yr(s.air_date) : ''}</span></span><span class="gold small" id="sc-${s.season_number}">${seasonCount(k, s.season_number)}/${s.episode_count}</span></button><div class="eps" hidden></div></div>`).join('')}</div></div>` : ''}
  ${d.belongs_to_collection ? `<div class="sect"><a class="coll" href="#collection/${d.belongs_to_collection.id}" style="background-image:url('${img(d.belongs_to_collection.backdrop_path, 'w1280')}');text-decoration:none"><div><p class="gold" style="margin:0;font-weight:800">Part of a franchise</p><h2>${esc(d.belongs_to_collection.name)}</h2><span class="btn glass">See every film in order</span></div></a></div>` : ''}
  ${recs.length ? `<section class="rowsec"><div class="rh"><h2>More like this</h2></div>${track(recs.map(r => card(r)).join(''))}</section>` : ''}
  ${sim.length ? `<section class="rowsec"><div class="rh"><h2>Similar ${mt === 'tv' ? 'series' : 'films'}</h2></div>${track(sim.map(r => card(r)).join(''))}</section>` : ''}
  <div class="sect"><h2>Reviews</h2><div class="list">${mine ? revCard({author: S.prof.name || 'You', rating: mine.s * 2, content: mine.txt, created_at: new Date(mine.at).toISOString(), mine: 1}) : ''}${revs.map(revCard).join('') || (mine ? '' : '<p class="muted">No reviews yet. Write the first one.</p>')}</div></div>`;
  if (CFG.omdbKey && imdb) omdb(imdb);
}
const revCard = r => `<div class="review"><div class="rhd"><span class="avatar" style="width:34px;height:34px;font-size:13px">${esc(ini(r.author))}</span><b>${esc(r.author || r.author_details?.username)}</b>${r.author_details?.rating || r.rating ? `<span class="st">★ ${esc(r.author_details?.rating ?? r.rating)}/10</span>` : ''}<span class="muted small">${r.created_at ? new Date(r.created_at).toLocaleDateString() : ''}${r.mine ? ' · your review' : ' · on TMDB'}</span></div><div class="txt">${esc(r.content)}</div>${(r.content || '').length > 500 ? '<button class="ghost small" data-a="more">Read more</button>' : ''}</div>`;
async function omdb(id) {
  try { const k = 'omdb:' + id; let j = cget(k); if (!j) { const r = await fetch(`https://www.omdbapi.com/?i=${encodeURIComponent(id)}&apikey=${encodeURIComponent(CFG.omdbKey)}`); j = await r.json(); cset(k, j, 72 * H); }
    if (j.imdbRating && j.imdbRating !== 'N/A' && $('#imdbScore')) $('#imdbScore').innerHTML = `<span class="score">IMDb ${esc(j.imdbRating)}</span>`; } catch (e) {}
}
function pickTrailer(d) {
  const v = (d.videos?.results || []).filter(v => v.site === 'YouTube');
  return v.find(x => x.type === 'Trailer' && x.official) || v.find(x => x.type === 'Trailer') || v.find(x => x.type === 'Teaser') || v[0];
}
const seasonCount = (k, sn) => new Set(S.hist.filter(h => h.k === k && h.se === sn && h.ep).map(h => h.ep)).size;
async function openSeason(k, sn, btn) {
  const box = btn.nextElementSibling; box.hidden = !box.hidden; if (box.hidden || box.dataset.ld) return;
  box.innerHTML = '<div class="spin" style="margin:10px auto"></div>';
  const id = k.split(':')[1];
  try {
    const s = await tm(`/tv/${id}/season/${sn}`, {}, 24 * H); box.dataset.ld = 1;
    const done = new Set(S.hist.filter(h => h.k === k && h.se === sn && h.ep).map(h => h.ep));
    box.innerHTML = `<div class="row" style="padding:6px 8px"><button class="ghost small" data-a="seasonall" data-k="${k}" data-v="${sn}">Mark season watched</button></div>` + (s.episodes || []).map(e => `<label class="ep"><input type="checkbox" data-a="ep" data-k="${k}" data-se="${sn}" data-ep="${e.episode_number}" ${done.has(e.episode_number) ? 'checked' : ''} ${e.air_date && e.air_date > TODAY ? 'disabled' : ''}><span><b style="color:var(--ink)">${e.episode_number}. ${esc(e.name)}</b><br><small>${e.air_date ? fmt(e.air_date) : 'Date to be announced'}${e.runtime ? ' · ' + e.runtime + ' min' : ''}</small></span><small>${e.vote_average ? '★ ' + e.vote_average.toFixed(1) : ''}</small></label>`).join('');
  } catch (e) { box.innerHTML = '<p class="err">Could not load episodes.</p>'; }
}

/* ---------- people ---------- */
V.person = id => { setTimeout(() => drawPerson(id)); return `<div class="page" id="pp"><div class="boot"><div class="spin"></div></div></div>`; };
async function drawPerson(id) {
  let p; try { p = await tm(`/person/${id}`, {append_to_response: 'combined_credits,external_ids'}, 24 * H); } catch (e) { $('#pp') && ($('#pp').innerHTML = empty('This person could not be loaded.')); return; }
  if (location.hash !== '#person/' + id || !$('#pp')) return;
  S.pn[id] = {n: p.name, p: p.profile_path || ''};
  const f = S.fp.includes(+id), cc = p.combined_credits || {};
  const all = [...(cc.cast || []), ...(cc.crew || []).filter(c => ['Director', 'Screenplay', 'Writer', 'Creator'].includes(c.job))].filter((c, i, a) => a.findIndex(x => x.id === c.id && x.media_type === c.media_type) === i);
  const its = all.map(c => { const it = item(c); if (it) it.role = c.character || c.job; return it; }).filter(Boolean);
  const known = its.filter(i => i.vc > 30).sort((a,b) => b.vc - a.vc).slice(0, 14);
  const byDate = its.slice().sort((a,b) => (b.d || '9999') > (a.d || '9999') ? 1 : -1);
  const seen = seenKeys(), sc = its.filter(i => seen.has(i.k)).length;
  $('#pp').innerHTML = `<div class="two" style="align-items:start"><div><h1>${esc(p.name)}</h1>
    <p class="muted">${esc(p.known_for_department || '')}${p.birthday ? ' · born ' + fmt(p.birthday) : ''}${p.place_of_birth ? ' in ' + esc(p.place_of_birth) : ''}${p.deathday ? ' · died ' + fmt(p.deathday) : ''}</p>
    <div class="row" style="margin-bottom:16px"><button data-a="fp" data-v="${id}" class="${f ? 'on-btn' : 'pri'}">${f ? '✓ Following' : 'Follow for release updates'}</button>${p.external_ids?.imdb_id ? `<a class="btn ghost" href="https://www.imdb.com/name/${esc(p.external_ids.imdb_id)}/" target="_blank" rel="noopener">IMDb ↗</a>` : ''}<span class="muted small">You've seen ${sc} of ${its.length} titles</span></div>
    <div class="review" style="white-space:pre-line;max-height:16em;overflow:auto">${esc(p.biography || 'No biography on TMDB yet.')}</div></div>
    <div style="max-width:300px">${p.profile_path ? `<img src="${img(p.profile_path, 'h632')}" alt="${esc(p.name)}" style="border-radius:14px">` : ''}</div></div>
    ${known.length ? `<h2 style="margin-top:30px">Known for</h2><div class="track" style="padding-left:0">${known.map(i => card(i, i.role)).join('')}</div>` : ''}
    <h2 style="margin-top:30px">Filmography</h2><div class="grid">${byDate.map(i => card(i, `${yr(i.d) || 'Upcoming'}${i.role ? ' · ' + i.role : ''}`)).join('')}</div>`;
  document.title = `${p.name} · CineTrack`;
}

/* ---------- franchises ---------- */
V.collection = id => { setTimeout(() => drawCollection(id)); return `<div class="page" id="cp"><div class="boot"><div class="spin"></div></div></div>`; };
async function drawCollection(id) {
  let c; try { c = await tm(`/collection/${id}`, {}, 24 * H); } catch (e) { $('#cp') && ($('#cp').innerHTML = empty('This franchise could not be loaded.')); return; }
  if (!$('#cp')) return;
  S.cn[id] = {n: c.name, p: c.poster_path || '', b: c.backdrop_path || ''};
  const parts = (c.parts || []).map(r => item(r, 'movie')).filter(Boolean).sort((a,b) => (a.d || '9999') > (b.d || '9999') ? 1 : -1);
  const seen = seenKeys(), rel = parts.filter(p => p.d && p.d <= TODAY), done = rel.filter(p => seen.has(p.k)).length, f = S.fg.includes(+id);
  const next = parts.find(p => !seen.has(p.k) && p.d && p.d <= TODAY);
  $('#cp').innerHTML = `<div class="coll" style="background-image:url('${img(c.backdrop_path, 'w1280')}');min-height:340px;margin-bottom:28px"><div><h1>${esc(c.name)}</h1><p>${esc(c.overview || '')}</p>
    <p class="gold" style="font-weight:700">You've seen ${done} of ${rel.length} released${next ? ` · next up: ${esc(next.t)}` : ''}</p><div class="bar" style="max-width:400px"><i style="width:${rel.length ? done / rel.length * 100 : 0}%"></i></div>
    <button data-a="fg" data-v="${id}" class="${f ? 'on-btn' : 'pri'}">${f ? '✓ Following' : 'Follow this franchise'}</button></div></div>
    <h2>In release order</h2><div class="grid">${parts.map((p, i) => card(p, `${i + 1} · ${yr(p.d) || 'Upcoming'}`)).join('')}</div>`;
  document.title = `${c.name} · CineTrack`;
}
V.franchises = () => {
  const mine = Object.keys(S.cn).filter(id => S.fg.includes(+id) || Object.values(S.meta).some(m => m.c === +id));
  return `<div class="page"><h1>Franchises and universes</h1><p class="muted">Every series of films, in order, with your progress.</p>
  <div class="sug" style="max-width:520px;margin-bottom:24px"><input id="colq" type="search" placeholder="Find a franchise, for example The Blue Elephant or Star Wars" autocomplete="off"><div class="dd" id="cold" hidden></div></div>
  ${mine.length ? `<h2>Your franchises</h2><div class="cols" style="margin-bottom:30px">${mine.map(id => collTile(id, S.cn[id])).join('')}</div>` : ''}
  <h2>Franchises in today's popular films</h2><div class="cols" id="popcol">${skel(3, true)}</div></div>`;
};
const collTile = (id, c) => `<a class="coll" href="#collection/${id}" style="background-image:url('${img(c.b, 'w780')}');min-height:180px;text-decoration:none"><div><h3 style="margin:0">${esc(c.n)}</h3>${S.fg.includes(+id) ? '<span class="gold small">Following</span>' : ''}</div></a>`;
async function loadPopularCollections() {
  const el = $('#popcol'); if (!el) return;
  try {
    const [a, b] = await Promise.all([fetchPreset(P.popular()), fetchPreset(P.topRated())]);
    const ds = await Promise.all([...a.items.slice(0, 20), ...b.items.slice(0, 20)].map(i => tm(`/movie/${i.id}`, {}, 48 * H).catch(() => null)));
    const cs = new Map(); for (const d of ds) if (d?.belongs_to_collection) cs.set(d.belongs_to_collection.id, {n: d.belongs_to_collection.name, b: d.belongs_to_collection.backdrop_path, p: d.belongs_to_collection.poster_path});
    if ($('#popcol')) $('#popcol').innerHTML = [...cs].map(([id, c]) => collTile(id, c)).join('') || '<p class="muted">None found right now.</p>';
  } catch (e) { el.innerHTML = '<p class="err">Could not load franchises.</p>'; }
}

/* ---------- library ---------- */
let LT = 'watch';
const asItem = k => { const m = metaOf(k); return m ? Object.assign({}, m, {k, id: +k.split(':')[1], mt: k.split(':')[0], g: m.g || []}) : null; };
V.library = () => {
  const tabs = [['watch', `My list (${S.watch.length})`], ['hist', `History (${S.hist.length})`], ['rate', `Ratings (${Object.keys(S.rate).length})`], ['fol', 'Following']];
  let body = '';
  const thumb = (m, href) => `<a href="${href}">${m.p ? `<img loading="lazy" src="${img(m.p, 'w92')}" alt="">` : '<span class="ph"></span>'}</a>`;
  if (LT === 'watch') {
    const ts = S.watch.map(asItem).filter(Boolean);
    body = ts.length ? `<div class="grid">${ts.map(t => card(t, t.d > TODAY ? 'Releases ' + fmt(t.d) : yr(t.d))).join('')}</div>` : empty('Your list is empty. Press + on any poster to add it.', '<a class="btn pri" href="#home">Find something to watch</a>');
  } else if (LT === 'hist') {
    const hs = S.hist.slice().sort((a,b) => a.date < b.date ? 1 : a.date > b.date ? -1 : b.at - a.at);
    body = hs.length ? `<div class="list">${hs.slice(0, 400).map(h => { const m = metaOf(h.k) || {t: 'Unknown title'}; const [mt, id] = h.k.split(':'); return `<div class="li">${thumb(m, `#${mt}/${id}`)}<span><b><a href="#${mt}/${id}" style="text-decoration:none">${esc(m.t)}</a></b><span class="muted small">${fmt(h.date)}${mt === 'tv' ? (h.ep ? ` · S${h.se}E${h.ep}` : ` · season ${h.se || 1}, ${h.n || 1} episode${(h.n || 1) > 1 ? 's' : ''}`) : ''}${h.plat ? ' · ' + esc(S.conn[h.plat]?.n || h.plat) : ''}${h.src && h.src !== 'manual' ? ' · imported' : ''}</span></span><span class="row"><button class="ghost" data-a="edith" data-v="${h.at}">Edit</button><button class="ghost" data-a="delh" data-v="${h.at}">Delete</button></span></div>`; }).join('')}</div>${hs.length > 400 ? `<p class="muted">Showing your latest 400 of ${hs.length} entries.</p>` : ''}` : empty('Nothing logged yet. Log a watch from any title, or import your Netflix history.', '<a class="btn pri" href="#platforms">Import history</a>');
  } else if (LT === 'rate') {
    const rs = Object.entries(S.rate).sort((a,b) => b[1] - a[1]);
    body = rs.length ? `<div class="list">${rs.map(([k, v]) => { const m = metaOf(k) || {t: k}; const [mt, id] = k.split(':'); return `<div class="li">${thumb(m, `#${mt}/${id}`)}<span><b>${esc(m.t)}</b><span class="muted small">${yr(m.d)}</span></span>${stars(k, v)}</div>`; }).join('')}</div>` : empty('Rate what you have seen to sharpen your recommendations.');
  } else {
    body = `<h3>People</h3>${S.fp.length ? `<div class="pgrid">${S.fp.map(id => personCard(Object.assign({id}, S.pn[id] || {n: 'Person'}), 'Following')).join('')}</div>` : '<p class="muted">No one yet. Open an actor or director and press Follow.</p>'}
    <h3 style="margin-top:28px">Franchises</h3>${S.fg.length ? `<div class="cols">${S.fg.map(id => collTile(id, S.cn[id] || {n: 'Franchise'})).join('')}</div>` : '<p class="muted">None yet.</p>'}`;
  }
  return `<div class="page"><div class="row" style="justify-content:space-between"><h1 style="margin:0">My list</h1><button data-a="quick">Quick log</button></div>
  <div class="tabs" style="margin-top:16px">${tabs.map(([k, l]) => `<button class="chip ${LT === k ? 'on' : ''}" data-a="lt" data-v="${k}">${l}</button>`).join('')}</div>${body}</div>`;
};

/* ---------- releases & notifications ---------- */
V.releases = () => {
  const wl = S.watch.map(asItem).filter(m => m && m.d && m.d > TODAY).sort((a,b) => a.d > b.d ? 1 : -1);
  return `<div class="page" style="padding-bottom:0"><h1>Releases</h1><p class="muted">Release dates are the ones studios announce and can change. Follow people and franchises, or add titles to your list, to get updates under the bell.</p>
  ${wl.length ? `<h2>On your list</h2><div class="list" style="margin-bottom:30px">${wl.map(m => `<a class="li" href="#${m.mt}/${m.id}" style="text-decoration:none">${m.p ? `<img src="${img(m.p, 'w92')}" alt="">` : '<span class="ph"></span>'}<span><b>${esc(m.t)}</b><span class="muted small">${fmt(m.d)}</span></span><b class="gold">${days(m.d)} days</b></a>`).join('')}</div>` : ''}</div>
  <div class="rows flat">${S.fp.length || S.fg.length ? rowSec('From people and franchises you follow', followedUpcoming, {s: 'Recent and upcoming work by the actors, directors and franchises you follow'}) : ''}${presetRow('upcoming')}${presetRow('upcomingWorld')}${presetRow('nowPlaying')}${presetRow('latest')}${presetRow('tvAiring')}${presetRow('recentlyAdded')}</div>`;
};
async function followedUpcoming() {
  const out = [];
  const ps = await Promise.all(S.fp.slice(0, 20).map(id => tm(`/person/${id}/combined_credits`, {}, 12 * H).then(j => [id, j]).catch(() => [id, {}])));
  for (const [id, j] of ps) for (const c of [...(j.cast || []), ...(j.crew || []).filter(c => c.job === 'Director')]) { const d = c.release_date || c.first_air_date; if (d && d > shift(-30)) { const it = item(c); if (it) { it.why = S.pn[id]?.n; out.push(it); } } }
  const cs = await Promise.all(S.fg.slice(0, 20).map(id => tm(`/collection/${id}`, {}, 24 * H).catch(() => ({}))));
  for (const c of cs) for (const r of (c.parts || [])) if (r.release_date && r.release_date > shift(-30)) { const it = item(r, 'movie'); it.why = c.name; out.push(it); }
  return out.sort((a,b) => a.d > b.d ? 1 : -1);
}
let NOTES = [];
async function refreshNotes() {
  const N = [];
  for (const k of S.watch) { const m = metaOf(k); if (m?.d && days(m.d) <= 60 && days(m.d) >= -30) N.push({key: k + (m.d > TODAY ? ':soon' : ':out'), k, t: m.t, d: m.d, why: 'on your list'}); if (m?.nx && days(m.nx) <= 14 && days(m.nx) >= -7) N.push({key: k + ':ep' + m.nx, k, t: m.t, d: m.nx, why: 'new episode', ep: 1}); }
  try { for (const it of await followedUpcoming()) if (days(it.d) <= 60 && days(it.d) >= -30) N.push({key: it.k + (it.d > TODAY ? ':soon' : ':out'), k: it.k, t: it.t, d: it.d, why: 'with ' + (it.why || 'someone you follow')}); } catch (e) {}
  NOTES = N.filter((n, i, a) => a.findIndex(x => x.key === n.key) === i).sort((a,b) => a.d > b.d ? 1 : -1);
  bell();
}
function bell() { const u = NOTES.filter(n => !S.seen.includes(n.key)).length; const b = $('#bellN'); b.hidden = !u; b.textContent = u; $('#me').textContent = ini(S.prof.name || 'C'); }
function openNotes() {
  const p = $('#notes'); if (!p.hidden) { p.hidden = true; return; }
  p.innerHTML = `<h3>Release updates</h3>${NOTES.length ? NOTES.map(n => `<div class="note"><a href="#${n.k.replace(':', '/')}">${esc(n.t)}</a>${S.seen.includes(n.key) ? '' : ' <b class="gold">new</b>'}<div>${n.ep ? 'New episode ' : n.d > TODAY ? 'Releases ' : 'Out since '}${fmt(n.d)}${n.d > TODAY ? `, in ${days(n.d)} days` : ''}</div><div class="small muted">${esc(n.why)}</div></div>`).join('') : '<p class="muted">Follow people or franchises, or add upcoming titles to your list, and their news shows up here.</p>'}<div class="row" style="margin-top:12px"><a class="btn" href="#releases">All releases</a></div>`;
  p.hidden = false; S.seen = [...new Set([...S.seen, ...NOTES.map(n => n.key)])].slice(-500); save(); bell();
}

/* ---------- stats ---------- */
const minutesOf = h => { const m = S.meta[h.k]; if (!m) return 0; return (m.rt || (m.mt === 'tv' ? 40 : 110)) * (m.mt === 'tv' ? (h.ep ? 1 : (h.n || 1)) : 1); };
V.stats = () => {
  if (!S.hist.length) return `<div class="page"><h1>Your statistics</h1>${empty('Log or import what you watch and CineTrack charts your hours, genres, countries, people and platforms here.', '<div class="row" style="justify-content:center"><a class="btn pri" href="#platforms">Import history</a><button data-a="quick">Quick log</button></div>')}</div>`;
  const mins = S.hist.reduce((a, h) => a + minutesOf(h), 0);
  const ms = [...seenKeys()].map(k => S.meta[k]).filter(Boolean);
  const eps = S.hist.filter(h => S.meta[h.k]?.mt === 'tv').reduce((a, h) => a + (h.ep ? 1 : (h.n || 1)), 0);
  const rv = Object.values(S.rate), avg = rv.length ? (rv.reduce((a, b) => a + b, 0) / rv.length).toFixed(1) : '–';
  const G = {}, Cn = {}, D = {}, PL = {}, PE = {};
  for (const h of S.hist) { const m = S.meta[h.k]; if (!m) continue; const mn = minutesOf(h);
    for (const g of m.g || []) G[g] = (G[g] || 0) + mn / (m.g.length || 1);
    const c = isEg(m) ? 'Egyptian' : 'International'; Cn[c] = (Cn[c] || 0) + mn;
    const pl = platName(h.plat) || 'Not set'; PL[pl] = (PL[pl] || 0) + mn; }
  for (const m of ms) { if (m.d) { const d = Math.floor(+m.d.slice(0, 4) / 10) * 10 + 's'; D[d] = (D[d] || 0) + 1; } for (const p of (m.pe || []).slice(0, 5)) PE[p] = (PE[p] || 0) + 1; }
  const now = new Date(), months = [];
  for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); months.push({k: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`, l: d.toLocaleDateString(undefined, {month: 'short'}), v: 0}); }
  for (const h of S.hist) { const m = months.find(x => x.k === h.date.slice(0, 7)); if (m) m.v += minutesOf(h) / 60; }
  const mx = Math.max(1, ...months.map(m => m.v)), best = months.reduce((a, m) => m.v > a.v ? m : a, months[0]);
  const bars = (o, lab, val, n = 8, sort = true) => { const e = Object.entries(o); if (sort) e.sort((a,b) => b[1] - a[1]); const ee = e.slice(0, n), top = Math.max(...ee.map(x => x[1]), 1); return `<div class="bars">${ee.map(([k, v]) => `<div class="bb"><span>${lab(k)}</span><span class="t"><i style="width:${v / top * 100}%"></i></span><span class="small muted">${val(v)}</span></div>`).join('')}</div>`; };
  const RD = {}; for (const v of rv) RD[v + '★'] = (RD[v + '★'] || 0) + 1;
  const topG = Object.entries(G).sort((a,b) => b[1] - a[1])[0];
  return `<div class="page"><h1>${Math.round(mins / 60).toLocaleString()} hours of film and television${topG ? `, mostly ${esc(topG[0].toLowerCase())}` : ''}</h1><p class="muted">${best.v ? `Your busiest month was ${esc(best.l)} with ${Math.round(best.v)} hours.` : 'Nothing logged in the last twelve months.'}</p>
  <div class="kpis" style="margin:24px 0">${[[ms.filter(m => m.mt === 'movie').length, 'films seen'], [ms.filter(m => m.mt === 'tv').length, 'series started'], [eps, 'episodes logged'], [avg, 'average rating'], [S.watch.length, 'on your list']].map(([v, l]) => `<div class="box"><div class="big">${v}</div><p>${l}</p></div>`).join('')}</div>
  <div class="box" style="margin-bottom:20px"><h3>Hours per month</h3><div class="cbars">${months.map(m => `<div title="${Math.round(m.v)} h"><span class="small">${m.v ? Math.round(m.v) : ''}</span><i style="height:${m.v / mx * 80}%"></i><span>${esc(m.l)}</span></div>`).join('')}</div></div>
  <div class="cols">
   <div class="box"><h3>Egyptian and international</h3>${bars(Cn, esc, v => Math.round(v / 60) + ' h')}</div>
   <div class="box"><h3>Genres by time</h3>${bars(G, esc, v => Math.round(v / 60) + ' h')}</div>
   <div class="box"><h3>Most-watched people</h3>${bars(PE, k => `<a href="#person/${k}">${esc(S.pn[k]?.n || 'Unknown')}</a>`, v => v)}</div>
   <div class="box"><h3>Decades</h3>${bars(Object.fromEntries(Object.entries(D).sort()), esc, v => v, 14, false)}</div>
   <div class="box"><h3>Platforms by time</h3>${bars(PL, esc, v => Math.round(v / 60) + ' h')}</div>
   <div class="box"><h3>Your ratings</h3>${rv.length ? bars(RD, esc, v => v, 5) : '<p class="muted">No ratings yet.</p>'}</div>
  </div></div>`;
};

/* ---------- platforms & import ---------- */
V.platforms = () => {
  setTimeout(drawPlatforms);
  return `<div class="page"><h1>Streaming platforms</h1>
  <p>Choose the services you use in ${esc(cname(S.set.region))}. CineTrack then shows what's on them, filters Discover by them and adds an "On your services" row to Home. No streaming service offers a public way to sync what you watch, so CineTrack never asks for your streaming passwords. Import a history file where a service lets you download one, or log in two taps.</p>
  <div class="cols" style="margin:22px 0"><div class="box"><h3>Netflix history import</h3><p class="small muted">On Netflix: Account, then your profile, then Viewing activity, then Download all. Import that CSV file here; every title is matched against TMDB.</p><button class="pri" data-a="import" data-v="Netflix">Import from Netflix</button></div>
  <div class="box"><h3>Any other service</h3><p class="small muted">Paste or upload a list with one title and date per line, such as an export from Shahid, OSN+, WATCH IT or Prime Video, or your own notes.</p><button data-a="import" data-v="">Import a title list</button></div></div>
  <h2>Services in ${esc(cname(S.set.region))}</h2><p class="small muted">Availability data comes from JustWatch through TMDB. Services it doesn't cover, such as WATCH IT, are tracked by logging or list import.</p><div class="cols" id="plats">${skel(6, true)}</div></div>`;
};
const PIN = [8, 1715, 629, 119, 337, 630, 1750, 350, 2, 3, 283, 11];
const HIDE = new Set([2791]);
const MANUAL = {watchit: 'WATCH IT', tv: 'TV broadcast', cinema: 'Cinema'};
async function loadProviders() {
  const R = S.set.region;
  const [a, b] = await Promise.all(['movie', 'tv'].map(t => tm(`/watch/providers/${t}`, {watch_region: R}, 72 * H).catch(() => ({}))));
  const by = new Map();
  for (const p of [...(a.results || []), ...(b.results || [])]) if (!HIDE.has(p.provider_id) && !by.has(p.provider_id)) by.set(p.provider_id, p);
  const rank = p => { const i = PIN.indexOf(p.provider_id); return i >= 0 ? i - 100 : (p.display_priorities?.[R] ?? p.display_priority ?? 999); };
  PROVS = [...by.values()].sort((x, y) => rank(x) - rank(y));
  if (!PROVS.length) throw new Error('no providers');
  return PROVS;
}
const platName = v => S.conn[v]?.n || MANUAL[v] || (v && !/^\d+$/.test(v) ? v : '');
async function drawPlatforms() {
  try { if (!PROVS.length) await loadProviders(); } catch (e) { $('#plats') && ($('#plats').innerHTML = '<p class="err">Could not load the services list.</p>'); return; }
  const el = $('#plats'); if (!el) return;
  const man = ['EG', 'SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'JO', 'LB', 'MA', 'TN', 'DZ', 'IQ'].includes(S.set.region) ? `<div class="box plat"><span class="ph" style="width:46px;height:46px;border-radius:10px;display:grid;place-items:center;background:#1d1d1d;color:var(--gold);font-weight:800">W</span><div><div class="row" style="justify-content:space-between"><h3 style="margin:0">WATCH IT</h3><button data-a="conn" data-v="watchit" class="${S.conn.watchit ? 'on-btn' : ''}">${S.conn.watchit ? '✓ I use this' : 'I use this'}</button></div><p class="small muted" style="margin:6px 0 0">${S.hist.filter(h => h.plat === 'watchit').length} log entries · not on JustWatch, so log or import manually</p></div></div>` : '';
  el.innerHTML = man + PROVS.slice(0, 36).map(p => { const c = S.conn[p.provider_id]; const n = S.hist.filter(h => +h.plat === p.provider_id).length; return `<div class="box plat"><img src="${img(p.logo_path, 'w92')}" alt=""><div><div class="row" style="justify-content:space-between"><h3 style="margin:0">${esc(p.provider_name)}</h3><button data-a="conn" data-v="${p.provider_id}" class="${c ? 'on-btn' : ''}">${c ? '✓ I use this' : 'I use this'}</button></div><p class="small muted" style="margin:6px 0 0">${n} log entr${n === 1 ? 'y' : 'ies'}${c ? ' · added ' + fmt(c.at) : ''} · <a href="#onservice/${p.provider_id}">What's on it</a></p></div></div>`; }).join('');
}
V.onservice = id => { const p = PROVS.find(x => x.provider_id === +id); return feedPage(`On ${esc(p?.provider_name || 'this service')}`, `Popular now in ${esc(cname(S.set.region))}`, page => fetchPreset({path: '/discover/movie', q: {watch_region: S.set.region, with_watch_providers: id, sort_by: 'popularity.desc'}}, page)); };

function parseDate(s) {
  s = String(s || '').trim().replace(/^"|"$/g, '');
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4})$/);
  if (m) { let [, a, b, y] = m; y = y.length === 2 ? '20' + y : y; let mo = +a, d = +b; if (mo > 12) [mo, d] = [d, mo]; return `${y}-${pad(mo)}-${pad(d)}`; }
  const d = new Date(s); return isNaN(d) ? null : ymd(d);
}
function splitCSV(line) { const out = []; let cur = '', q = false; for (const ch of line) { if (ch === '"') q = !q; else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map(s => s.trim()); }
function parseRows(text) {
  const rows = [];
  text.split(/\r?\n/).filter(l => l.trim()).forEach((l, i) => {
    const c = splitCSV(l); if (i === 0 && /title/i.test(c[0]) && /date/i.test(c[1] || '')) return;
    const d = parseDate(c[1]); if (!c[0] || !d || d > TODAY) return;
    const parts = c[0].split(':').map(s => s.trim());
    const se = (c[0].match(/(?:season|series|الموسم)\s*(\d+)/i) || [])[1];
    const isEp = parts.length >= 3 || /season|episode|chapter|الحلقة/i.test(c[0]);
    rows.push({show: isEp ? parts[0] : c[0], d, se: se ? +se : 1, isEp});
  });
  return rows;
}
function importDlg(src) {
  openDlg(`<h3 style="margin:0">${src ? 'Import from ' + esc(src) : 'Import a title list'}</h3>
   ${src ? '' : `<label>Watched on<select id="imps"><option value="">Not set</option>${Object.entries(MANUAL).map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}${PROVS.slice(0, 24).map(p => `<option value="${p.provider_id}">${esc(p.provider_name)}</option>`).join('')}</select></label>`}
   <label>History file (.csv)<input type="file" id="impf" accept=".csv,text/csv,text/plain"></label>
   <label>Or paste rows: Title, Date<textarea id="impt" placeholder="Stranger Things: Season 4: Chapter One,3/2/2024&#10;The Blue Elephant,2024-02-14"></textarea></label>
   <div id="impo" class="small"></div><div class="bar" id="impb" hidden><i style="width:0"></i></div>
   <div class="row" style="justify-content:flex-end"><button value="cancel" class="ghost" formnovalidate>Close</button><button value="ok" class="pri" id="impgo">Match and import</button></div>`, () => { runImport(src); return false; });
  $('#impt').oninput = () => { const r = parseRows($('#impt').value); $('#impo').textContent = $('#impt').value.trim() ? `${r.length} dated rows, ${new Set(r.map(x => x.show.toLowerCase())).size} different titles` : ''; };
  $('#impf').onchange = async e => { const f = e.target.files[0]; if (f) { $('#impt').value = await f.text(); $('#impt').oninput(); } };
}
const ARABR = new Set(['EG', 'SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'JO', 'LB', 'MA', 'TN', 'DZ', 'IQ', 'SY', 'PS', 'LY', 'SD', 'YE']);
// rank search hits for an imported title: exact name, then the user's region's language, then popularity
const impScore = (x, low) => (((x.name || x.title || '').toLowerCase() === low) ? 1000 : 0) + ((ARABR.has(S.set.region) && x.original_language === 'ar') || (x.origin_country || []).includes(S.set.region) ? 20 : 0) + Math.log1p(x.vote_count || 0) * 2 + Math.min(x.popularity || 0, 50) / 10;
async function runImport(src) {
  const rows = parseRows($('#impt').value); if (!rows.length) { $('#impo').textContent = 'No dated rows found.'; return; }
  const btn = $('#impgo'); btn.disabled = true;
  const names = [...new Set(rows.map(r => r.show))], map = {};
  const bar = $('#impb'); bar.hidden = false;
  let done = 0;
  await Promise.all(names.map(async n => {
    const isEp = rows.some(r => r.show === n && r.isEp), low = n.toLowerCase();
    try { const j = await tm(isEp ? '/search/tv' : '/search/multi', {query: n}, 72 * H); const r = (j.results || []).filter(x => x.media_type !== 'person').sort((a, b) => impScore(b, low) - impScore(a, low))[0]; if (r) map[n] = item(r, isEp ? 'tv' : undefined); } catch (e) {}
    done++; bar.firstElementChild.style.width = (done / names.length * 100) + '%'; $('#impo').textContent = `Matching titles: ${done} of ${names.length}`;
  }));
  const have = new Set(S.hist.map(h => h.k + h.date)), added = [];
  const pid = src ? String(PROVS.find(p => p.provider_name.toLowerCase().startsWith(src.toLowerCase()))?.provider_id || src) : ($('#imps')?.value || '');
  rows.forEach((r, i) => { const it = map[r.show]; if (!it) return; const e = {k: it.k, date: r.d, plat: pid, src: src || 'list', at: Date.now() + i}; if (it.mt === 'tv') { e.se = r.se; e.n = 1; } else if (have.has(e.k + e.date)) return; have.add(e.k + e.date); added.push(e); });
  S.hist.push(...added);
  const ks = [...new Set(added.map(a => a.k))];
  for (let i = 0; i < ks.length; i += 6) { $('#impo').textContent = `Saving details ${Math.min(i + 6, ks.length)} of ${ks.length}…`; await Promise.all(ks.slice(i, i + 6).map(ensureMeta)); }
  save(); dlg.close(); render(true);
  const miss = names.filter(n => !map[n]);
  toast(`Imported ${added.length} entries for ${ks.length} titles${miss.length ? `; ${miss.length} not found` : ''}`, () => { S.hist = S.hist.filter(h => !added.includes(h)); save(); render(true); });
}

/* ---------- connections ---------- */
let CA = null, CB = null, GC = null;
V.connections = () => `<div class="page"><h1>Connections</h1><p class="muted">How films and series link up through the people who make them.</p>
  <div class="box" style="margin-bottom:24px"><h3>Degrees of separation</h3><div class="cols">
   <div class="sug"><label>From<input id="ca" type="search" placeholder="Search a title" value="${esc(CA?.t || '')}" autocomplete="off"></label><div class="dd" hidden></div></div>
   <div class="sug"><label>To<input id="cb" type="search" placeholder="Search a title" value="${esc(CB?.t || '')}" autocomplete="off"></label><div class="dd" hidden></div></div></div>
   <div id="pathOut" style="margin-top:16px"><p class="muted">Pick two titles, for example an Egyptian classic and a Hollywood film.</p></div></div>
  <div class="box"><h3>Map around a title</h3><div class="sug" style="max-width:480px"><label>Centre title<input id="gcq" type="search" placeholder="Search a title" value="${esc(GC?.t || '')}" autocomplete="off"></label><div class="dd" hidden></div></div><svg id="graph" style="margin-top:14px" aria-label="Connection map"></svg><p class="small muted" style="margin:8px 0 0">Each spoke is a principal cast member or director, linked to their best-known other work.</p></div></div>`;
async function people(k) { const [mt, id] = k.split(':'); const c = await tm(`/${mt}/${id}/${mt === 'tv' ? 'aggregate_credits' : 'credits'}`, {}, 48 * H); return [...(c.crew || []).filter(x => x.job === 'Director' || (x.jobs || []).some(j => j.job === 'Director')).slice(0, 2), ...(c.cast || []).slice(0, 10)].filter((p, i, a) => a.findIndex(x => x.id === p.id) === i); }
async function credits(pid) { const j = await tm(`/person/${pid}/combined_credits`, {}, 48 * H); return [...(j.cast || []), ...(j.crew || []).filter(c => c.job === 'Director')]; }
const ckey = c => (c.media_type || 'movie') + ':' + c.id;
async function drawPath() {
  const out = $('#pathOut'); if (!out || !CA || !CB) return;
  if (CA.k === CB.k) { out.innerHTML = '<p class="muted">Pick two different titles.</p>'; return; }
  out.innerHTML = '<div class="spin"></div>';
  try {
    const [pa, pb] = await Promise.all([people(CA.k), people(CB.k)]);
    const ib = new Set(pb.map(p => p.id));
    const chip = (h, t, on) => `<a class="chip ${on ? 'on' : ''}" href="${h}">${esc(t)}</a>`, ar = '<span class="gold">→</span>', th = x => '#' + x.k.replace(':', '/');
    const direct = pa.find(p => ib.has(p.id));
    if (direct) { out.innerHTML = `<p class="gold" style="font-weight:800">1 step apart</p><div class="path">${chip(th(CA), CA.t, 1)}${ar}${chip('#person/' + direct.id, direct.name)}${ar}${chip(th(CB), CB.t, 1)}</div>`; return; }
    const ca = await Promise.all(pa.map(p => credits(p.id).catch(() => [])));
    const cb = await Promise.all(pb.map(p => credits(p.id).catch(() => [])));
    const mapB = new Map(); cb.forEach((l, i) => l.forEach(c => mapB.set(ckey(c), pb[i])));
    let best = null;
    ca.forEach((l, i) => l.forEach(c => { const pbp = mapB.get(ckey(c)); if (pbp && ckey(c) !== CA.k && ckey(c) !== CB.k && (!best || (c.vote_count || 0) > (best.c.vote_count || 0))) best = {c, a: pa[i], b: pbp}; }));
    if (best) { const mid = item(best.c); out.innerHTML = `<p class="gold" style="font-weight:800">2 steps apart</p><div class="path">${chip(th(CA), CA.t, 1)}${ar}${chip('#person/' + best.a.id, best.a.name)}${ar}${chip(th(mid), mid.t, 1)}${ar}${chip('#person/' + best.b.id, best.b.name)}${ar}${chip(th(CB), CB.t, 1)}</div>`; }
    else out.innerHTML = '<p>More than two steps apart through their main cast and directors.</p>';
  } catch (e) { out.innerHTML = '<p class="err">Could not trace the link right now.</p>'; }
}
let GDATA = null;
async function loadGraph() {
  if (!GC) { GC = (await fetchPreset(P.egPopular())).items[0]; const i = $('#gcq'); if (i) i.value = GC.t; }
  const g = GC, ps = (await people(g.k)).slice(0, 10);
  const cr = await Promise.all(ps.map(p => credits(p.id).catch(() => [])));
  if (g !== GC) return;
  GDATA = ps.map((p, i) => { const o = cr[i].filter(c => ckey(c) !== g.k && c.vote_count > 10).sort((a,b) => b.vote_count - a.vote_count)[0]; return {p, o: o && item(o)}; });
  drawGraph();
}
function drawGraph() {
  const svg = $('#graph'); if (!svg || !GDATA || !GC) return;
  const W = svg.clientWidth, Hh = svg.clientHeight, cx = W / 2, cy = Hh / 2, R2 = Math.max(60, Math.min(W / 2 - 110, Hh / 2 - 40)), R1 = R2 * .5;
  const short = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;
  svg.setAttribute('viewBox', `0 0 ${W} ${Hh}`);
  let s = '';
  GDATA.forEach((d, i) => { const a = i / GDATA.length * Math.PI * 2 - Math.PI / 2, x1 = cx + Math.cos(a) * R1, y1 = cy + Math.sin(a) * R1, x2 = cx + Math.cos(a) * R2, y2 = cy + Math.sin(a) * R2, right = Math.cos(a) >= 0;
    s += `<line x1="${cx}" y1="${cy}" x2="${x1}" y2="${y1}" stroke="var(--gold)" stroke-opacity=".6" stroke-width="2"/>`;
    if (d.o) s += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="var(--gold)" stroke-opacity=".3" stroke-dasharray="4 4"/><a href="#${d.o.mt}/${d.o.id}"><circle cx="${x2}" cy="${y2}" r="7" fill="${seenKeys().has(d.o.k) ? 'var(--gold)' : '#2b2b30'}" stroke="var(--gold)"/><text x="${x2 + (right ? 12 : -12)}" y="${y2 + 4}" text-anchor="${right ? 'start' : 'end'}">${esc(short(d.o.t, W < 600 ? 14 : 24))}</text></a>`;
    s += `<a href="#person/${d.p.id}"><circle cx="${x1}" cy="${y1}" r="12" fill="var(--ch2)" stroke="var(--gold)"/><text x="${x1}" y="${y1 - 18}" text-anchor="middle" style="fill:var(--gold2);font-size:12px">${esc(short(d.p.name, 18))}</text></a>`; });
  s += `<a href="#${GC.mt}/${GC.id}"><circle cx="${cx}" cy="${cy}" r="28" fill="var(--gold)"/><text x="${cx}" y="${cy + 48}" text-anchor="middle" style="font-weight:800;fill:var(--gold2)">${esc(short(GC.t, 30))}</text></a>`;
  svg.innerHTML = s;
}
const graphRO = new ResizeObserver(() => drawGraph());
function suggest(input, onPick, kind = 'multi') {
  if (!input) return;
  const dd = input.closest('.sug').querySelector('.dd'); let t = 0;
  input.addEventListener('input', () => { clearTimeout(t); const q = input.value.trim(); if (q.length < 2) { dd.hidden = true; return; }
    t = setTimeout(async () => { try { const j = await tm('/search/' + kind, {query: q}, 24 * H); const rs = (j.results || []).filter(r => r.media_type !== 'person').slice(0, 8);
      dd.innerHTML = rs.map((r, i) => `<button type="button" data-i="${i}">${esc(r.title || r.name)} <span class="muted small">${yr(r.release_date || r.first_air_date || '')}${r.media_type === 'tv' ? ' · series' : ''}</span></button>`).join('') || '<p class="muted" style="padding:10px">No matches</p>'; dd.hidden = false;
      dd.onclick = e => { const b = e.target.closest('button'); if (!b) return; const r = rs[+b.dataset.i]; dd.hidden = true; input.value = r.title || r.name; onPick(r); }; } catch (e) {} }, 300); });
  input.addEventListener('blur', () => setTimeout(() => dd.hidden = true, 200));
}

/* ---------- reviews & profile ---------- */
V.reviews = () => {
  const mine = Object.entries(S.myrev).sort((a, b) => b[1].at - a[1].at);
  setTimeout(loadTmdbReviews);
  return `<div class="page"><h1>Reviews</h1><div class="two"><div><h2>Talk of the week</h2><p class="muted small">Recent reviews from TMDB members on this week's trending titles.</p><div class="list" id="trev"><div class="spin"></div></div></div>
  <aside><h2>Your reviews</h2><div class="list">${mine.length ? mine.map(([k, r]) => { const m = metaOf(k) || {t: k}; return `<a class="review" href="#${k.replace(':', '/')}" style="text-decoration:none;display:block"><b>${esc(m.t)}</b> <span class="st">${'★'.repeat(r.s)}</span><div class="txt muted">${esc(r.txt)}</div></a>`; }).join('') : '<p class="muted">You have not written any yet. Open a title and press Review.</p>'}</div></aside></div></div>`;
};
async function loadTmdbReviews() {
  try {
    const t = (await fetchPreset(P.trending())).items.slice(0, 10);
    const rs = await Promise.all(t.map(i => tm(`/${i.mt}/${i.id}/reviews`, {language: 'en-US'}, 12 * H).then(j => (j.results || []).slice(-2).map(r => Object.assign(r, {it: i}))).catch(() => [])));
    const all = rs.flat().sort((a, b) => b.created_at > a.created_at ? 1 : -1).slice(0, 16);
    if ($('#trev')) $('#trev').innerHTML = all.map(r => `<div><a class="gold small" href="#${r.it.mt}/${r.it.id}" style="font-weight:800">${esc(r.it.t)}</a>${revCard(r)}</div>`).join('') || '<p class="muted">No recent reviews.</p>';
  } catch (e) { $('#trev') && ($('#trev').innerHTML = '<p class="err">Could not load reviews.</p>'); }
}
V.profile = () => `<div class="page"><h1>${esc(S.prof.name || 'Your profile')}</h1>
  <div class="two"><form id="pf" class="box" style="display:grid;gap:14px">
    <h3 style="margin:0">Profile and settings</h3>
    <label>Name<input id="pname" maxlength="60" value="${esc(S.prof.name)}" placeholder="How you appear on your reviews"></label>
    <label>About you<textarea id="pbio" maxlength="280" placeholder="What you love to watch">${esc(S.prof.bio)}</textarea></label>
    <label>Your country, for releases and streaming<select id="preg">${COUNTRIES.filter(c => c[0].length === 2 && c[0] !== 'ar').map(([v, l]) => `<option value="${v}" ${S.set.region === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>Title language<select id="plang"><option value="en-US">English</option><option value="ar-EG" ${S.set.lang === 'ar-EG' ? 'selected' : ''}>العربية (Arabic, where available)</option><option value="fr-FR" ${S.set.lang === 'fr-FR' ? 'selected' : ''}>Français</option></select></label>
    <div class="row"><button class="pri" type="submit">Save</button></div></form>
  <aside>${FB && AUTH ? `<div class="box" style="margin-bottom:20px"><h3>Your account</h3><p style="margin:0 0 4px">${esc(AUTH.email)}</p><p class="small muted" id="syncst" style="margin:0 0 14px">${syncText()}</p>
   <div class="row"><button data-a="signout">Sign out</button><button class="ghost" data-a="pwreset">Change password</button><button class="ghost" data-a="delacct">Delete account</button></div></div>` : ''}<div class="box" style="margin-bottom:20px"><h3>Your data</h3><p class="small muted">${FB ? 'Your list, history, ratings and reviews are saved to your account and follow you to any device where you sign in.' : 'Your list, history, ratings and reviews are stored in this browser.'} Copy a backup to move them to another device, or restore one, including a backup from the earlier CineTrack.</p>
   <div class="row"><button data-a="export">Copy backup</button><button data-a="restore">Restore backup</button><button class="ghost" data-a="reset">Clear everything</button></div></div>
   <div class="box"><h3>Cache</h3><p class="small muted">CineTrack keeps recent TMDB answers for a few hours so pages open instantly.</p><button class="ghost" data-a="clearcache">Clear cached data</button></div></aside></div></div>`;
V.notfound = () => `<div class="page">${empty('That page does not exist.', '<a class="btn pri" href="#home">Go home</a>')}</div>`;

/* ---------- router ---------- */
let lastRoute = '';
function route() { const h = location.hash.slice(1) || 'home'; const [a, ...rest] = h.split('/'); return [a, rest]; }
function render(keep) {
  if (LOCKED) { if (FB && !AUTH && !$('#authf')) drawLogin(); return; }
  const [r, args] = route();
  ROWS = {}; rowN = 0; FEED = null; clearInterval(heroT);
  const y = scrollY;
  let html;
  if (r === 'movie' || r === 'tv') html = V.title(r, args[0]);
  else if (r === 'person') html = V.person(args[0]);
  else if (r === 'collection') html = V.collection(args[0]);
  else html = (V[r] || V.notfound)(...args);
  $('#view').innerHTML = html;
  $$('#nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + r));
  if (!['movie', 'tv', 'person', 'collection'].includes(r)) document.title = r === 'home' ? 'CineTrack' : `${$('#view h1')?.textContent || 'CineTrack'} · CineTrack`;
  const full = location.hash !== lastRoute;
  if (full) { scrollTo(0, 0); lastRoute = location.hash; } else if (keep) scrollTo(0, y);
  hookRows();
  if (FEED) { feedIO.observe($('#sent')); feedMore(); }
  if (r === 'home') { if (HERO.length) drawHero(); else loadHero(); if (!matchMedia('(prefers-reduced-motion: reduce)').matches) heroT = setInterval(() => { if (!document.hidden && !$('#hero:hover') && !dlg.open && HERO.length) heroGo(heroI + 1); }, 8000); }
  if (r === 'franchises') { loadPopularCollections(); const q = $('#colq'), dd = $('#cold'); let t = 0; q.oninput = () => { clearTimeout(t); const v = q.value.trim(); if (v.length < 2) { dd.hidden = true; return; } t = setTimeout(async () => { const j = await tm('/search/collection', {query: v}, 24 * H).catch(() => ({})); dd.innerHTML = (j.results || []).slice(0, 8).map(c => `<button type="button" data-go="collection/${c.id}">${esc(c.name)}</button>`).join('') || '<p class="muted" style="padding:10px">No franchise found</p>'; dd.hidden = false; }, 300); }; dd.onclick = e => { const b = e.target.closest('[data-go]'); if (b) location.hash = b.dataset.go; }; }
  if (r === 'connections') {
    suggest($('#ca'), x => { CA = item(x); drawPath(); }); suggest($('#cb'), x => { CB = item(x); drawPath(); }); suggest($('#gcq'), x => { GC = item(x); loadGraph().catch(() => {}); });
    graphRO.observe($('#graph')); loadGraph().catch(() => {}); if (CA && CB) drawPath();
  }
  if (r === 'discover' && !PROVS.length) loadProviders().then(() => { if (route()[0] === 'discover') render(true); }).catch(() => {});
}
// Refresh buttons in place after a change, so rows that already loaded are not fetched again.
function rerender() {
  const [r, a] = route();
  if (['library', 'stats', 'profile', 'reviews', 'platforms'].includes(r)) { render(true); return; }
  for (const b of $$('[data-a="watch"]')) { const on = S.watch.includes(b.dataset.k); if (b.classList.contains('qa')) { b.classList.toggle('on', on); b.textContent = on ? '✓' : '+'; b.setAttribute('aria-label', (on ? 'Remove from' : 'Add to') + ' my list'); } else { b.textContent = on ? '✓ On my list' : '+ My list'; b.classList.toggle('on-btn', on); } }
  if (r === 'movie' || r === 'tv') drawTitle(r, a[0]);
}
addEventListener('hashchange', () => render());
addEventListener('scroll', () => $('#top').classList.toggle('solid', scrollY > 30), {passive: true});

/* ---------- dialog & toast ---------- */
const dlg = $('#dlg'), dlgf = $('#dlgf');
let dlgOK = null;
function openDlg(html, ok, wide) { dlgf.innerHTML = html; dlgOK = ok; dlg.classList.toggle('wide', !!wide); dlg.showModal(); dlgf.querySelector('input:not([type=hidden]),select,textarea')?.focus(); }
dlgf.addEventListener('submit', e => { if (e.submitter?.value === 'ok' && dlgOK) { e.preventDefault(); if (dlgOK(new FormData(dlgf)) !== false) dlg.close(); } });
dlg.addEventListener('close', () => { dlgf.innerHTML = ''; });
let toastT = 0, undoFn = null;
function toast(msg, undo) {
  const el = $('#toast'); undoFn = undo || null;
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button data-a="undo">Undo</button>' : ''}`;
  el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 5000);
}
const btns = ok => `<div class="row" style="justify-content:flex-end"><button value="cancel" class="ghost" formnovalidate>Cancel</button><button value="ok" class="pri">${ok}</button></div>`;
async function trailer(k) {
  const [mt, id] = k.split(':');
  try { const d = await details(mt, id); const v = pickTrailer(d); if (!v) { toast('No trailer on TMDB yet'); return; }
    openDlg(`<iframe class="vid" src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.key)}?autoplay=1&rel=0" title="${esc(v.name)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe><div class="row" style="justify-content:space-between"><b>${esc(d.title || d.name)}</b><button value="cancel" class="ghost" formnovalidate>Close</button></div>`, null, true);
  } catch (e) { toast('Could not load the trailer'); }
}
function logDlg(k, editAt) {
  const ed = editAt ? S.hist.find(h => h.at === editAt) : null;
  const key = k || ed?.k, m = key ? metaOf(key) : null, mt = key?.split(':')[0];
  const mine = Object.keys(S.conn);
  let pick = null;
  openDlg(`<h3 style="margin:0">${ed ? 'Edit log entry' : 'Log a watch'}</h3>
    ${key ? `<p style="margin:0" class="gold">${esc(m?.t || '')}</p>` : `<div class="sug"><label>Title<input id="lq" type="search" placeholder="Search films and series" autocomplete="off" required></label><div class="dd" hidden></div></div>`}
    <label>Date watched<input type="date" name="date" max="${TODAY}" value="${ed?.date || TODAY}" required></label>
    <label>Where<select name="plat"><option value="">Not set</option>${mine.map(p => `<option value="${p}" ${String(ed?.plat) === p ? 'selected' : ''}>${esc(S.conn[p].n)}</option>`).join('')}${Object.entries(MANUAL).filter(([v]) => !mine.includes(v)).map(([v, n]) => `<option value="${v}" ${ed?.plat === v || (v === 'cinema' && ed?.plat === 'Cinema') ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <div class="cols" id="epf" ${mt === 'tv' && !ed?.ep ? '' : 'hidden'}><label>Season<input type="number" name="se" min="1" value="${ed?.se || 1}"></label><label>Episodes watched<input type="number" name="n" min="1" value="${ed?.n || 1}"></label></div>
    ${btns(ed ? 'Save' : 'Log it')}`, f => {
      const kk = key || pick?.k; if (!kk) { $('#lq').setCustomValidity('Pick a title from the list'); $('#lq').reportValidity(); return false; }
      const e = {k: kk, date: f.get('date') || TODAY, plat: f.get('plat') || '', src: ed?.src || 'manual', at: ed?.at || Date.now()};
      if (kk.startsWith('tv:')) { if (ed?.ep) { e.se = ed.se; e.ep = ed.ep; } else { e.se = +f.get('se') || 1; e.n = Math.max(1, +f.get('n') || 1); } }
      if (ed) { Object.keys(ed).forEach(x => delete ed[x]); Object.assign(ed, e); } else { S.hist.push(e); S.watch = S.watch.filter(w => w !== kk); }
      save(); ensureMeta(kk).then(() => { save(); rerender(); }); rerender();
      toast(ed ? 'Entry updated' : `Logged ${metaOf(kk)?.t || ''}`, ed ? null : () => { S.hist = S.hist.filter(h => h !== e); save(); rerender(); });
    });
  const lq = $('#lq'); if (lq) { suggest(lq, r => { pick = item(r); lq.setCustomValidity(''); $('#epf').hidden = pick.mt !== 'tv'; }); lq.addEventListener('input', () => { pick = null; lq.setCustomValidity(''); }); }
}
function reviewDlg(k) {
  const m = metaOf(k), r = S.myrev[k] || {s: S.rate[k] || 4, txt: ''};
  openDlg(`<h3 style="margin:0">Review ${esc(m?.t || '')}</h3>
    <label>Stars<select name="s">${[5,4,3,2,1].map(n => `<option value="${n}" ${n === r.s ? 'selected' : ''}>${'★'.repeat(n)} ${n}</option>`).join('')}</select></label>
    <label>Your review<textarea name="txt" maxlength="3000" required placeholder="What stayed with you?">${esc(r.txt)}</textarea></label>
    <div class="row" style="justify-content:space-between">${S.myrev[k] ? '<button value="del" class="ghost" id="rdel" formnovalidate>Delete review</button>' : '<span></span>'}<span class="row"><button value="cancel" class="ghost" formnovalidate>Cancel</button><button value="ok" class="pri">Save</button></span></div>`, f => {
      const txt = String(f.get('txt')).trim(); if (!txt) return false;
      S.myrev[k] = {s: +f.get('s'), txt, at: Date.now()}; S.rate[k] = +f.get('s'); save(); ensureMeta(k).then(save); rerender(); toast('Review saved');
    });
  const d = $('#rdel'); if (d) d.onclick = e => { e.preventDefault(); const old = S.myrev[k]; delete S.myrev[k]; save(); dlg.close(); rerender(); toast('Review deleted', () => { S.myrev[k] = old; save(); rerender(); }); };
}

/* ---------- actions ---------- */
function toggle(arr, v) { const i = arr.indexOf(v); if (i >= 0) arr.splice(i, 1); else arr.push(v); return i < 0; }
document.addEventListener('click', e => {
  const el = e.target.closest('[data-a]');
  if (!e.target.closest('#notes,#bell')) $('#notes').hidden = true;
  if (!el) return;
  const a = el.dataset.a, k = el.dataset.k, v = el.dataset.v;
  if (a === 'ep') return;
  e.preventDefault(); e.stopPropagation();
  switch (a) {
    case 'watch': { const on = toggle(S.watch, k); save(); if (on) ensureMeta(k).then(() => { save(); refreshNotes(); }); rerender(); toast(on ? 'Added to my list' : 'Removed from my list', () => { toggle(S.watch, k); save(); rerender(); }); break; }
    case 'log': logDlg(k); break;
    case 'quick': logDlg(null); break;
    case 'rate': { if (S.rate[k] === +v) delete S.rate[k]; else S.rate[k] = +v; if (S.rate[k] && !S.hist.some(h => h.k === k)) S.hist.push({k, date: TODAY, plat: '', src: 'manual', at: Date.now(), ...(k.startsWith('tv') ? {se: 1, n: 1} : {})}); save(); ensureMeta(k).then(save); $$(`[data-a=rate][data-k="${k}"]`).forEach(b => b.classList.toggle('on', +b.dataset.v <= (S.rate[k] || 0))); toast(S.rate[k] ? `Rated ${S.rate[k]} of 5` : 'Rating removed'); break; }
    case 'fp': { const id = +v, on = toggle(S.fp, id); save(); el.textContent = on ? '✓ Following' : 'Follow for release updates'; el.className = on ? 'on-btn' : 'pri'; refreshNotes(); toast(on ? `Following ${S.pn[id]?.n || ''}` : 'Unfollowed'); break; }
    case 'fg': { const id = +v, on = toggle(S.fg, id); save(); el.textContent = on ? '✓ Following' : 'Follow this franchise'; el.className = on ? 'on-btn' : 'pri'; refreshNotes(); toast(on ? `Following ${S.cn[id]?.n || 'this franchise'}` : 'Unfollowed'); break; }
    case 'hero': heroGo(+v); break;
    case 'trailer': trailer(k); break;
    case 'scroll': { const t = el.parentElement.querySelector('.track'); t.scrollBy({left: +v * t.clientWidth * .85, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'}); break; }
    case 'lt': LT = v; render(true); break;
    case 'season': openSeason(k, +v, el); break;
    case 'seasonall': { const box = el.closest('.eps'), added = []; box.querySelectorAll('input[data-a=ep]:not(:checked):not(:disabled)').forEach(c => { c.checked = true; const h = {k, date: TODAY, se: +c.dataset.se, ep: +c.dataset.ep, src: 'manual', plat: '', at: Date.now() + added.length}; S.hist.push(h); added.push(h); }); save(); ensureMeta(k).then(save); const sc = $('#sc-' + v); if (sc) sc.textContent = seasonCount(k, +v) + '/' + sc.textContent.split('/')[1]; toast(`Marked ${added.length} episodes watched`, () => { S.hist = S.hist.filter(h => !added.includes(h)); save(); render(true); }); break; }
    case 'conn': { const p = PROVS.find(x => x.provider_id === +v) || (MANUAL[v] && {provider_name: MANUAL[v]}); if (S.conn[v]) delete S.conn[v]; else S.conn[v] = {at: TODAY, n: p?.provider_name || v}; save(); drawPlatforms(); toast(S.conn[v] ? `${p?.provider_name} added to your services` : `${p?.provider_name} removed`); break; }
    case 'import': importDlg(v); break;
    case 'delh': { const h = S.hist.find(x => x.at === +v); S.hist = S.hist.filter(x => x !== h); save(); render(true); toast('Entry deleted', () => { S.hist.push(h); save(); render(true); }); break; }
    case 'edith': logDlg(null, +v); break;
    case 'review': reviewDlg(k); break;
    case 'more': el.parentElement.classList.add('open'); el.remove(); break;
    case 'feedretry': feedMore(); break;
    case 'undo': if (undoFn) { undoFn(); undoFn = null; } $('#toast').classList.remove('show'); break;
    case 'clearcache': mem.clear(); pruneCache(true); toast('Cached data cleared'); break;
    case 'export': { const txt = JSON.stringify(S); navigator.clipboard?.writeText(txt).then(() => toast('Backup copied to your clipboard'), () => openDlg(`<h3 style="margin:0">Your backup</h3><textarea readonly>${esc(txt)}</textarea>${btns('Done')}`, () => {})); break; }
    case 'restore': openDlg(`<h3 style="margin:0">Restore a backup</h3><label>Paste the backup text<textarea id="rst"></textarea></label><p class="small muted" id="rsto" style="margin:0"></p>${btns('Restore')}`, () => { restore($('#rst').value); return false; }); break;
    case 'signout': signOut(); break;
    case 'pwreset': openDlg(`<h3 style="margin:0">Change your password</h3><label>New password<input type="password" name="pw" minlength="6" autocomplete="new-password" required></label><p class="err small" id="pwo" style="margin:0"></p>${btns('Change password')}`, f => { const pw = String(f.get('pw') || ''); if (pw.length < 6) { $('#pwo').textContent = AUTHMSG.WEAK_PASSWORD; return false; } token().then(t => sbAuth('user', {password: pw}, 'PUT', t)).then(() => { dlg.close(); toast('Password changed'); }, err => { const o = $('#pwo'); if (o) o.textContent = AUTHMSG[err.message] || 'Could not change the password (' + err.message + ').'; }); return false; }); break;
    case 'delacct': openDlg(`<h3 style="margin:0">Delete your account?</h3><p style="margin:0">This permanently deletes your CineTrack account and everything in it: list, history, ratings, reviews and follows. Copy a backup first if you might want them later.</p><label>Your password<input type="password" name="pw" autocomplete="current-password" required></label><p class="err small" id="delo" style="margin:0"></p>${btns('Delete forever')}`, f => { delAccount(String(f.get('pw') || '')); return false; }); break;
    case 'reset': openDlg(`<h3 style="margin:0">Clear everything?</h3><p style="margin:0">This removes your list, history, ratings, reviews, follows and services${FB ? ' from your account' : ' from this browser'}.</p>${btns('Clear')}`, () => { const old = S; S = blank(); save(); render(true); bell(); toast('Library cleared', () => { S = old; save(); render(true); }); }); break;
  }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.a === 'ep') { const k = t.dataset.k, se = +t.dataset.se, ep = +t.dataset.ep; if (t.checked) S.hist.push({k, date: TODAY, se, ep, src: 'manual', plat: '', at: Date.now()}); else S.hist = S.hist.filter(h => !(h.k === k && h.se === se && h.ep === ep)); save(); ensureMeta(k).then(save); const sc = $('#sc-' + se); if (sc) sc.textContent = seasonCount(k, se) + '/' + sc.textContent.split('/')[1]; return; }
  const map = {'f-mt': 'mt', 'f-c': 'c', 'f-g': 'g', 'f-dec': 'dec', 'f-sort': 'sort', 'f-prov': 'prov'};
  if (map[t.id]) { DF[map[t.id]] = t.value; if (t.id === 'f-mt') DF.g = ''; if (location.hash !== '#discover') location.hash = 'discover'; else render(true); }
});
document.addEventListener('submit', e => {
  if (e.target.id !== 'pf') return; e.preventDefault();
  const lang = $('#plang').value, reg = $('#preg').value, changed = lang !== S.set.lang || reg !== S.set.region;
  S.prof.name = $('#pname').value.trim(); S.prof.bio = $('#pbio').value.trim(); S.set.lang = lang; S.set.region = reg;
  save(); bell(); toast('Saved');
  if (changed) { mem.clear(); PROVS = []; HERO = []; loadGenres().catch(() => {}); }
  render(true);
});
$('#bell').addEventListener('click', openNotes);
let sT = 0;
$('#q').addEventListener('input', () => { clearTimeout(sT); const q = $('#q').value.trim(); sT = setTimeout(() => { if (q.length >= 2) location.hash = 'search/' + encodeURIComponent(q); }, 450); });
$('#sf').addEventListener('submit', e => { e.preventDefault(); const q = $('#q').value.trim(); if (q) location.hash = 'search/' + encodeURIComponent(q); });

/* ---------- backups, including ones from the earlier CineTrack ---------- */
async function restore(txt) {
  const out = $('#rsto'); let d;
  try { d = JSON.parse(txt); } catch (e) { out.textContent = 'That is not a CineTrack backup.'; return; }
  if (!d || !Array.isArray(d.hist)) { out.textContent = 'That is not a CineTrack backup.'; return; }
  const old = S;
  if (d.v === 2) S = Object.assign(blank(), d);
  else { out.textContent = 'Converting your earlier CineTrack data…'; S = await migrateV1(d, m => { out.textContent = m; }); }
  save(); dlg.close(); render(true); refreshNotes(); fillMeta(); toast('Backup restored', () => { S = old; save(); render(true); });
}
async function migrateV1(d, say) {
  const L = Object.fromEntries((window.CATALOG || []).map(t => [t.id, t])), map = {};
  const ids = [...new Set([...(d.watch || []), ...(d.hist || []).map(h => h.id), ...Object.keys(d.rate || {}), ...Object.keys(d.myrev || {})])];
  let n = 0;
  for (const id of ids) { const t = L[id]; n++; if (say) say(`Matching ${n} of ${ids.length} titles…`); if (!t) continue;
    try { const mt = t.k === 's' ? 'tv' : 'movie'; const j = await tm('/search/' + mt, mt === 'tv' ? {query: t.t, first_air_date_year: t.y} : {query: t.t, year: t.y}, 72 * H); let r = (j.results || [])[0]; if (!r && t.ar) r = ((await tm('/search/' + mt, {query: t.ar}, 72 * H)).results || [])[0]; if (r) map[id] = item(r, mt).k; } catch (e) {} }
  const N = blank();
  N.watch = (d.watch || []).map(i => map[i]).filter(Boolean);
  N.hist = (d.hist || []).filter(h => map[h.id]).map(h => ({k: map[h.id], date: h.date, plat: '', src: h.src || 'manual', at: h.at || Date.now(), ...(h.se ? {se: h.se, n: h.n || 1} : {})}));
  for (const [i, v] of Object.entries(d.rate || {})) if (map[i]) N.rate[map[i]] = v;
  for (const [i, v] of Object.entries(d.myrev || {})) if (map[i]) N.myrev[map[i]] = {s: v.s, txt: v.txt, at: v.at};
  N.prof.bio = d.prof?.bio || '';
  for (const ps of (d.fp || [])) { try { const j = await tm('/search/person', {query: ps.replace(/-/g, ' ')}, 72 * H); const p = (j.results || [])[0]; if (p) { N.fp.push(p.id); N.pn[p.id] = {n: p.name, p: p.profile_path || ''}; } } catch (e) {} }
  S = N;
  const ks = [...new Set([...N.watch, ...N.hist.map(h => h.k)])];
  for (let i = 0; i < ks.length; i += 6) { if (say) say(`Saving details ${Math.min(i + 6, ks.length)} of ${ks.length}…`); await Promise.all(ks.slice(i, i + 6).map(ensureMeta)); }
  return S;
}

/* ---------- start ---------- */
(async () => {
  if (!CFG.tmdbToken) { $('#view').innerHTML = `<div class="page">${empty('CineTrack needs a TMDB API Read Access Token. Add it to config.js and reload.')}</div>`; return; }
  try { await loadGenres(); } catch (e) {}
  if (!SB) { boot(); return; }
  // coming back from a password-reset email: the link signs the person in
  const hp = new URLSearchParams(location.hash.slice(1));
  if (hp.get('access_token') || hp.get('error_description')) {
    history.replaceState(null, '', location.pathname + location.search);
    if (hp.get('error_description')) { drawLogin('in', 'That link has expired or was already used. Ask for a new one below.'); return; }
    try {
      const u = await sbAuth('user', null, 'GET', hp.get('access_token'));
      setAuth({user: u, access_token: hp.get('access_token'), refresh_token: hp.get('refresh_token'), expires_in: hp.get('expires_in')});
      if (hp.get('type') === 'recovery') setTimeout(() => $('[data-a=pwreset]') ? $('[data-a=pwreset]').click() : (location.hash = 'profile', setTimeout(() => $('[data-a=pwreset]')?.click(), 600)), 900);
    } catch (e) { drawLogin('in', 'That link has expired or was already used. Ask for a new one below.'); return; }
  }
  if (AUTH) startSession(null); else drawLogin();
})();
// titles added from a backup or another device may arrive without saved details
async function fillMeta() {
  const miss = [...new Set([...S.watch, ...S.hist.map(h => h.k), ...Object.keys(S.rate)])].filter(k => !S.meta[k]);
  if (!miss.length) return;
  await Promise.all(miss.map(k => ensureMeta(k).catch(() => {})));
  const [r] = route(); if (['library', 'stats', 'home', 'releases', 'profile'].includes(r)) render(true);
}
async function boot() {
  if (S.legacy) { const lg = S.legacy; delete S.legacy; try { S = await migrateV1(lg); save(); } catch (e) {} }
  render();
  refreshNotes();
  fillMeta();
  loadProviders().catch(() => {});
  // keep saved details fresh (release dates, next episodes) for titles on your list
  Object.entries(S.meta).filter(([, m]) => !m.full || m.d > TODAY || m.nx).slice(0, 12).forEach(([k]) => { const [mt, id] = k.split(':'); details(mt, id).then(d => { S.meta[k] = metaFrom(d, mt); save(); }).catch(() => {}); });
}
}
