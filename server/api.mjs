import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'

const derive = promisify(scrypt)
const lifetime = 30 * 24 * 60 * 60 * 1000
const cookieName = 'transit_session'
const empty = JSON.stringify({ schemaVersion: 1, tickets: [], trips: [], assets: [] })
const limit = 96 * 1024 * 1024

class ApiError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const digest = value => createHash('sha256').update(value).digest()
const sessionHash = token => digest(token).toString('hex')

async function json(req, maxLength) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new ApiError(415, 'JSONを送信してください。')
  if (Number(req.headers['content-length']) > maxLength) throw new ApiError(413, '送信できるデータのサイズを超えています。')
  const parts = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maxLength) {
      req.resume()
      throw new ApiError(413, '送信できるデータのサイズを超えています。')
    }
    parts.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')) }
  catch { throw new ApiError(400, 'データを読み取れませんでした。') }
}

function allowedOrigin(req) {
  let origin
  try { origin = new URL(req.headers.origin) } catch { throw new ApiError(403, '操作を確認できませんでした。') }
  const configured = process.env.TRANSIT_ORIGIN
  const localhost = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  if ((configured ? origin.origin !== configured : origin.host !== req.headers.host)
      || (origin.protocol !== 'https:' && !(localhost && origin.protocol === 'http:'))) {
    throw new ApiError(403, 'この操作には同一オリジンのHTTPS接続が必要です。')
  }
  return origin.protocol === 'https:'
}

