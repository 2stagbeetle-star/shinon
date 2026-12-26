/* The page uses network first. Prepare room pictures on install, then cache other
   pictures, voices and films on first use. A voice or a film is fetched whole once. What has
   arrived is handed on at once, so it plays while the rest is still coming, and every piece asked
   for (Range) is cut from that one download. The whole file is kept when it is complete. */
const PAGE = 'shinon-page-v5.19.3';
const ASSETS = 'shinon-assets-1';   /* bump when a picture, a voice or a film changes under the same name */
const scope = self.registration.scope;
const isGamePage = url => url.origin + url.pathname === scope || url.origin + url.pathname === scope + 'index.html';
const isHTML = r => r.status === 200 && /^text\/html(?:\s*;|$)/i.test(r.headers.get('Content-Type') || '')
  && (!r.url || isGamePage(new URL(r.url)));
const CORE = ['./', 'index.html', 'manifest.webmanifest', 'offline-assets.json', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'favicon-32.png'];
const BACKGROUNDS = [
  'portrait/title', 'portrait/syn_road', 'portrait/hall', 'portrait/memory', 'portrait/cellar', 'portrait/dawn',
  'title2', 'syn_school', 'syn_posters', 'syn_desk', 'syn_forest', 'syn_road',
  'gate_open', 'gate_in', 'entrance_before', 'stairs_map',
  'library', 'principal', 'music', 'pool', 'entrance', 'hall1w', 'hall1e', 'staff',
  'nurse', 'janitor', 'lab', 'cell', 'stairs', 'hall2', 'class23', 'science',
  'broadcast', 'toilet', 'walkway', 'gym', 'storage', 'behind', 'roof'
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const core = await caches.open(PAGE);
    await core.addAll(CORE);
    for (const key of ['./', 'index.html']) {
      if (!isHTML(await core.match(key))) throw new Error('Expected a game page at ' + key);
    }
    // A missing photo must not prevent offline startup. The page can draw a stand-in.
    await Promise.allSettled(BACKGROUNDS.map(name =>
      picture(new Request(new URL('img/' + name + '.jpg', self.registration.scope)))));
    await self.skipWaiting();
  })());
});
// Only these older takes and the unversioned story films were replaced.
// Preserve unchanged recordings, pictures, unlock clips and other apps' entries.
const replacedVoices = new Set([
  'o8xva0','13lcl5c','fsapel','1bi6oef','1bn9kk2','npievq','1w566b3','8dbxqr','1mwiqjy',
  '19x7wuy','aqdo4j','6hw7do','16n1y0','1dj4li2','y24d7h','zw7cx7','jsqub4','1wkxl0h',
  'w2zr0d','12375ls','vwtbg8','ebitka','1vhj0ib','p0uzt6','wkuwgu'
]);
async function pruneLegacyMedia() {
  const c = await caches.open(ASSETS);
  const obsolete = (req) => {
    if (!req.url.startsWith(scope)) return false;
    const path = req.url.slice(scope.length);
    const voice = /^voice\/(\w+)\.mp3$/.exec(path);
    return voice ? replacedVoices.has(voice[1]) : /^mv\/v\d{2}\w*\.(mp4|webm)$/.test(path);
  };
  await Promise.all((await c.keys()).filter(obsolete).map(req => c.delete(req)));
}
self.addEventListener('activate', (e) => {
  // Cache Storage is shared with other apps on this origin.
  const obsolete = (key) => key !== PAGE && key !== ASSETS && /^shinon-(?:page-v\d+(?:\.\d+)*|assets-\d+)$/.test(key);
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.allSettled([pruneLegacyMedia(), ...keys.filter(obsolete).map(k => caches.delete(k))]);
    await self.clients.claim();
  })());
});

async function page(req) {
  try {
    const r = await fetch(req);
    if (isHTML(r)) await caches.open(PAGE).then(c => c.put('index.html', r.clone())).catch(() => {});
    return r;
  } catch (e) {
    const c = await caches.open(PAGE);
    return (await c.match('index.html')) || (await c.match('./')) || Response.error();
  }
}
async function kept(url) {
  if (CORE.some((path) => new URL(path, self.registration.scope).href === url)) {
    const hit = await (await caches.open(PAGE)).match(url);
    if (hit) return hit;
  }
  return (await caches.open(ASSETS)).match(url);
}
// False when there is no room for it. Never hold up the game for that.
const keep = (url, r) => caches.open(ASSETS).then(c => c.put(url, r)).then(() => true, () => false);
async function picture(req, e) {
  const hit = await kept(req.url);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.status === 200) {
    const saved = keep(req.url, r.clone());
    if (e) e.waitUntil(saved); else await saved; // Installing waits until its pictures are kept.
  }
  return r;
}

