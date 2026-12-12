'use strict';

/* =========================================================
   Service worker — يخلي الموقع يفتح كتطبيق وحتى لو الإنترنت ضعيف.
   - ملفات الموقع: من الشبكة أولاً (عشان التحديثات توصل فوراً)، والنسخة المحفوظة عند انقطاع الاتصال
   - الخطوط والمكتبات والأيقونات: من النسخة المحفوظة أولاً (ما تتغير)
   - طلبات Supabase (نطاق آخر) لا تمر من هنا
   غيّر CACHE عند تغيير قائمة SHELL.
   ========================================================= */

const CACHE = 'calories-v2';
const SHELL = [
  './',
  'index.html',
  'styles.css?v=2',
  'config.js?v=2',
  'db.js?v=2',
  'app.js?v=2',
  'manifest.webmanifest',
  'icons/icon-192.png',
];
const STATIC = /\/(fonts|vendor|icons)\//;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function cacheFirst(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
  return res;
}

async function networkFirst(req) {
  try {
    const res = await fetch(req);
    if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
    return res;
  } catch (e) {
    const hit = await caches.match(req, { ignoreSearch: true })
      || (req.mode === 'navigate' && await caches.match('./'));
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(STATIC.test(url.pathname) ? cacheFirst(req) : networkFirst(req));
});
