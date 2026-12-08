/* أسرار — Service Worker: يخزّن الواجهة والمكتبات ليعمل التطبيق بدون إنترنت */
const VERSION = "asrar-v1";
const SHELL_CACHE = "asrar-shell-" + VERSION;
const RUNTIME_CACHE = "asrar-runtime-" + VERSION;

// لا نتدخل في الإعلانات ولا في طلبات قاعدة البيانات (تحتاج الشبكة دائماً)
const SKIP_HOSTS = [
  "bancadeltempoidea.org",
  "firestore.googleapis.com",
  "firebasestorage.googleapis.com",
  "identitytoolkit.googleapis.com",
  "securetoken.googleapis.com"
];
const CACHEABLE_CROSS = ["cdn.tailwindcss.com", "fonts.googleapis.com", "fonts.gstatic.com", "www.gstatic.com"];

const PRECACHE_CROSS = [
  "https://cdn.tailwindcss.com",
  "https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800;900&family=Fira+Code:wght@400;500&display=swap",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js"
];

// يجلب الرابط ويخزنه، ثم يتتبع الملفات التي يعتمد عليها (وحدات Firebase والخطوط)
async function cacheUrl(cache, url, seen) {
  if (seen.has(url)) return;
  seen.add(url);
  let res;
  try { res = await fetch(url); }
  catch (_) { try { res = await fetch(url, { mode: "no-cors" }); } catch (_e) { return; } }
  if (!res || !(res.ok || res.type === "opaque")) return;
  await cache.put(url, res.clone());
  if (res.type === "opaque") return;

  const ct = res.headers.get("content-type") || "";
  try {
    if (/javascript/.test(ct)) {
      const text = await res.clone().text();
      const re = /(?:from|import)\s*\(?\s*["']([^"']+?)["']/g;
      let m;
      while ((m = re.exec(text))) {
        const spec = m[1];
        if (!(spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("https://"))) continue;
        const abs = new URL(spec, url).href;
        if (new URL(abs).hostname === "www.gstatic.com") await cacheUrl(cache, abs, seen);
      }
    } else if (/css/.test(ct)) {
      const text = await res.clone().text();
      const re = /url\(["']?(https:[^"')]+)["']?\)/g;
      let m;
      while ((m = re.exec(text))) await cacheUrl(cache, m[1], seen);
    }
  } catch (_) { /* تجاهل */ }
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    await Promise.all(["./", "./index.html"].map(u => shell.add(u).catch(() => {})));
    const rt = await caches.open(RUNTIME_CACHE);
    const seen = new Set();
    await Promise.all(PRECACHE_CROSS.map(u => cacheUrl(rt, u, seen)));
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== SHELL_CACHE && k !== RUNTIME_CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function navigateHandler(req) {
  const cache = await caches.open(SHELL_CACHE);
  const net = fetch(req).then((res) => {
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  });
  const cached = (await cache.match(req, { ignoreSearch: true })) ||
                 (await cache.match("./index.html")) ||
                 (await cache.match("./"));
  try {
    // الشبكة أولاً (4 ثوانٍ) ثم النسخة المخزنة لو الإنترنت ضعيف أو مقطوع
    return await Promise.race([net, new Promise((_, rej) => setTimeout(rej, 4000))]);
  } catch (_) {
    if (cached) return cached;
    return net.catch(() => Response.error());
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(req, { ignoreVary: true });
  const net = fetch(req).then((res) => {
    if (res && (res.ok || res.type === "opaque")) cache.put(req, res.clone());
    return res;
  }).catch(() => null);
  return cached || (await net) || Response.error();
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  if (SKIP_HOSTS.some(h => url.hostname === h || url.hostname.endsWith("." + h))) return;

  if (req.mode === "navigate") {
    event.respondWith(navigateHandler(req));
    return;
  }
  if (url.origin === self.location.origin || CACHEABLE_CROSS.includes(url.hostname)) {
    event.respondWith(staleWhileRevalidate(req));
  }
});
