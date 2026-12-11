import airportNames from './assets/airports.json'
import type { LocationInfo } from './model'

const airports: Record<string, string> = airportNames

function airportCode(value: string) {
  const normalized = value.normalize('NFKC').trim().toUpperCase()
  return /^[A-Z]{3}$/.test(normalized) ? normalized : undefined
}

export function airportPlace(location: LocationInfo): LocationInfo {
  const code = airportCode(location.code?.trim() || location.name)
  if (!code) return location

  const name = location.name.trim()
  const subtitle = location.subtitle?.trim()
  return {
    ...location,
    code,
    name: name && !airportCode(name) ? name : airports[code] || code,
    subtitle: subtitle && !airportCode(subtitle) ? subtitle : undefined,
  }
}
