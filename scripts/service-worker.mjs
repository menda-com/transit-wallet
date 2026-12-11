import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'

const index = await readFile('dist/index.html', 'utf8')
const built = await readdir('dist/assets')
const fonts = await readdir('dist/fonts')
const shell = [
  './index.html',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  ...built.filter(name => /\.(?:css|js)$/.test(name) && !/^(?:worker|tesseract|pdf[.-]|jbig2|openjpeg|quickjs)/i.test(name)).map(name => './assets/' + name),
  ...built.filter(name => name.endsWith('.svg')).map(name => './assets/' + name),
  ...fonts.map(name => './fonts/' + name),
]
const revision = createHash('sha256')
  .update(index)
  .update(built.join('\n'))
  .update(await readFile(new URL(import.meta.url)))
for (const path of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', ...fonts.map(name => 'fonts/' + name)]) {
  revision.update(await readFile('dist/' + path))
}
const version = revision.digest('hex').slice(0, 14)
const script = `
const cacheName = ${JSON.stringify('transit-wallet-' + version)}
const shell = ${JSON.stringify(shell)}
const local = path => new URL(path, self.registration.scope).href

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell.map(local))))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter(name => name.startsWith('transit-wallet-') && name !== cacheName).map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (
      await (await caches.open(cacheName)).match(local('./index.html'))
    ) || Response.error()))
    return
  }

  const staticFile = ['manifest.webmanifest', 'icon-192.png', 'icon-512.png'].some(file => url.href === local(file))
  const staticPath = ['assets/', 'fonts/', 'ocr/'].some(prefix => url.href.startsWith(local(prefix)))
  if (!staticFile && !staticPath) return
  event.respondWith((async () => {
    const cache = await caches.open(cacheName)
    const saved = await cache.match(request, { ignoreVary: true })
    if (saved) return saved
    const response = await fetch(request)
    if (response.ok && response.status === 200) await cache.put(request, response.clone())
    return response
  })())
})
`
await writeFile('dist/sw.js', script)
