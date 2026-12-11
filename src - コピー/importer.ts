import JSZip from 'jszip'
import { newTicket, normalizeAirlineCode, transportTypes, type Asset, type LocationInfo, type Ticket, type TicketSource, type TransportType, type TravelStatus, type Trip } from './model'
import { airportPlace } from './airports'

const MiB = 1024 * 1024
const archiveLimit = 32 * MiB
const passLimit = 12 * MiB
const jsonLimit = MiB
const logoLimit = MiB
const entryLimit = 256
const expandedLimit = 64 * MiB
const bundleLimit = 60
const zipDirectoryEnd = 0x06054b50
const zipDirectoryEntry = 0x02014b50
const zipLocalEntry = 0x04034b50
const utf8 = new TextDecoder('utf-8', { fatal: true })
const englishMonths = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
const checksums = new WeakMap<JSZip.JSZipObject, number>()
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let checksum = index
  for (let bit = 0; bit < 8; bit += 1) checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0)
  return checksum
})

function archiveError(): Error {
  return new Error('ZIPファイルが破損しているか、対応していない形式です。')
}

function safePath(path: string): boolean {
  const segments = path.replace(/\/$/, '').split('/')
  return !/[\\:\u0000-\u001f\u007f]/.test(path)
    && segments.every(segment => segment && segment !== '.' && segment !== '..')
}

function inspectDirectory(bytes: ArrayBuffer, limit: number): Map<string, number> {
  if (bytes.byteLength < 22 || bytes.byteLength > limit) throw archiveError()
  const view = new DataView(bytes)
  const entries = new Map<string, number>()
  const ranges: [number, number][] = []
  let end = bytes.byteLength - 22
  const earliestEnd = Math.max(0, end - 0xffff)
  while (end >= earliestEnd) {
    if (view.getUint32(end, true) === zipDirectoryEnd && end + 22 + view.getUint16(end + 20, true) === bytes.byteLength) break
    end -= 1
  }
  if (end < earliestEnd || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw archiveError()

  const count = view.getUint16(end + 10, true)
  const directorySize = view.getUint32(end + 12, true)
  const directoryStart = view.getUint32(end + 16, true)
  if (!count || count > entryLimit || count !== view.getUint16(end + 8, true) || directoryStart + directorySize !== end) {
    throw archiveError()
  }

  let expandedSize = 0
  let cursor = directoryStart
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== zipDirectoryEntry) throw archiveError()
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const compressed = view.getUint32(cursor + 20, true)
    const size = view.getUint32(cursor + 24, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const entryLength = 46 + nameLength + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true)
    const local = view.getUint32(cursor + 42, true)
    expandedSize += size
    if (flags & 1 || (method !== 0 && method !== 8) || (method === 0 && compressed !== size)
      || view.getUint16(cursor + 34, true) || cursor + entryLength > end || expandedSize > expandedLimit) throw archiveError()

    const nameBytes = new Uint8Array(bytes, cursor + 46, nameLength)
    const path = new TextDecoder().decode(nameBytes)
    if (!safePath(path) || entries.has(path)) throw archiveError()
    entries.set(path, view.getUint32(cursor + 16, true))
    if (local + 30 > directoryStart || view.getUint32(local, true) !== zipLocalEntry
      || view.getUint16(local + 6, true) !== flags || view.getUint16(local + 8, true) !== method
      || view.getUint16(local + 26, true) !== nameLength) throw archiveError()
    const contentStart = local + 30 + nameLength + view.getUint16(local + 28, true)
    if (contentStart + compressed > directoryStart) throw archiveError()
    const localNameBytes = new Uint8Array(bytes, local + 30, nameLength)
    if (nameBytes.some((byte, position) => byte !== localNameBytes[position])) throw archiveError()
    ranges.push([local, contentStart + compressed])
    cursor += entryLength
  }
  if (cursor !== end) throw archiveError()
  ranges.sort(([left], [right]) => left - right)
  if (ranges.some(([start], index) => index > 0 && start < ranges[index - 1][1])) throw archiveError()
  return entries
}

async function openZip(bytes: ArrayBuffer, limit: number): Promise<JSZip> {
  const entries = inspectDirectory(bytes, limit)
  const zip = await JSZip.loadAsync(bytes)
  for (const entry of Object.values(zip.files)) {
    if (!safePath(entry.name) || (entry.unsafeOriginalName && !safePath(entry.unsafeOriginalName))) throw archiveError()
    const checksum = entries.get(entry.unsafeOriginalName || entry.name)
    if (checksum !== undefined) checksums.set(entry, checksum)
  }
  return zip
}