function cookie(token, secure, maxAge) {
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`
}

export function createWalletApi({ filename = process.env.TRANSIT_DB_PATH || 'data/wallet.sqlite', onRegistrationPhrase = code => {
  process.stdout.write(`登録用の合言葉: ${code}\n`)
} } = {}) {
  const dbPath = resolve(filename)
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 })
  closeSync(openSync(dbPath, 'a', 0o600))
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; BEGIN IMMEDIATE;')
  try {
    const hasTable = name => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
    const upgrade = !hasTable('wallet_accounts') && hasTable('account')
    db.exec(`
      CREATE TABLE IF NOT EXISTS wallet_accounts (
        id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, salt TEXT NOT NULL, hash TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0, library TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wallet_sessions (
        token_hash TEXT PRIMARY KEY, expires INTEGER NOT NULL,
        account_id INTEGER NOT NULL REFERENCES wallet_accounts(id) ON DELETE CASCADE
      );
    `)
    if (upgrade) {
      db.exec('INSERT INTO wallet_accounts (id, username, salt, hash, revision, library) SELECT id, username, salt, hash, revision, library FROM account')
      if (hasTable('session')) {
        db.prepare(`INSERT INTO wallet_sessions (token_hash, expires, account_id)
          SELECT session.token_hash, session.expires, account.id
          FROM session CROSS JOIN account WHERE session.expires > ?`).run(Date.now())
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    db.close()
    throw error
  }
  const account = db.prepare('SELECT id, username, salt, hash FROM wallet_accounts WHERE username = ?')
  const state = db.prepare('SELECT revision, library FROM wallet_accounts WHERE id = ?')
  const nowRevision = db.prepare('SELECT revision FROM wallet_accounts WHERE id = ?')
  const registrationPhrase = process.env.TRANSIT_REGISTRATION_PHRASE || randomBytes(24).toString('base64url')
  if (!process.env.TRANSIT_REGISTRATION_PHRASE) onRegistrationPhrase(registrationPhrase)
  const attempts = new Map()

  function throttle(req) {
    const now = Date.now()
    for (const [key, value] of attempts) if (value.expires <= now) attempts.delete(key)
    const key = req.socket.remoteAddress || ''
    const entry = attempts.get(key) || { count: 0, expires: now + 15 * 60 * 1000 }
    if (entry.count >= 10 || attempts.size >= 1024 && !attempts.has(key)) throw new ApiError(429, '試行回数が多すぎます。15分後に再試行してください。')
    entry.count++
    attempts.set(key, entry)
  }

  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const reply = (status, result) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(result === undefined ? undefined : JSON.stringify(result))
    }
    try {
      const url = new URL(req.url, 'http://localhost')
      const token = /(?:^|;\s*)transit_session=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1]
      const tokenHash = token && sessionHash(token)
      const active = tokenHash && db.prepare('SELECT account_id, username FROM wallet_sessions JOIN wallet_accounts ON wallet_accounts.id = account_id WHERE token_hash = ? AND expires > ?').get(tokenHash, Date.now())
      if (req.method === 'GET' && url.pathname === '/api/account') {
        return reply(200, { username: active?.username })
      }
      if (req.method === 'POST' && ['/api/register', '/api/login', '/api/logout'].includes(url.pathname)) {
        const secure = allowedOrigin(req)
        if (url.pathname === '/api/logout') {
          if (tokenHash) db.prepare('DELETE FROM wallet_sessions WHERE token_hash = ?').run(tokenHash)
          res.setHeader('Set-Cookie', cookie('', secure, 0))
          return reply(204)
        }
        throttle(req)
        const { username, password, code } = await json(req, 4096) || {}
        if (typeof username !== 'string' || !/^[a-zA-Z0-9_-]{3,32}$/.test(username)
          || typeof password !== 'string' || password.length > 128) {
          throw new ApiError(400, 'IDとパスワードを確認してください。')
        }
        let owner = account.get(username)
        if (url.pathname === '/api/register') {
          if (typeof code !== 'string' || !timingSafeEqual(digest(code), digest(registrationPhrase))) throw new ApiError(403, '合言葉を確認してください。')
          if (password.length < 12) throw new ApiError(400, 'パスワードは12文字以上にしてください。')
          const salt = randomBytes(16).toString('hex')
          const hash = (await derive(password, salt, 64)).toString('hex')
          const inserted = db.prepare('INSERT OR IGNORE INTO wallet_accounts (username,salt,hash,library) VALUES (?,?,?,?)')
            .run(username, salt, hash, empty)
          if (!inserted.changes) throw new ApiError(409, 'このIDはすでに使われています。')
          owner = account.get(username)
        } else {
          const hash = await derive(password, owner?.salt || 'transit-wallet-dummy-salt', 64)
          const valid = timingSafeEqual(hash, Buffer.from(owner?.hash || '0'.repeat(128), 'hex'))
          if (!owner || !valid) throw new ApiError(401, 'IDまたはパスワードが違います。')
        }
        if (tokenHash) db.prepare('DELETE FROM wallet_sessions WHERE token_hash = ?').run(tokenHash)
        db.prepare('DELETE FROM wallet_sessions WHERE expires <= ?').run(Date.now())
        const fresh = randomBytes(32).toString('base64url')
        db.prepare('INSERT INTO wallet_sessions(token_hash,expires,account_id) VALUES (?,?,?)').run(sessionHash(fresh), Date.now() + lifetime, owner.id)
        res.setHeader('Set-Cookie', cookie(fresh, secure, lifetime / 1000))
        return reply(200, { username: owner.username })
      }
      if (url.pathname === '/api/library' && ['GET', 'PUT'].includes(req.method)) {
        if (!active) throw new ApiError(401, 'マイページにログインしてください。')
        if (req.method === 'GET') {
          const { revision } = nowRevision.get(active.account_id)
          if (url.searchParams.get('revision') === String(revision)) return reply(204)
          const record = state.get(active.account_id)
          return reply(200, { revision: record.revision, library: JSON.parse(record.library) })
        }
        allowedOrigin(req)
        const body = await json(req, limit)
        const library = body?.library
        if (!Number.isSafeInteger(body?.revision) || library?.schemaVersion !== 1
          || !Array.isArray(library.tickets) || library.tickets.length > 20000
          || !Array.isArray(library.trips) || library.trips.length > 2000
          || !Array.isArray(library.assets) || library.assets.length > 1200) {
          throw new ApiError(400, 'ライブラリの形式を確認してください。')
        }
        const result = db.prepare('UPDATE wallet_accounts SET revision=revision+1,library=? WHERE id=? AND revision=?')
          .run(JSON.stringify(library), active.account_id, body.revision)
        if (!result.changes) throw new ApiError(409, '別の端末で更新されました。最新の状態を確認してから、もう一度保存してください。')
        return reply(200, { revision: body.revision + 1 })
      }
      return reply(404, { error: '機能が見つかりません。' })
    } catch (error) {
      if (error instanceof ApiError) return reply(error.status, { error: error.message })
      console.error('Transit Wallet API:', error.message)
      if (!res.headersSent) return reply(500, { error: 'サーバーで操作を完了できませんでした。' })
      res.end()
    }
  }
}
