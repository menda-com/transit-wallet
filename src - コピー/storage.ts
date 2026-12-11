import Dexie, { type EntityTable } from 'dexie'
import type { Asset, Ticket, Trip } from './model'
import { demoTickets } from './demo'

interface Setting { key: string; value: string }

const db = new Dexie('transit-wallet') as Dexie & {
  tickets: EntityTable<Ticket, 'id'>
  trips: EntityTable<Trip, 'id'>
  assets: EntityTable<Asset, 'id'>
  settings: EntityTable<Setting, 'key'>
}

db.version(1).stores({ tickets: 'id,transportType,travelDate,tripId', trips: 'id', assets: 'id', settings: 'key' })

export async function initialize() {
  await db.transaction('rw', db.tickets, db.settings, async () => {
    if (await db.settings.get('initialized')) return
    await db.tickets.bulkPut(demoTickets)
    await db.settings.put({ key: 'initialized', value: '1' })
  })
}

export async function readLibrary() {
  const [tickets, trips, assets] = await Promise.all([db.tickets.toArray(), db.trips.toArray(), db.assets.toArray()])
  return { tickets, trips, assets }
}

export function assetFromFile(file: File): Asset {
  return { id: crypto.randomUUID(), name: file.name, mime: file.type, blob: file }
}

export function ticketAssetIds(ticket: Ticket) {
  return [ticket.operatorLogoId, ticket.originalFileId, ...(ticket.attachmentIds || [])].filter((id): id is string => !!id)
}

async function deleteUnused(ids: string[]) {
  if (!ids.length) return
  const used = new Set((await db.tickets.toArray()).flatMap(ticketAssetIds))
  await db.assets.bulkDelete(ids.filter(id => !used.has(id)))
}

export async function storeTicket(ticket: Ticket, newAssets: Asset[] = []) {
  await db.transaction('rw', db.tickets, db.assets, async () => {
    const previous = await db.tickets.get(ticket.id)
    await db.assets.bulkPut(newAssets)
    await db.tickets.put(ticket)
    if (previous) await deleteUnused(ticketAssetIds(previous))
  })
}

export async function removeTickets(ids: string[]) {
  await db.transaction('rw', db.tickets, db.assets, async () => {
    const existing = await db.tickets.bulkGet(ids)
    await db.tickets.bulkDelete(ids)
    await deleteUnused(existing.flatMap(ticket => ticket ? ticketAssetIds(ticket) : []))
  })
}

export async function assignTrip(ticket: Ticket, trip?: Trip) {
  await db.transaction('rw', db.tickets, db.trips, async () => {
    if (trip) await db.trips.put(trip)
    await db.tickets.put({ ...ticket, tripId: trip?.id, updatedAt: new Date().toISOString() })
  })
}

export async function mergeLibrary(tickets: Ticket[], trips: Trip[], assets: Asset[]) {
  await db.transaction('rw', db.tickets, db.trips, db.assets, async () => {
    const currentAssets = new Set((await db.assets.toCollection().primaryKeys()).concat(assets.map(item => item.id)))
    const previous = await db.tickets.bulkGet(tickets.map(ticket => ticket.id))
    await db.assets.bulkPut(assets)
    await db.trips.bulkPut(trips)
    await db.tickets.bulkPut(tickets.map((ticket, index) => ({
      ...ticket,
      operatorLogoId: ticket.operatorLogoId && currentAssets.has(ticket.operatorLogoId) ? ticket.operatorLogoId : previous[index]?.operatorLogoId,
      originalFileId: ticket.originalFileId && currentAssets.has(ticket.originalFileId) ? ticket.originalFileId : previous[index]?.originalFileId,
      attachmentIds: ticket.attachmentIds?.filter(id => currentAssets.has(id)) ?? previous[index]?.attachmentIds,
    })))
    await deleteUnused(previous.flatMap(ticket => ticket ? ticketAssetIds(ticket) : []))
  })
}