function extract(entry: JSZip.JSZipObject, limit: number): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let length = 0
    let checksum = 0xffffffff
    const expectedChecksum = checksums.get(entry)
    const streamable = entry as JSZip.JSZipObject & { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }
    const stream = streamable.internalStream('uint8array')
    stream.on('data', (chunk: Uint8Array) => {
      length += chunk.byteLength
      if (length > limit) {
        stream.pause()
        reject(new Error('展開したファイルがサイズ上限を超えています。'))
        return
      }
      if (expectedChecksum !== undefined) {
        for (const byte of chunk) checksum = (checksum >>> 8) ^ crcTable[(checksum ^ byte) & 0xff]
      }
      chunks.push(chunk)
    })
    stream.on('error', () => reject(archiveError()))
    stream.on('end', () => {
      if (expectedChecksum !== undefined && ((checksum ^ 0xffffffff) >>> 0) !== expectedChecksum) {
        reject(archiveError())
        return
      }
      const result = new Uint8Array(length)
      let cursor = 0
      for (const chunk of chunks) {
        result.set(chunk, cursor)
        cursor += chunk.byteLength
      }
      resolve(result.buffer)
    })
    stream.resume()
  })
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function string(value: unknown, limit = 350): string {
  if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value))) return ''
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, limit)
}

function number(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined
}

async function readJson(entry: JSZip.JSZipObject | null): Promise<Record<string, unknown>> {
  if (!entry) throw new Error('pass.json が見つかりません。')
  const value: unknown = JSON.parse(utf8.decode(await extract(entry, jsonLimit)).replace(/^\uFEFF/, ''))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('JSONの形式が正しくありません。')
  return object(value)
}

async function sha256(data: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

function color(value: unknown): string | undefined {
  const candidate = string(value).toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(candidate)) return candidate
  if (/^#[0-9a-f]{3}$/.test(candidate)) return '#' + [...candidate.slice(1)].map(character => character.repeat(2)).join('')
  const rgb = candidate.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/)
  if (rgb && rgb.slice(1).every(channel => Number(channel) <= 255)) {
    return '#' + rgb.slice(1).map(channel => Number(channel).toString(16).padStart(2, '0')).join('')
  }
  return undefined
}

async function readLogo(zip: JSZip): Promise<Blob | undefined> {
  for (const name of ['logo@3x.png', 'logo@2x.png', 'logo.png', 'icon@3x.png', 'icon@2x.png', 'icon.png']) {
    const file = zip.file(name)
    if (!file) continue
    try {
      const bytes = await extract(file, logoLimit)
      const view = new DataView(bytes)
      if (view.byteLength >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a
        && view.getUint32(12) === 0x49484452 && view.getUint32(16) > 0 && view.getUint32(16) <= 2048
        && view.getUint32(20) > 0 && view.getUint32(20) <= 2048) return new Blob([bytes], { type: 'image/png' })
    } catch {
      // Decorative artwork is optional. A missing or malformed logo does not invalidate the ticket.
    }
  }
  return undefined
}

function normalizedLabel(value: unknown): string {
  return string(value).normalize('NFKC').toLowerCase().replace(/[\s_.:：・-]/g, '')
}

function travelDate(value: unknown): string {
  const input = string(value).normalize('NFKC')
  const iso = input.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?=$|[^0-9])/)
  const english = input.match(/^(\d{1,2})[\s-]*([A-Z]{3})[\s-]*(\d{4})(?=$|[^0-9])/i)
  const englishMonth = english ? englishMonths.indexOf(english[2].toUpperCase()) + 1 : 0
  const parts = iso?.slice(1) || (english && englishMonth ? [english[3], String(englishMonth), english[1]] : [])
  if (!parts.length) return ''
  const [year, month, day] = parts
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  const parsed = new Date(`${date}T00:00:00Z`)
  return Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date ? '' : date
}

function timeOfDay(value: unknown): string | undefined {
  const input = string(value).normalize('NFKC').replace(/^翌日\s*/, '')
  const time = input.match(/(?:^|[T\s])([01]?\d|2[0-3]):([0-5]\d)(?=$|[^0-9])/)
  if (time) return `${time[1].padStart(2, '0')}:${time[2]}`
  const japanese = input.match(/^([01]?\d|2[0-3])時([0-5]\d)分?$/)
  return japanese ? `${japanese[1].padStart(2, '0')}:${japanese[2]}` : undefined
}

