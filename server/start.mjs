import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { createWalletApi } from './api.mjs'

const root = resolve('dist')
try { await stat(resolve(root, 'index.html')) }
catch { console.error('先に npm run build を実行してください。'); process.exit(1) }

const api = createWalletApi()
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
}
const port = Number(process.env.PORT || 3000)
const host = process.env.HOST || '0.0.0.0'
createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'same-origin')
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname)
    if (path.startsWith('/api/')) return await api(req, res)
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end()
    const file = resolve(root, '.' + (path === '/' ? '/index.html' : path))
    if (!file.startsWith(root + sep)) return res.writeHead(404).end()
    const entry = await stat(file)
    if (!entry.isFile()) return res.writeHead(404).end()
    res.writeHead(200, {
      'Content-Type': types[extname(file)] || 'application/octet-stream',
      'Content-Length': entry.size,
      'Cache-Control': /[/\\]assets[/\\]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
    if (req.method === 'HEAD') return res.end()
    createReadStream(file).on('error', () => res.destroy()).pipe(res)
  } catch {
    if (!res.headersSent) res.writeHead(404)
    res.end()
  }
}).listen(port, host, () => console.log(`Transit Wallet: port ${port}`))
