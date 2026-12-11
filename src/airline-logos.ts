import catalog from './assets/airline-logos/airlines.json'
import { normalizeAirlineCode, type Ticket } from './model'
import type { AirlineAppearance } from './ticket-colors'

interface Airline {
  name: string
  file?: string
  usePassLogo?: boolean
  aliases?: string[]
  codes?: string[]
  appearance?: AirlineAppearance
}

const airlines: Airline[] = catalog
const logoFiles = import.meta.glob<string>('./assets/airline-logos/*.svg', {
  eager: true,
  import: 'default',
  query: '?url&no-inline',
})

const names = new Map<string, Airline>()
const codes = new Map<string, Airline>()

function normalizeName(name: string) {
  return name.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')
}

for (const airline of airlines) {
  const aliases = [airline.name, ...(airline.aliases ?? []), ...(airline.codes ?? [])]
  for (const alias of aliases) names.set(normalizeName(alias), airline)
  for (const code of airline.codes ?? []) {
    const normalized = normalizeAirlineCode(code)
    if (normalized) codes.set(normalized, airline)
  }
}

function flightPrefix(number: string | undefined) {
  return number?.normalize('NFKC').toUpperCase().trim()
    .match(/^([A-Z]{3}|[A-Z][A-Z0-9]|[0-9][A-Z])[\s-]*\d{1,4}[A-Z]?$/)?.[1]
}

export function resolveAirlineBrand(
  ticket: Pick<Ticket, 'operatorName' | 'airlineCode' | 'serviceNumber' | 'serviceName'>,
  passLogoUrl?: string,
) {
  const code = normalizeAirlineCode(ticket.airlineCode) ?? flightPrefix(ticket.serviceNumber || ticket.serviceName)
  const airline = names.get(normalizeName(ticket.operatorName)) ?? (code ? codes.get(code) : undefined)
  return {
    name: airline?.name || ticket.operatorName.trim(),
    assetUrl: airline?.file ? logoFiles['./assets/airline-logos/' + airline.file] : undefined,
    passLogoUrl: airline?.usePassLogo === false ? undefined : passLogoUrl,
    appearance: airline?.appearance,
  }
}

export function ticketOperatorName(ticket: Ticket) {
  return ticket.transportType === 'air' ? resolveAirlineBrand(ticket).name : ticket.operatorName
}
