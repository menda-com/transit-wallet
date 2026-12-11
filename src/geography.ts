import names from './assets/airports.json'
import data from './assets/airport-coordinates.json'
import type { LocationInfo, Ticket, TransportType } from './model'

export type MapPoint = [longitude: number, negativeLatitude: number]
const coordinates: Record<string, number[]> = data
const byName = new Map<string, string | null>()
const normalize = (value: string) => value.normalize('NFKC').trim().toUpperCase()

for (const [code, name] of Object.entries(names)) {
  const key = normalize(name)
  byName.set(key, byName.has(key) ? null : code)
}

export function coordinate(location: LocationInfo, mode: TransportType): MapPoint | undefined {
  const { latitude, longitude, code, name } = location
  if (typeof latitude === 'number' && typeof longitude === 'number'
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) return [longitude, -latitude]
  if (mode !== 'air') return undefined
  const key = normalize(code || name)
  const point = Object.hasOwn(coordinates, key) ? coordinates[key] : coordinates[byName.get(key) ?? '']
  if (point) return [point[0], -point[1]]
}

export function ticketCoordinates(ticket: Ticket) {
  const from = coordinate(ticket.origin, ticket.transportType)
  const to = coordinate(ticket.destination, ticket.transportType)
  return from && to ? { from, to } : undefined
}

export function greatCircleKm(from: MapPoint, to: MapPoint) {
  const radians = Math.PI / 180
  const latitude1 = -from[1] * radians
  const latitude2 = -to[1] * radians
  const haversine = Math.sin((latitude2 - latitude1) / 2) ** 2
    + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin((to[0] - from[0]) * radians / 2) ** 2
  return 2 * 6371.0088 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, haversine))))
}

export function ticketDistance(ticket: Ticket) {
  if (ticket.transportType === 'air') {
    const route = ticketCoordinates(ticket)
    if (route) return { km: greatCircleKm(route.from, route.to), method: 'geodesic' as const }
  }
  if (typeof ticket.distanceKm === 'number' && Number.isFinite(ticket.distanceKm) && ticket.distanceKm > 0) {
    return { km: ticket.distanceKm, method: ticket.distanceMethod }
  }
}
