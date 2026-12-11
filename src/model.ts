export const transportTypes = ['air', 'train', 'ferry', 'bus', 'other'] as const
export type TransportType = typeof transportTypes[number]
export type TicketSource = 'pkpass' | 'manual' | 'pdf' | 'image' | 'travelpass'
export type TravelStatus = 'planned' | 'completed' | 'cancelled' | 'unknown'

export interface LocationInfo {
  name: string
  subtitle?: string
  code?: string
  latitude?: number
  longitude?: number
  timezone?: string
}

export interface Ticket {
  id: string
  schemaVersion: number
  transportType: TransportType
  operatorName: string
  operatorLogoId?: string
  airlineCode?: string
  serviceName?: string
  serviceNumber?: string
  origin: LocationInfo
  destination: LocationInfo
  travelDate?: string
  departureDateTime?: string
  arrivalDateTime?: string
  departureActual?: string
  arrivalActual?: string
  carNumber?: string
  seatNumber?: string
  travelClass?: string
  cabin?: string
  gate?: string
  platform?: string
  terminal?: string
  vehicleModel?: string
  vehicleIdentifier?: string
  routeName?: string
  durationMinutes?: number
  distanceKm?: number
  distanceMethod?: 'actual' | 'route' | 'geodesic' | 'manual'
  price?: number
  currency?: string
  notes?: string
  tripId?: string
  source: TicketSource
  travelStatus: TravelStatus
  brandColor?: string
  foregroundColor?: string
  labelColor?: string
  originalFileId?: string
  attachmentIds?: string[]
  passTypeIdentifier?: string
  serialNumber?: string
  sourceHash?: string
  signatureStatus?: 'verified' | 'unverified' | 'invalid' | 'none'
  isDemo?: boolean
  createdAt: string
  updatedAt: string
}

export type TravelTicket = Ticket
export interface Trip { id: string; name: string }
export interface Asset { id: string; name: string; mime: string; blob: Blob }

export const transport: Record<TransportType, { label: string; color: string; tint: string }> = {
  air: { label: '航空', color: '#9E2337', tint: '#FFF5F5' },
  train: { label: '鉄道', color: '#225D48', tint: '#EDF6F0' },
  ferry: { label: '船舶', color: '#A95B24', tint: '#FFF4E5' },
  bus: { label: 'バス', color: '#24558D', tint: '#EDF4FF' },
  other: { label: 'その他', color: '#525767', tint: '#F0F1F4' },
}

export function newTicket(source: TicketSource = 'manual'): Ticket {
  const now = new Date().toISOString()
  return {
    id: crypto.randomUUID(), schemaVersion: 1, transportType: 'air', operatorName: '',
    origin: { name: '' }, destination: { name: '' }, source,
    travelStatus: 'unknown', createdAt: now, updatedAt: now,
  }
}

export const ticketPlace = (location: LocationInfo) => location.code || location.name || '未記録'
export const ticketRoute = (ticket: Ticket) => `${ticketPlace(ticket.origin)} → ${ticketPlace(ticket.destination)}`
export const ticketService = (ticket: Ticket) => ticket.serviceNumber || ticket.serviceName || ''
export const ticketDay = (ticket: Ticket) => ticket.travelDate || ticket.departureDateTime?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] || ''
export const ticketDate = (ticket: Ticket) => ticketDay(ticket).replaceAll('-', '.')

export function normalizeAirlineCode(value: string | undefined) {
  const code = value?.normalize('NFKC').trim().toUpperCase()
  return code && /^(?:[A-Z]{3}|[A-Z][A-Z0-9]|[0-9][A-Z])$/.test(code) ? code : undefined
}