/* ---------- voices and films ---------- */
const downloads = new Map(), held = [];
function download(url) {
  if (!downloads.has(url)) downloads.set(url, begin(url).catch(e => { downloads.delete(url); throw e; }));
  return downloads.get(url);
}
// Ready as soon as the size is known. `got` bytes are there so far, and the rest follows.
async function begin(url) {
  const reply = await fetch(url), d = { reply, got: 0, waiting: [] };
  if (reply.status !== 200) { downloads.delete(url); return d; }
  // The length of a compressed reply is not the length of the file. Then wait for all of it.
  const size = reply.headers.has('Content-Encoding') ? 0 : Number(reply.headers.get('Content-Length'));
  d.bytes = size ? new Uint8Array(size) : new Uint8Array(await reply.arrayBuffer());
  if (!size) d.got = d.bytes.length;
  d.finished = (size ? receive(d) : Promise.resolve())
    .then(() => keep(url, new Response(d.bytes, { headers: reply.headers })))
    .then(saved => {
      if (saved) { downloads.delete(url); return; }
      // No room to keep it. Hold the last two, or each later piece would fetch the whole file again.
      held.push(url);
      if (held.length > 2) downloads.delete(held.shift());
    }, () => { downloads.delete(url); });
  return d;
}
async function receive(d) {
  const reader = d.reply.body.getReader();
  const wake = () => d.waiting.splice(0).forEach(go => go());
  try {
    for (let part; !(part = await reader.read()).done; wake()) {
      d.bytes.set(part.value, d.got);
      d.got += part.value.length;
    }
    if (d.got < d.bytes.length) throw new TypeError('The file broke off');
  } catch (error) { d.error = error; wake(); throw error; }
}
// The bytes from one position to another, each part as soon as it is there.
function piece(d, from, to) {
  if (d.got > to) return d.bytes.slice(from, to + 1);
  return new ReadableStream({ async pull(out) {
    while (d.got <= from && !d.error) await new Promise(go => d.waiting.push(go));
    if (d.got <= from) { out.error(d.error); return; }
    const end = Math.min(d.got, to + 1);
    out.enqueue(d.bytes.slice(from, end));
    from = end;
    if (from > to) out.close();
  } });
}
async function media(req, e) {
  const range = req.headers.get('range');
  const m = /^bytes=(\d*)-(\d*)$/i.exec((range || 'bytes=0-').trim());
  if (!m || (!m[1] && !m[2])) return fetch(req);
  const hit = await kept(req.url);
  if (hit && !range) return hit;
  let size, type, cut;
  if (hit) {
    const blob = await hit.blob();
    size = blob.size; type = hit.headers.get('Content-Type');
    cut = (from, to) => blob.slice(from, to + 1);
  } else {
    const d = await download(req.url);
    if (!d.bytes) return d.reply.clone();
    e.waitUntil(d.finished);
    size = d.bytes.length; type = d.reply.headers.get('Content-Type');
    cut = (from, to) => piece(d, from, to);
  }
  const headers = { 'Content-Type': type || 'application/octet-stream', 'Accept-Ranges': 'bytes' };
  if (!range) return new Response(cut(0, size - 1), { headers: { ...headers, 'Content-Length': String(size) } });
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  return new Response(cut(start, end), { status: 206, statusText: 'Partial Content', headers: { ...headers,
    'Content-Range': 'bytes ' + start + '-' + end + '/' + size, 'Content-Length': String(end - start + 1) } });
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (!url.href.startsWith(scope)) return;
  // Bulk saves verify the complete response and await their own cache write.
  if (req.headers.get('X-Shinon-Offline') === 'save') return;
  if (isGamePage(url)) { e.respondWith(page(req)); return; }
  if (/\/(mv|voice)\//.test(url.pathname)) e.respondWith(media(req, e));
  else if (url.href === scope + 'offline-assets.json' || /\/img\//.test(url.pathname) || /\.(png|jpg|webp|webmanifest)$/.test(url.pathname)) e.respondWith(picture(req, e));
});
