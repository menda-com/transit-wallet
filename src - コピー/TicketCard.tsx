import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent } from 'react'
import { ArrowRight, BusFront, ChevronLeft, ChevronRight, Ellipsis, Plane, Ship, Ticket as TicketIcon, TrainFront } from 'lucide-react'
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion } from 'motion/react'
import type { LocationInfo, Ticket, TransportType } from './model'
import { ticketDate, ticketDay, ticketPlace, ticketService, transport } from './model'
import { AirlineBrand } from './AirlineBrand'
import { resolveAirlineBrand } from './airline-logos'
import { airportPlace } from './airports'
import { ticketColors } from './ticket-colors'
import './ticket.css'

export const transportIcons = {
  air: Plane,
  train: TrainFront,
  ferry: Ship,
  bus: BusFront,
  other: TicketIcon,
} satisfies Record<TransportType, typeof Plane>

type Direction = -1 | 1

export interface TicketCardProps {
  ticket: Ticket
  expanded?: boolean
  onToggle?: () => void
  onContext?: () => void
  onNavigate?: (direction: Direction) => void
  canPrevious?: boolean
  canNext?: boolean
  logoUrl?: string
}

interface PointerStart {
  id: number
  x: number
  y: number
  startedAt: number
  axis?: 'x' | 'y' | 'cancelled'
}

const spring = { type: 'spring', stiffness: 340, damping: 32, mass: 0.8 } as const

function displayTime(value?: string) {
  return value?.match(/(?:T|^|\s)(\d{1,2}:\d{2})/)?.[1] || ''
}

function arrivalTime(ticket: Ticket) {
  const time = displayTime(ticket.arrivalDateTime)
  const departureDay = ticket.departureDateTime?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] || ticket.travelDate
  const arrivalDay = ticket.arrivalDateTime?.match(/^\d{4}-\d{2}-\d{2}/)?.[0]
  if (!time || !departureDay || !arrivalDay) return time
  const dayDifference = (Date.parse(arrivalDay) - Date.parse(departureDay)) / 86_400_000
  if (dayDifference === 1) return `翌日 ${time}`
  if (dayDifference > 1) return `+${dayDifference}日 ${time}`
  if (dayDifference === -1) return `前日 ${time}`
  if (dayDifference < -1) return `${dayDifference}日 ${time}`
  return time
}

function TicketPlace({ location }: { location: LocationInfo }) {
  const place = ticketPlace(location)
  const subtitle = location.subtitle || (location.name === place ? '' : location.name)
  return (
    <span className="ticket-card__place">
      <strong data-code={location.code ? '' : undefined} data-long={place.length > 7 ? '' : undefined}>{place}</strong>
      {subtitle && <small>{subtitle}</small>}
    </span>
  )
}

const statusLabels = { planned: '予定', completed: '利用済み', cancelled: 'キャンセル', unknown: '' }
const signatureLabels = { verified: '署名検証済み', unverified: '署名未検証', invalid: '署名不正', none: '署名なし' }

