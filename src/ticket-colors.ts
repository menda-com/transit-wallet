import { transport, type Ticket } from './model'

export interface AirlineAppearance {
  background: string
  text: string
}

function hexColor(value: string | undefined) {
  if (!value) return undefined
  if (/^#[0-9a-f]{6}$/i.test(value)) return value
  if (/^#[0-9a-f]{3}$/i.test(value)) return '#' + [...value.slice(1)].map(digit => digit.repeat(2)).join('')
  return undefined
}

function luminance(color: string) {
  const channels = [1, 3, 5].map(index => {
    const value = Number.parseInt(color.slice(index, index + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

export function ticketColors(ticket: Ticket, appearance?: AirlineAppearance) {
  const airlineBackground = hexColor(appearance?.background)
  const color = airlineBackground ?? hexColor(ticket.brandColor) ?? transport[ticket.transportType].color
  const baseLuminance = luminance(color)

  function legibleText(value?: string) {
    const candidate = hexColor(value)
    if (!candidate) return undefined
    const textLuminance = luminance(candidate)
    const contrast = (Math.max(baseLuminance, textLuminance) + 0.05) / (Math.min(baseLuminance, textLuminance) + 0.05)
    return contrast >= 4.5 ? candidate : undefined
  }

  const ink = legibleText(airlineBackground ? appearance?.text : ticket.foregroundColor)
    ?? (baseLuminance > 0.179 ? '#000000' : '#ffffff')

  return {
    color,
    ink,
    labelInk: airlineBackground ? ink : legibleText(ticket.labelColor) ?? ink,
    airlinePalette: Boolean(airlineBackground),
  }
}
