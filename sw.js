/* 開発者用ゲームランド：g/ の下のファイルを、d/ の暗号文から1つずつ解いて渡す */
const VERSION = "5";
const VERIFY = "dd03625968654151081624bd5155c4a510f4099e787322a228fa97059314c94e";                                // いまの合言葉の鍵のしるし（build.py が埋める）
const SCOPE = new URL("./", self.location).pathname;      // 例: /kaihatsu_land/
const G = SCOPE + "g/";
let keys = null;
let why = "";                                             // 鍵を読めなかったわけ（入口に知らせる）

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("message", e => {
  if (e.data === "forget") { keys = null; return; }
  // 入口から鍵を手わたされた：いまの合言葉のものなら覚え、しまっておく
  if (e.data && e.data.type === "keys") e.waitUntil((async () => {
    let r = "ok";
    try {
      const k = await fromRaw(e.data.raw);
      if (await sigOf(k) === VERIFY) {
        keys = k;
        await idbDo("readwrite", s => s.put({v: 2, raw: e.data.raw}, "keys")).catch(err => { why = "swput-" + err.name; });
      } else r = "bad";
    } catch (err) { r = "err-" + err.name; }
    if (e.ports[0]) e.ports[0].postMessage(r);
  })());
});
const sigOf = async k => hex(await crypto.subtle.sign("HMAC", k.mac, new TextEncoder().encode("kaihatsu-game-land")));
// 鍵は「ただの数字の並び」でしまい、使うときに作る（iPhone の Safari は、鍵の形のまま中の仕組みへ渡せないことがある）
async function fromRaw(raw) {
  const b = new Uint8Array(raw);
  return {enc: await crypto.subtle.importKey("raw", b.slice(0, 32), "AES-CBC", false, ["decrypt"]),
          mac: await crypto.subtle.importKey("raw", b.slice(32), {name: "HMAC", hash: "SHA-256"}, false, ["sign"])};
}

function idb() {
  return new Promise((ok, ng) => {
    const r = indexedDB.open("kaihatsu_land", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("k");
    r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error);
  });
}
async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((ok, ng) => {
    const q = fn(db.transaction("k", mode).objectStore("k"));
    q.onsuccess = () => ok(q.result); q.onerror = () => ng(q.error);
  });
}
// 鍵を読む。前の合言葉の鍵が残っていたら消して "stale" を返す（合言葉を変えると、ファイルの名前も全部変わるため）
async function loadKeys() {
  if (keys) return keys;
  let k = null;
  for (let i = 0; i < 4 && !k; i++) {               // 入った直後は、しまい終わるのを少し待つ
    if (i) await new Promise(r => setTimeout(r, 300));
    if (keys) return keys;
    k = await idbDo("readonly", s => s.get("keys")).catch(err => { why = "idb-" + err.name; return null; });
  }
  if (!k) return null;
  if (!k.raw) { await idbDo("readwrite", s => s.delete("keys")).catch(() => {}); return "stale"; }   // 前の形でしまった鍵
  k = await fromRaw(k.raw);
  const sig = await sigOf(k);
  if (sig !== VERIFY) { await idbDo("readwrite", s => s.delete("keys")).catch(() => {}); return "stale"; }
  return (keys = k);
}

const TYPES = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", json: "application/json; charset=utf-8",
  tsv: "text/tab-separated-values; charset=utf-8", txt: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  ico: "image/x-icon", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", mp4: "video/mp4",
  webm: "video/webm", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", wasm: "application/wasm",
  xml: "application/xml"
};
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");

function toGate(req, why) {
  if (req.mode === "navigate") return Response.redirect(SCOPE + (why ? "?" + why : ""), 302);
  return new Response("locked", {status: 403});
}

async function serve(req) {
  const url = new URL(req.url);
  let path = decodeURIComponent(url.pathname.slice(G.length)).normalize("NFC");
  if (path === "" || path.endsWith("/")) path += "index.html";
  const k = await loadKeys();
  if (!k) return toGate(req, "nokey" + (why ? "&e=" + encodeURIComponent(why) : ""));
  if (k === "stale") return toGate(req, "reset");

  const id = hex(await crypto.subtle.sign("HMAC", k.mac, new TextEncoder().encode("p:" + path))).slice(0, 40);
  let res = await fetch(SCOPE + "d/" + id + ".bin");
  // GitHub Pages は、たくさん同時に取ると ときどき一時的な失敗を返す。少し待って2回まで取りなおす
  for (let i = 0; i < 2 && !res.ok && res.status !== 404; i++) {
    await new Promise(r => setTimeout(r, 400 * (i + 1)));
    res = await fetch(SCOPE + "d/" + id + ".bin");
  }
  if (res.status === 404) {
    // フォルダの名前だけ（末尾の / なし）なら / をつけて開きなおす（相対パスがずれないように）
    if (!/\.[A-Za-z0-9]+$/.test(path) && req.mode === "navigate") return Response.redirect(url.pathname + "/" + url.search, 301);
    return new Response("not found: " + path, {status: 404, headers: {"Content-Type": "text/plain; charset=utf-8"}});
  }
  if (!res.ok) return new Response("error " + res.status, {status: 502});
  const buf = await res.arrayBuffer();
  let body;
  try {
    body = await crypto.subtle.decrypt({name: "AES-CBC", iv: buf.slice(0, 16)}, k.enc, buf.slice(16));
  } catch (_) {
    keys = null;                      // パスワードが変わった（古い鍵）→ 入口へ
    return toGate(req, "reset");
  }
  const ext = (path.match(/\.([A-Za-z0-9]+)$/) || [, ""])[1].toLowerCase();
  const headers = {"Content-Type": TYPES[ext] || "application/octet-stream", "Accept-Ranges": "bytes",
                   "Cache-Control": "no-store", "X-Robots-Tag": "noindex"};
  // 音や動画は Range（部分読み）で求められる（Safari）
  const range = req.headers.get("Range");
  const m = range && range.match(/bytes=(\d*)-(\d*)/);
  if (m) {
    const size = body.byteLength;
    let start = m[1] === "" ? Math.max(0, size - Number(m[2])) : Number(m[1]);
    let end = m[1] !== "" && m[2] !== "" ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size) return new Response(null, {status: 416, headers: {"Content-Range": "bytes */" + size}});
    return new Response(body.slice(start, end + 1), {status: 206, headers: Object.assign(headers, {
      "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1)})});
  }
  return new Response(body, {status: 200, headers});
}

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(G) || e.request.method !== "GET") return;
  e.respondWith(serve(e.request).catch(err => new Response("error: " + err, {status: 500})));
});