function TicketDetails({
  ticket, onNavigate, canPrevious, canNext, id, labelId,
}: Pick<TicketCardProps, 'ticket' | 'onNavigate' | 'canPrevious' | 'canNext'> & { id: string; labelId: string }) {
  const departure = displayTime(ticket.departureDateTime)
  const arrival = arrivalTime(ticket)
  const Icon = transportIcons[ticket.transportType]
  const fields = [
    ['CAR', ticket.carNumber],
    ['SEAT', ticket.seatNumber],
    ['CLASS', ticket.travelClass],
    ['CABIN', ticket.cabin],
    ['GATE', ticket.gate],
    ['TERMINAL', ticket.terminal],
    ['PLATFORM', ticket.platform],
    ['路線', ticket.routeName],
    ['車両・機材', ticket.vehicleModel],
    ['車両・機体番号', ticket.vehicleIdentifier],
    ['実際の出発', displayTime(ticket.departureActual)],
    ['実際の到着', displayTime(ticket.arrivalActual)],
    ['所要時間', ticket.durationMinutes === undefined ? undefined : `${ticket.durationMinutes} 分`],
    ['移動距離', ticket.distanceKm === undefined ? undefined : `${ticket.distanceKm.toLocaleString('ja-JP')} km`],
    ['運賃', ticket.price === undefined ? undefined : `${ticket.price.toLocaleString('ja-JP')} ${ticket.currency || ''}`],
  ].filter(([, value]) => value)
  const archiveLabels = [
    'ARCHIVED PASS',
    ticket.isDemo ? 'サンプル' : '個人用移動記録',
    statusLabels[ticket.travelStatus],
    ticket.signatureStatus && signatureLabels[ticket.signatureStatus],
  ].filter(Boolean)

  return (
    <div className="ticket-card__details-inner" id={id} role="region" aria-labelledby={labelId}>
      {(departure || arrival) && (
        <div className="ticket-card__times">
          <div><small>DEPARTURE</small><strong>{departure || '—'}</strong></div>
          <Icon aria-hidden="true" size={17} strokeWidth={1.65} />
          <div><small>ARRIVAL</small><strong>{arrival || '—'}</strong></div>
        </div>
      )}
      {fields.length > 0 && (
        <dl className="ticket-card__fields">
          {fields.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {ticket.notes && <p className="ticket-card__notes">{ticket.notes}</p>}
      <div className="ticket-card__details-footer">
        <span>{archiveLabels.join(' / ')}</span>
        {onNavigate && (canPrevious !== false || canNext !== false) && (
          <div className="ticket-card__navigation">
            <button type="button" aria-label="前のチケット" disabled={canPrevious === false} onClick={() => onNavigate(-1)}>
              <ChevronLeft aria-hidden="true" size={17} />
            </button>
            <button type="button" aria-label="次のチケット" disabled={canNext === false} onClick={() => onNavigate(1)}>
              <ChevronRight aria-hidden="true" size={17} />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export function TicketCard({
  ticket, expanded = false, onToggle, onContext, onNavigate, canPrevious, canNext, logoUrl,
}: TicketCardProps) {
  const reducedMotion = useReducedMotion()
  const translateX = useMotionValue(0)
  const translateY = useMotionValue(0)
  const labelId = useId()
  const detailsId = useId()
  const pointer = useRef<PointerStart | null>(null)
  const longPress = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const suppressClick = useRef(false)
  const [brokenLogo, setBrokenLogo] = useState<string>()
  const Icon = transportIcons[ticket.transportType]
  const departure = displayTime(ticket.departureDateTime)
  const service = ticketService(ticket)
  const airline = ticket.transportType === 'air' ? resolveAirlineBrand(ticket, logoUrl) : undefined
  const { color, ink, labelInk, airlinePalette } = ticketColors(ticket, airline?.appearance)
  const operator = airline?.name || ticket.operatorName || transport[ticket.transportType].label
  const origin = airline ? airportPlace(ticket.origin) : ticket.origin
  const destination = airline ? airportPlace(ticket.destination) : ticket.destination
  const rawDate = ticketDay(ticket)
  const date = ticketDate(ticket)

  useEffect(() => () => window.clearTimeout(longPress.current), [])

  function stopPress() {
    window.clearTimeout(longPress.current)
    longPress.current = undefined
  }

  function startPointer(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return
    stopPress()
    suppressClick.current = false
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, startedAt: performance.now() }
    if (onContext) {
      longPress.current = window.setTimeout(() => {
        suppressClick.current = true
        onContext()
      }, 500)
    }
    if (expanded) event.currentTarget.setPointerCapture(event.pointerId)
  }

  function movePointer(event: PointerEvent<HTMLButtonElement>) {
    const start = pointer.current
    if (!start || start.id !== event.pointerId || suppressClick.current) return

    const x = event.clientX - start.x
    const y = event.clientY - start.y
    if (!start.axis && Math.hypot(x, y) > 8) {
      stopPress()
      start.axis = expanded ? (Math.abs(x) > Math.abs(y) ? 'x' : 'y') : 'cancelled'
    }
    if (reducedMotion) return
    if (start.axis === 'x' && onNavigate && (x < 0 ? canNext !== false : canPrevious !== false)) {
      translateX.set(x * 0.65)
    }
    if (start.axis === 'y') translateY.set(Math.max(0, y) * 0.83)
  }

  function finishPointer(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    const start = pointer.current
    if (!start || start.id !== event.pointerId) return
    stopPress()
    pointer.current = null
    animate(translateX, 0, reducedMotion ? { duration: 0 } : spring)
    animate(translateY, 0, reducedMotion ? { duration: 0 } : spring)
    if (cancelled || !start.axis) return

    suppressClick.current = true
    if (!expanded) return
    const x = event.clientX - start.x
    const y = event.clientY - start.y
    const seconds = Math.max(0.015, (performance.now() - start.startedAt) / 1000)
    if (start.axis === 'y' && (y > 90 || (y > 23 && y / seconds > 700))) {
      onToggle?.()
    }
    if (start.axis === 'x' && (Math.abs(x) > 65 || (Math.abs(x) > 24 && Math.abs(x) / seconds > 610))) {
      const direction = x < 0 ? 1 : -1
      if (direction === 1 ? canNext !== false : canPrevious !== false) onNavigate?.(direction)
    }
  }

  function handlePress(event: MouseEvent<HTMLButtonElement>) {
    if (suppressClick.current && event.detail !== 0) {
      suppressClick.current = false
      return
    }
    onToggle?.()
  }

  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (onContext && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault()
      onContext()
    }
    if (!expanded) return
    if (event.key === 'Escape') {
      event.stopPropagation()
      onToggle?.()
    }
    if (onNavigate && event.key === 'ArrowLeft' && canPrevious !== false) {
      event.preventDefault()
      onNavigate(-1)
    }
    if (onNavigate && event.key === 'ArrowRight' && canNext !== false) {
      event.preventDefault()
      onNavigate(1)
    }
  }

  const face = (
    <>
      <span className="ticket-card__topline">
        {airline ? <AirlineBrand name={airline.name} assetUrl={airline.assetUrl} passLogoUrl={airline.passLogoUrl} /> : (
          <span className="ticket-card__operator">
            {logoUrl && brokenLogo !== logoUrl ? (
              <img className="ticket-card__logo" src={logoUrl} alt="" onError={() => setBrokenLogo(logoUrl)} />
            ) : (
              <span className="ticket-card__mark"><Icon aria-hidden="true" size={15} strokeWidth={1.75} /></span>
            )}
            <span className="ticket-card__operator-name">{operator}</span>
          </span>
        )}
        {date && <time className="ticket-card__date" dateTime={rawDate}>{date}</time>}
      </span>
      <span className="ticket-card__route">
        <TicketPlace location={origin} />
        <span className="ticket-card__direction"><ArrowRight aria-hidden="true" size={17} strokeWidth={1.65} /></span>
        <TicketPlace location={destination} />
      </span>
      <span className="ticket-card__footer">
        <span className="ticket-card__service">{service || transport[ticket.transportType].label}</span>
        {departure && <span className="ticket-card__departure">{departure} 発</span>}
      </span>
    </>
  )
  const style = { '--card-color': color, '--card-ink': ink, '--card-label-ink': labelInk } as CSSProperties

  return (
    <motion.article
      className="ticket-card"
      data-airline-palette={airlinePalette ? '' : undefined}
      data-expanded={expanded ? '' : undefined}
      data-context={onContext ? '' : undefined}
      style={{ ...style, x: translateX, y: translateY }}
    >
      <div className="ticket-card__header">
        {onToggle ? (
          <motion.button
            className="ticket-card__face"
            type="button"
            id={labelId}
            aria-label={`${operator}、${ticketPlace(origin)}から${ticketPlace(destination)}、${expanded ? '詳細を閉じる' : '詳細を表示'}`}
            aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined}
            whileTap={reducedMotion ? undefined : { scale: 0.989 }}
            transition={spring}
            onClick={handlePress}
            onKeyDown={handleKey}
            onPointerDown={startPointer}
            onPointerMove={movePointer}
            onPointerUp={event => finishPointer(event)}
            onPointerCancel={event => finishPointer(event, true)}
            onPointerLeave={event => { if (!expanded) finishPointer(event, true) }}
            onContextMenu={event => {
              if (!onContext) return
              event.preventDefault()
              stopPress()
              if (!suppressClick.current) onContext()
              suppressClick.current = true
            }}
          >
            {face}
          </motion.button>
        ) : <div className="ticket-card__face" id={labelId}>{face}</div>}
        {onContext && (
          <button className="ticket-card__menu" type="button" onClick={onContext} aria-label={`${operator}のチケット操作`}>
            <Ellipsis aria-hidden="true" size={19} strokeWidth={2} />
          </button>
        )}
      </div>
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            className="ticket-card__details"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={reducedMotion ? { duration: 0 } : { height: spring, opacity: { duration: 0.16 } }}
          >
            <TicketDetails ticket={ticket} id={detailsId} labelId={labelId} onNavigate={onNavigate} canPrevious={canPrevious} canNext={canNext} />
          </motion.div>
        )}
      </AnimatePresence>
    </motion.article>
  )
}

export default TicketCard