function preciseDateTime(value: unknown): string | undefined {
  const input = string(value)
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(input) && travelDate(input) && timeOfDay(input) && !Number.isNaN(Date.parse(input)) ? input : undefined
}

function stringsFile(value: string): Map<string, string> {
  const result = new Map<string, string>()
  for (const match of value.matchAll(/"((?:\\.|[^"\\])*)"\s*=\s*"((?:\\.|[^"\\])*)"\s*;/g)) {
    const unescape = (input: string) => input.replace(/\\([\\"nr])/g, (_whole, escaped: string) => escaped === 'n' ? '\n' : escaped === 'r' ? '\r' : escaped)
    result.set(unescape(match[1]), unescape(match[2]))
  }
  return result
}

async function localization(zip: JSZip): Promise<Map<string, string>> {
  for (const name of ['ja', 'ja-JP', 'ja_JP', 'en', 'en-US', 'Base']) {
    const entry = zip.file(`${name}.lproj/pass.strings`)
    if (!entry) continue
    try {
      const bytes = await extract(entry, jsonLimit)
      const bom = bytes.byteLength > 1 ? new DataView(bytes).getUint16(0) : 0
      const decoder = new TextDecoder(bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8')
      return stringsFile(decoder.decode(bytes))
    } catch {
      return new Map()
    }
  }
  return new Map()
}

const passStyles = ['boardingPass', 'eventTicket', 'generic', 'storeCard', 'coupon']
const passTransitTypes: Record<string, TransportType> = {
  PKTransitTypeAir: 'air', PKTransitTypeTrain: 'train', PKTransitTypeBoat: 'ferry', PKTransitTypeBus: 'bus',
  PKTransitTypeGeneric: 'other',
}
const keyAliases = {
  origin: ['origin', 'departure', 'from', 'dep', 'depCity', 'originCity', 'departureAirport', 'departureStation', 'originStation', 'fromStation', 'fromAirport', '出発地', '出発空港', '乗車駅', '出発駅', '発駅', '出港地', '乗車停留所', '発'],
  originCode: ['originCode', 'departureAirportCode', 'departureCode', 'depCode', 'depAirport', 'fromCode', '出発空港コード'],
  destination: ['destination', 'arrival', 'to', 'arr', 'arrCity', 'destinationCity', 'arrivalAirport', 'arrivalStation', 'terminationStation', 'destinationStation', 'toStation', 'toAirport', '到着地', '到着空港', '降車駅', '到着駅', '着駅', '入港地', '降車停留所', '着'],
  destinationCode: ['destinationCode', 'arrivalAirportCode', 'arrivalCode', 'arrCode', 'arrAirport', 'toCode', '到着空港コード'],
  date: ['date', 'travelDate', 'flightDate', 'boardingDate', 'departureDate', 'depDate', '乗車日', '搭乗日', '運航日', '出発日', '日付'],
  departureTime: ['departureTime', 'departureDateTime', 'depTime', 'timeDeparture', 'scheduledDeparture', 'originTime', '出発時刻', '出発時間', '発時刻', '発車時刻', '出港時刻'],
  arrivalTime: ['arrivalTime', 'arrivalDateTime', 'arrTime', 'timeArrival', 'scheduledArrival', 'destinationTime', '到着時刻', '到着時間', '着時刻', '入港時刻'],
  service: ['service', 'serviceName', 'trainName', 'flightName', 'ferryName', 'shipName', 'vessel', 'route', '列車名', '船名', '便名', 'サービス名', '列車'],
  serviceNumber: ['serviceNumber', 'flight', 'flightNumber', 'flt', 'flightNo', 'trainNumber', 'trainNo', 'ferryNumber', 'busNumber', '便番号', '列車番号', '便名・便番号'],
  seat: ['seatNumber', 'seat', 'seatNo', 'seatAssignment', '座席番号', '座席', '席番'],
  car: ['car', 'carNumber', 'carNo', 'coach', 'coachNumber', 'carriage', '車両', '号車'],
  travelClass: ['class', 'travelClass', 'cabinClass', 'serviceClass', 'fareClass', 'seatClass', '客室等級', '搭乗クラス', 'クラス', '座席種別', '等級'],
  gate: ['gate', 'boardingGate', 'departureGate', 'ゲート', '搭乗口'],
  terminal: ['terminal', 'departureTerminal', 'boardingTerminal', 'ターミナル'],
  platform: ['platform', 'track', 'departurePlatform', 'ホーム', '番線', 'のりば'],
  cabin: ['cabin', 'cabinNumber', 'room', '客室', '部屋番号'],
  routeName: ['routeName', 'line', 'lineName', '路線', '路線名'],
  vehicleModel: ['vehicleModel', 'aircraft', 'aircraftType', 'trainModel', '機材', '車両形式'],
  vehicleIdentifier: ['vehicleIdentifier', 'aircraftRegistration', 'vehicleNumber', '編成番号', '機体記号'],
} as const

function validTransport(value: unknown): value is TransportType {
  return (transportTypes as readonly unknown[]).includes(value)
}

function location(value: unknown): LocationInfo {
  const input = object(value)
  return {
    name: string(input.name, 120), subtitle: string(input.subtitle, 120) || undefined,
    code: string(input.code, 18) || undefined, timezone: string(input.timezone, 100) || undefined,
    latitude: number(input.latitude, -90, 90), longitude: number(input.longitude, -180, 180),
  }
}

function identifyLocation(label: string, code: string, position: unknown, transportType: TransportType): LocationInfo {
  const coordinates = object(position)
  const latitude = number(coordinates.latitude, -90, 90)
  const longitude = number(coordinates.longitude, -180, 180)
  if (!code && transportType === 'air') code = label.match(/^[A-Z]{3,4}$|\(([A-Z]{3,4})\)$/)?.[1] || (label.match(/^[A-Z]{3,4}$/) ? label : '')
  const location = { name: label.replace(/\s*\([A-Z]{3,4}\)$/, '') || code, code: code || undefined, latitude, longitude }
  return transportType === 'air' ? airportPlace(location) : location
}

function readDepartureArrival(value: string, date: string, departure: boolean): string | undefined {
  const precise = preciseDateTime(value)
  if (precise) return precise
  const time = timeOfDay(value)
  if (!time) return undefined
  const ownDate = travelDate(value)
  if (ownDate) return `${ownDate}T${time}`
  if (!date) return time
  if (!departure && /^翌日/.test(value)) {
    const next = new Date(`${date}T00:00:00Z`)
    next.setUTCDate(next.getUTCDate() + 1)
    return `${next.toISOString().slice(0, 10)}T${time}`
  }
  return `${date}T${time}`
}

function fieldsFromPass(pass: Record<string, unknown>, style: Record<string, unknown>, translate: (value: unknown) => string): Ticket {
  const privateField = /token|barcode|qrcode|boardingcode|reservation|booking|passenger|pnr|confirmation|認証|予約番号|予約コード|搭乗者|氏名|会員|バーコード|qrコード/
  const readFields = (group: string) => {
    const items = style[group]
    return Array.isArray(items) ? items.slice(0, 100).map(object).filter(field =>
      ![field.key, field.label, translate(field.label)].some(value => privateField.test(normalizedLabel(value)))) : []
  }
  const fields = ['headerFields', 'primaryFields', 'secondaryFields', 'auxiliaryFields', 'backFields'].flatMap(readFields)
  const semantic = { ...object(style.semantics), ...object(pass.semantics) }
  const structured = (...keys: string[]) => keys.map(key => translate(semantic[key])).find(Boolean) || ''
  const fieldValue = (aliases: readonly string[]) => {
    const labels = new Set(aliases.map(normalizedLabel))
    const field = fields.find(entry => labels.has(normalizedLabel(entry.key)) || labels.has(normalizedLabel(entry.label)) || labels.has(normalizedLabel(translate(entry.label))))
    return field ? translate(field.value) : ''
  }
  const get = (name: keyof typeof keyAliases) => fieldValue(keyAliases[name])
  const transportType = Object.hasOwn(passTransitTypes, string(style.transitType)) ? passTransitTypes[string(style.transitType)] : 'other'
  const primaryFields = readFields('primaryFields').slice(0, 2)
  const codeLike = (field: Record<string, unknown> | undefined) => {
    if (!field || transportType !== 'air') return ''
    const value = translate(field.value)
    return /^[A-Z]{3,4}$/.test(value) ? value : ''
  }
  const originName = structured('departureAirportName', 'departureStationName', 'departureLocationName', 'departureCityName') || get('origin')
  const destinationName = structured('arrivalAirportName', 'arrivalStationName', 'arrivalLocationName', 'arrivalCityName') || get('destination')
  const originCode = structured('departureAirportCode', 'departureStationCode') || get('originCode') || (!originName ? codeLike(primaryFields[0]) : '')
  const destinationCode = structured('arrivalAirportCode', 'arrivalStationCode') || get('destinationCode') || (!destinationName ? codeLike(primaryFields[1]) : '')
  const semanticDeparture = structured('originalDepartureDate', 'scheduledDepartureDate', 'departureDate')
  const semanticArrival = structured('originalArrivalDate', 'scheduledArrivalDate', 'arrivalDate')
  const departure = timeOfDay(semanticDeparture) ? semanticDeparture : get('departureTime')
  const arrival = timeOfDay(semanticArrival) ? semanticArrival : get('arrivalTime')
  const relevantDates = Array.isArray(pass.relevantDates) ? pass.relevantDates.slice(0, 8).map(item => typeof item === 'string' ? item : object(item).startDate) : []
  const date = [departure, semanticDeparture, get('date'), pass.relevantDate, ...relevantDates].map(travelDate).find(Boolean) || ''
  const carrier = structured('airlineCode', 'carrierCode')
  const flightNumber = structured('flightNumber')
  const flight = flightNumber && (flightNumber.startsWith(carrier) ? flightNumber : `${carrier}${flightNumber}`)
  const seat = object(Array.isArray(semantic.seats) ? semantic.seats[0] : undefined)
  const row = string(seat.seatRow)
  const place = string(seat.seatNumber)
  const seatNumber = string(seat.seatIdentifier) || (place && (place.startsWith(row) ? place : row + place))
  const arrivalDate = travelDate(semanticArrival)
  return {
    ...newTicket('pkpass'), transportType,
    operatorName: structured('airlineName', 'transitOperatorName') || translate(pass.organizationName) || translate(pass.logoText) || translate(pass.description),
    airlineCode: transportType === 'air' ? normalizeAirlineCode(carrier) : undefined,
    serviceNumber: flight || structured('trainNumber', 'transitNumber') || get('serviceNumber') || undefined,
    serviceName: structured('trainName', 'transitName', 'vesselName') || get('service') || undefined,
    origin: identifyLocation(originName, originCode, semantic.departureLocation, transportType),
    destination: identifyLocation(destinationName, destinationCode, semantic.arrivalLocation, transportType),
    travelDate: date || undefined,
    departureDateTime: readDepartureArrival(departure, date, true),
    arrivalDateTime: readDepartureArrival(arrivalDate ? arrival.replace(/^翌日\s*/, '') : arrival, arrivalDate || date, false),
    departureActual: preciseDateTime(semantic.actualDepartureDate),
    arrivalActual: preciseDateTime(semantic.actualArrivalDate),
    seatNumber: seatNumber || get('seat') || undefined,
    carNumber: string(seat.seatSection) || get('car') || undefined,
    travelClass: string(seat.seatType) || get('travelClass') || undefined,
    gate: structured('departureGate') || get('gate') || undefined,
    terminal: structured('departureTerminal') || get('terminal') || undefined,
    platform: structured('departurePlatform') || get('platform') || undefined,
    cabin: get('cabin') || undefined,
    routeName: get('routeName') || undefined,
    vehicleModel: get('vehicleModel') || undefined,
    vehicleIdentifier: get('vehicleIdentifier') || undefined,
    brandColor: color(pass.backgroundColor), foregroundColor: color(pass.foregroundColor), labelColor: color(pass.labelColor),
    passTypeIdentifier: string(pass.passTypeIdentifier, 200) || undefined,
    serialNumber: string(pass.serialNumber, 200) || undefined,
  }
}

export interface ImportDraft {
  ticket: Ticket
  original?: File
  logo?: File
  attachments?: File[]
}

function dateOrTime(value: unknown): string | undefined {
  return preciseDateTime(value) || timeOfDay(value)
}

const ticketStrings = [
  'serviceName', 'serviceNumber', 'carNumber', 'seatNumber', 'travelClass', 'cabin', 'gate', 'platform', 'terminal',
  'vehicleModel', 'vehicleIdentifier', 'routeName', 'currency', 'notes',
] as const
const ticketSources: TicketSource[] = ['pkpass', 'manual', 'pdf', 'image', 'travelpass']
const ticketStatuses: TravelStatus[] = ['planned', 'completed', 'cancelled', 'unknown']
const distanceMethods: Ticket['distanceMethod'][] = ['actual', 'route', 'geodesic', 'manual']

function ticketFields(input: Record<string, unknown>): Partial<Ticket> {
  const fields: Partial<Ticket> = {}
  for (const key of ticketStrings) {
    const value = string(input[key], key === 'notes' ? 4000 : 250)
    if (value) fields[key] = value
  }
  for (const key of ['departureDateTime', 'arrivalDateTime', 'departureActual', 'arrivalActual'] as const) {
    const value = dateOrTime(input[key])
    if (value) fields[key] = value
  }
  if (input.origin) fields.origin = location(input.origin)
  if (input.destination) fields.destination = location(input.destination)
  if (validTransport(input.transportType)) fields.transportType = input.transportType
  if (string(input.operatorName)) fields.operatorName = string(input.operatorName, 220)
  const airlineCode = normalizeAirlineCode(string(input.airlineCode))
  if (airlineCode) fields.airlineCode = airlineCode
  if (travelDate(input.travelDate)) fields.travelDate = travelDate(input.travelDate)
  if (ticketStatuses.includes(input.travelStatus as TravelStatus)) fields.travelStatus = input.travelStatus as TravelStatus
  if (distanceMethods.includes(input.distanceMethod as Ticket['distanceMethod'])) fields.distanceMethod = input.distanceMethod as Ticket['distanceMethod']
  for (const key of ['durationMinutes', 'distanceKm', 'price'] as const) {
    const value = number(input[key], 0, Number.MAX_SAFE_INTEGER)
    if (value !== undefined) fields[key] = value
  }
  for (const key of ['brandColor', 'foregroundColor', 'labelColor'] as const) {
    const value = color(input[key])
    if (value) fields[key] = value
  }
  return fields
}

function attachmentType(name: string): string | undefined {
  const extension = name.toLowerCase().split('.').pop()
  const supported: Record<string, string> = {
    pdf: 'application/pdf', png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg',
    webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif',
  }
  return extension && Object.hasOwn(supported, extension) ? supported[extension] : undefined
}

async function checkAttachment(file: File): Promise<void> {
  const signature = new Uint8Array(await file.slice(0, 1024).arrayBuffer())
  const ascii = new TextDecoder().decode(signature)
  const mime = file.type
  const matches = mime === 'application/pdf' && ascii.includes('%PDF-')
    || mime === 'image/png' && signature[0] === 0x89 && ascii.slice(1, 4) === 'PNG'
    || mime === 'image/jpeg' && signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff
    || mime === 'image/gif' && /^GIF8[79]a/.test(ascii)
    || mime === 'image/webp' && ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP'
    || ['image/heic', 'image/heif', 'image/avif'].includes(mime) && ascii.slice(4, 8) === 'ftyp'
  if (!matches) throw new Error('ファイルの拡張子と内容が一致しません。')
}

export async function prepareAttachment(file: File): Promise<File> {
  const type = attachmentType(file.name)
  if (!type || file.size === 0 || file.size > passLimit) throw new Error('12 MB以下のPDFまたは画像を選んでください。')
  const attachment = file.type === type ? file : new File([file], file.name, { type, lastModified: file.lastModified })
  await checkAttachment(attachment)
  return attachment
}

async function passDraft(file: File, bytes: ArrayBuffer, zip: JSZip, isTravelpass: boolean, resources: { remaining: number }): Promise<ImportDraft> {
  const raw = await readJson(zip.file('pass.json'))
  const variants = passStyles.map(key => object(raw[key]))
  const style = variants.find(variant => Object.keys(variant).length > 0) || {}
  if (!Object.keys(style).length && !string(raw.organizationName) && !string(raw.description) && !string(raw.logoText)) {
    throw new Error('pass.json にチケットの情報が見つかりません。')
  }
  const translations = await localization(zip)
  const localized = (value: unknown) => translations.get(string(value)) || string(value)
  let ticket = fieldsFromPass(raw, style, localized)
  let attachments: File[] | undefined
  if (isTravelpass) {
    const metadataEntry = zip.file('metadata.json')
    if (metadataEntry) {
      const metadata = await readJson(metadataEntry)
      if (metadata.schemaVersion !== undefined && metadata.schemaVersion !== 1) throw new Error('対応していない travelpass のバージョンです。')
      ticket = { ...ticket, ...ticketFields(metadata), ...ticketFields(object(metadata.ticket)) }
    }
    ticket.source = 'travelpass'
    attachments = []
    let remaining = 16 * MiB
    for (const entry of Object.values(zip.files)) {
      if (entry.dir || !entry.name.startsWith('attachments/')) continue
      const name = entry.name.split('/').pop() || ''
      const mime = attachmentType(name)
      if (!mime) continue
      if (attachments.length >= 12 || remaining < 1) throw new Error('添付ファイルの上限を超えています。')
      const data = await extract(entry, Math.min(passLimit, remaining, resources.remaining))
      remaining -= data.byteLength
      resources.remaining -= data.byteLength
      const attachment = new File([data], name, { type: mime })
      await checkAttachment(attachment)
      attachments.push(attachment)
    }
  }
  ticket.sourceHash = await sha256(bytes)
  ticket.signatureStatus = isTravelpass ? 'none' : zip.file('signature') ? 'unverified' : 'none'
  const logo = await readLogo(zip)
  const logoFile = logo && logo.size <= resources.remaining ? new File([logo], 'logo.png', { type: logo.type }) : undefined
  resources.remaining -= logoFile?.size || 0
  return { ticket, original: file, attachments, logo: logoFile }
}

function errorMessage(error: unknown): string {
  if (error instanceof SyntaxError || error instanceof TypeError) return 'ファイル内のデータ形式が正しくありません。'
  if (error instanceof Error && /[\u3000-\u9fff]/.test(error.message)) return error.message
  return 'ファイルを読み込めませんでした。'
}

export async function importFiles(files: File[]): Promise<{ drafts: ImportDraft[]; errors: string[] }> {
  const drafts: ImportDraft[] = []
  const errors: string[] = []
  let remaining = expandedLimit
  const resources = { remaining: expandedLimit }
  if (files.length > bundleLimit) errors.push(`一度に選べるファイルは ${bundleLimit} 件までです。`)
  for (const file of files.slice(0, bundleLimit)) {
    const name = string(file.name, 160) || 'ファイル'
    try {
      if (!file.size || file.size > Math.min(archiveLimit, remaining)) throw new Error('ファイルが空か、サイズ上限を超えています。')
      if (drafts.length >= bundleLimit) throw new Error(`一度に読み込めるパスは ${bundleLimit} 件までです。`)
      remaining -= file.size
      const type = attachmentType(file.name)
      if (type) {
        const ticket = newTicket(type === 'application/pdf' ? 'pdf' : 'image')
        drafts.push({ ticket, attachments: [await prepareAttachment(file)] })
        continue
      }
      const bytes = await file.arrayBuffer()
      const zip = await openZip(bytes, archiveLimit)
      const isTravelpass = /\.travelpass$/i.test(file.name) || (!/\.pkpass$/i.test(file.name) && Boolean(zip.file('metadata.json') && zip.file('pass.json')))
      if (/\.pkpasses$/i.test(file.name) || (!zip.file('pass.json') && Object.keys(zip.files).some(path => /\.pkpass$/i.test(path)))) {
        const passes = Object.values(zip.files).filter(entry => !entry.dir && /\.pkpass$/i.test(entry.name) && !entry.name.startsWith('__MACOSX/'))
        if (!passes.length) throw new Error('一括パスファイルに .pkpass が見つかりません。')
        if (drafts.length + passes.length > bundleLimit) throw new Error(`一度に読み込めるパスは ${bundleLimit} 件までです。`)
        for (const entry of passes) {
          const passName = entry.name.split('/').pop() || 'ticket.pkpass'
          try {
            if (resources.remaining < 1) throw new Error('展開サイズが上限を超えています。')
            const nested = await extract(entry, Math.min(passLimit, resources.remaining))
            resources.remaining -= nested.byteLength
            const inner = await openZip(nested, passLimit)
            const original = new File([nested], passName, { type: 'application/vnd.apple.pkpass' })
            drafts.push(await passDraft(original, nested, inner, false, resources))
          } catch (error) {
            errors.push(`${passName} — ${errorMessage(error)}`)
          }
        }
      } else {
        if (file.size > passLimit && !isTravelpass) throw new Error('パスがサイズ上限を超えています。')
        drafts.push(await passDraft(file, bytes, zip, isTravelpass, resources))
      }
    } catch (error) {
      errors.push(`${name} — ${errorMessage(error)}`)
    }
  }
  return { drafts, errors }
}

export function findDuplicate(ticket: Ticket, tickets: Ticket[]): Ticket | undefined {
  return tickets.find(item => (ticket.sourceHash && item.sourceHash === ticket.sourceHash)
    || (ticket.passTypeIdentifier && ticket.serialNumber && item.passTypeIdentifier === ticket.passTypeIdentifier && item.serialNumber === ticket.serialNumber))
}

function identifier(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value) ? value : undefined
}

export function validateBackup(input: unknown): { tickets: Ticket[]; trips: Trip[] } {
  const backup = object(input)
  if (backup.schemaVersion !== 1 || !Array.isArray(backup.tickets) || !Array.isArray(backup.trips)
    || backup.tickets.length > 20_000 || backup.trips.length > 2_000) {
    throw new Error('Transit Wallet のバックアップ形式ではありません。')
  }
  const tickets = backup.tickets.map((value): Ticket => {
    const stored = object(value)
    const id = identifier(stored.id)
    if (!id || stored.schemaVersion !== 1 || !validTransport(stored.transportType) || !ticketSources.includes(stored.source as TicketSource)) {
      throw new Error('バックアップに対応していないチケットが含まれています。')
    }
    const source = stored.source as TicketSource
    const attachmentIds = Array.isArray(stored.attachmentIds) ? stored.attachmentIds.slice(0, 30).map(identifier).filter((value): value is string => Boolean(value)) : undefined
    const signatureStatus = stored.signatureStatus === 'verified' || stored.signatureStatus === 'unverified'
      ? 'unverified' : stored.signatureStatus === 'none' || stored.signatureStatus === 'invalid' ? stored.signatureStatus : undefined
    return {
      ...newTicket(source), ...ticketFields(stored), id,
      createdAt: preciseDateTime(stored.createdAt) || new Date().toISOString(),
      updatedAt: preciseDateTime(stored.updatedAt) || new Date().toISOString(),
      tripId: identifier(stored.tripId), operatorLogoId: identifier(stored.operatorLogoId),
      originalFileId: identifier(stored.originalFileId), attachmentIds, signatureStatus,
      passTypeIdentifier: string(stored.passTypeIdentifier, 200) || undefined,
      serialNumber: string(stored.serialNumber, 200) || undefined,
      sourceHash: typeof stored.sourceHash === 'string' && /^[a-f0-9]{64}$/.test(stored.sourceHash) ? stored.sourceHash : undefined,
      isDemo: stored.isDemo === true || undefined,
    }
  })
  const trips = backup.trips.map((value): Trip => {
    const stored = object(value)
    const id = identifier(stored.id)
    const name = string(stored.name, 160)
    if (!id || !name) throw new Error('バックアップに対応していない旅行グループが含まれています。')
    return { id, name }
  })
  if (new Set(tickets.map(ticket => ticket.id)).size !== tickets.length || new Set(trips.map(trip => trip.id)).size !== trips.length) {
    throw new Error('バックアップに重複したIDが含まれています。')
  }
  return { tickets, trips }
}

export async function exportTravelpass(ticket: Ticket, assets: Asset[] = []): Promise<Blob> {
  const zip = new JSZip()
  const reduced = ticketFields(object(ticket))
  const transitType = Object.entries(passTransitTypes).find(([, kind]) => kind === ticket.transportType)?.[0] || 'PKTransitTypeGeneric'
  const field = (key: string, label: string, value: string | undefined) => value ? [{ key, label, value }] : []
  zip.file('pass.json', JSON.stringify({
    formatVersion: 1, organizationName: reduced.operatorName, description: 'Transit Wallet', backgroundColor: reduced.brandColor,
    foregroundColor: reduced.foregroundColor, labelColor: reduced.labelColor, relevantDate: preciseDateTime(reduced.departureDateTime),
    boardingPass: {
      transitType, primaryFields: [
        ...field('origin', '出発地', reduced.origin?.name || reduced.origin?.code), ...field('destination', '到着地', reduced.destination?.name || reduced.destination?.code),
      ], secondaryFields: [
        ...field('serviceNumber', '便番号', reduced.serviceNumber), ...field('serviceName', 'サービス名', reduced.serviceName),
        ...field('departureTime', '出発時刻', reduced.departureDateTime), ...field('arrivalTime', '到着時刻', reduced.arrivalDateTime),
        ...field('seat', '座席', reduced.seatNumber), ...field('class', 'クラス', reduced.travelClass),
      ],
    },
  }, null, 2))
  zip.file('metadata.json', JSON.stringify({ schemaVersion: 1, ticket: reduced }, null, 2))
  const logo = assets.find(asset => asset.id === ticket.operatorLogoId && asset.mime === 'image/png' && asset.blob.size <= logoLimit)
  if (logo) zip.file('logo.png', await logo.blob.arrayBuffer())
  const hashes = await Promise.all(Object.values(zip.files).map(async entry => [entry.name, await sha256(await entry.async('arraybuffer'))]))
  zip.file('manifest.json', JSON.stringify(Object.fromEntries(hashes), null, 2))
  const bytes = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
  return new Blob([bytes], { type: 'application/zip' })
}
