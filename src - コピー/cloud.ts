import { useEffect, useRef, useState } from 'react'
import { createBackup, readBackupAssets } from './files'
import { validateBackup } from './importer'
import type { Asset, Ticket, Trip } from './model'
import { ticketAssetIds } from './storage'

export interface Library {
  tickets: Ticket[]
  trips: Trip[]
  assets: Asset[]
}

interface AccountInfo { username?: string }
interface ServerLibrary { revision: number; library: unknown }
interface CloudLibrary { username: string; revision: number; library: Library }

class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function request<T>(path: string, method = 'GET', body?: string): Promise<T | undefined> {
  const response = await fetch('/api/' + path, {
    method, cache: 'no-store', signal: AbortSignal.timeout(45_000),
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body }),
  })
  if (response.status === 204) return undefined
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new ApiError(503, '同期サーバーに接続できません。')
  }
  const data = await response.json()
  if (!response.ok) throw new ApiError(response.status, data.error || '同期サーバーに接続できません。')
  return data as T
}

function readRemote(username: string, response: ServerLibrary): CloudLibrary {
  const library = validateBackup(response.library)
  return { username, revision: response.revision, library: { ...library, assets: readBackupAssets(response.library, library.tickets) } }
}

interface Changes {
  tickets?: Ticket[]
  trips?: Trip[]
  assets?: Asset[]
  removed?: string[]
}

export function updateCloudLibrary(base: Library, changes: Changes): Library {
  const tickets = new Map(base.tickets.map(ticket => [ticket.id, ticket]))
  const trips = new Map(base.trips.map(trip => [trip.id, trip]))
  const assets = new Map([...base.assets, ...(changes.assets || [])].map(asset => [asset.id, asset]))

  for (const id of changes.removed || []) tickets.delete(id)
  for (const ticket of changes.tickets || []) {
    const previous = tickets.get(ticket.id)
    tickets.set(ticket.id, {
      ...ticket,
      operatorLogoId: ticket.operatorLogoId && assets.has(ticket.operatorLogoId) ? ticket.operatorLogoId : previous?.operatorLogoId,
      originalFileId: ticket.originalFileId && assets.has(ticket.originalFileId) ? ticket.originalFileId : previous?.originalFileId,
      attachmentIds: ticket.attachmentIds?.filter(id => assets.has(id)) ?? previous?.attachmentIds,
    })
  }
  for (const trip of changes.trips || []) trips.set(trip.id, trip)
  const referenced = new Set([...tickets.values()].flatMap(ticketAssetIds))
  return {
    tickets: [...tickets.values()], trips: [...trips.values()],
    assets: [...assets.values()].filter(asset => referenced.has(asset.id)),
  }
}

export function useCloudLibrary(pause: boolean) {
  const [cloud, setCloud] = useState<CloudLibrary | null>(null)
  const [checking, setChecking] = useState(true)
  const [online, setOnline] = useState(true)
  const current = useRef<CloudLibrary | null>(null)
  const locked = useRef(false)
  const paused = useRef(pause)
  paused.current = pause

  function show(next: CloudLibrary | null) {
    current.current = next
    setCloud(next)
  }

  async function sync() {
    const snapshot = current.current
    if (!snapshot || locked.current) return
    locked.current = true
    try {
      const response = await request<ServerLibrary>('library?revision=' + snapshot.revision)
      if (response) show(readRemote(snapshot.username, response))
      setOnline(true)
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) show(null)
      setOnline(false)
      throw error
    } finally { locked.current = false }
  }

  useEffect(() => {
    let active = true
    request<AccountInfo>('account').then(async info => {
      if (!active) return
      if (info?.username) {
        const response = await request<ServerLibrary>('library')
        if (active && response) show(readRemote(info.username, response))
      }
    }).catch(() => { if (active) setOnline(false) }).finally(() => { if (active) setChecking(false) })

    const refresh = () => { if (!paused.current) void sync().catch(() => undefined) }
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    const timer = window.setInterval(refresh, 24000)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [])

  async function signIn(username: string, password: string, code?: string) {
    if (locked.current) throw new Error('同期中です。もう一度お試しください。')
    locked.current = true
    try {
      const info = await request<AccountInfo>(code === undefined ? 'login' : 'register', 'POST', JSON.stringify({ username, password, code }))
      const response = await request<ServerLibrary>('library')
      if (!response) throw new Error('ライブラリを読み込めませんでした。')
      show(readRemote(info?.username ?? username, response))
      setOnline(true)
    } finally { locked.current = false }
  }

  async function signOut() {
    if (locked.current) throw new Error('同期中です。もう一度お試しください。')
    locked.current = true
    try {
      await request('logout', 'POST')
      show(null)
    } finally { locked.current = false }
  }

  async function update(changes: Changes, editing?: Ticket) {
    const snapshot = current.current
    if (!snapshot || locked.current) throw new Error('同期中です。もう一度お試しください。')
    if (editing && !snapshot.library.tickets.some(ticket => ticket.id === editing.id && ticket.updatedAt === editing.updatedAt)) {
      throw new Error('この券は別の端末で変更されています。編集画面を開き直してください。')
    }
    locked.current = true
    try {
      const next = updateCloudLibrary(snapshot.library, changes)
      const backup = await createBackup(next.tickets, next.trips, next.assets, true)
      const response = await request<{ revision: number }>('library', 'PUT', JSON.stringify({
        revision: snapshot.revision, library: JSON.parse(await backup.text()),
      }))
      if (!response) throw new Error('同期の応答を確認できませんでした。')
      show({ username: snapshot.username, revision: response.revision, library: next })
      setOnline(true)
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        locked.current = false
        await sync().catch(() => undefined)
      } else if (error instanceof ApiError && error.status === 401) {
        show(null)
      }
      throw error
    } finally { locked.current = false }
  }

  return { cloud, checking, online, signIn, signOut, sync, update }
}
