import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react'
import {
  ArrowRight, BusFront, ChevronDown, ChevronRight, Focus, MapPin,
  Minus, Plane, Plus, Ship, TrainFront, Waypoints,
} from 'lucide-react'
import { ticketDate, ticketPlace, ticketRoute, ticketService, transport, transportTypes } from './model'
import type { Ticket, TransportType, Trip } from './model'
import { ticketOperatorName } from './airline-logos'
import { ticketCoordinates, ticketDistance } from './geography'
import './insights.css'

type Point = [x: number, y: number]
type View = { x: number; y: number; width: number }
type LocatedRoute = { ticket: Ticket; from: Point; to: Point }
type ModeFilter = 'all' | TransportType

interface InsightsProps {
  tickets: Ticket[]
  onOpen: (id: string) => void
  trips?: Trip[]
}

const modeIcons = {
  air: Plane, train: TrainFront, ferry: Ship, bus: BusFront, other: Waypoints,
}

const modeOptions = ['all', ...transportTypes] as const
const number = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 })
const japanView = { x: 135, y: -35, width: 26 }
const degree = Math.PI / 180

const wrap = (x: number) => ((x + 180) % 360 + 360) % 360 - 180
const near = (x: number, reference: number) => reference + wrap(x - reference)
const yearOf = (ticket: Ticket) => ticketDate(ticket).slice(0, 4)
const validYears = (tickets: Ticket[]) =>
  [...new Set(tickets.map(yearOf).filter(year => /^\d{4}$/.test(year)))].sort().reverse()

function locatedRoutes(tickets: Ticket[]): LocatedRoute[] {
  return tickets.flatMap(ticket => {
    const route = ticketCoordinates(ticket)
    return route ? [{ ticket, ...route }] : []
  })
}

function fit(routes: LocatedRoute[]): View {
  if (!routes.length) return japanView
  const reference = routes[0].from[0]
  let west = Infinity, east = -Infinity, north = Infinity, south = -Infinity
  for (const route of routes) {
    for (const [x, y] of projectedRoute(route, reference)) {
      west = Math.min(west, x)
      east = Math.max(east, x)
      north = Math.min(north, y)
      south = Math.max(south, y)
    }
  }
  return {
    x: wrap((west + east) / 2),
    y: (north + south) / 2,
    width: Math.min(360, Math.max(.12, (east - west) * 1.48, (south - north) * 2.6)),
  }
}

function sphere([x, y]: Point) {
  const longitude = x * degree
  const latitude = -y * degree
  return [Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude)]
}

function coordinatesBetween(from: Point, to: Point): Point[] {
  const a = sphere(from)
  const b = sphere(to)
  const angle = Math.acos(Math.max(-1, Math.min(1, a.reduce((sum, value, i) => sum + value * b[i], 0))))
  const sinAngle = Math.sin(angle)
  if (sinAngle < 0.000001) return [from, to]
  return Array.from({ length: 32 }, (_, i) => {
    const progress = i / 31
    const firstWeight = Math.sin((1 - progress) * angle) / sinAngle
    const secondWeight = Math.sin(progress * angle) / sinAngle
    const [x, y, z] = a.map((component, index) => firstWeight * component + secondWeight * b[index])
    return [Math.atan2(y, x) / degree, -Math.atan2(z, Math.hypot(x, y)) / degree]
  })
}

function projectedRoute(route: LocatedRoute, reference: number): Point[] {
  const points = route.ticket.transportType === 'air'
    ? coordinatesBetween(route.from, route.to)
    : [route.from, route.to]
  return points.reduce<Point[]>((result, [x, y]) => {
    result.push([near(x, result.at(-1)?.[0] ?? reference), y])
    return result
  }, [])
}

type RouteLabel = { point: Point; label: string; color: string }
type Box = { left: number; right: number; top: number; bottom: number }

function placeLabels(labels: RouteLabel[], map: Box, unit: number) {
  const occupied: Box[] = []
  return labels.map(({ point, label, color }) => {
    const [x, y] = point
    const name = label.length > 14 ? label.slice(0, 13) + '…' : label
    const width = [...name].reduce((total, letter) => total + (letter.charCodeAt(0) > 127 ? 11 : 7), 0) * unit
    const candidates = [[8, -7, false], [-8, -7, true], [8, 15, false], [-8, 15, true]] as const
    const placement = candidates.flatMap(([offsetX, offsetY, alignRight]) => {
      const labelX = x + offsetX * unit
      const labelY = y + offsetY * unit
      const left = alignRight ? labelX - width : labelX
      const box = { left, right: left + width, top: labelY - 10 * unit, bottom: labelY + 3 * unit }
      if (box.left < map.left || box.right > map.right || box.top < map.top || box.bottom > map.bottom) return []
      if (occupied.some(item => item.left < box.right && item.right > box.left
        && item.top < box.bottom && item.bottom > box.top)) return []
      return [{ labelX, labelY, alignRight, box }]
    })[0]
    if (placement) occupied.push(placement.box)
    return { point, name, color, placement }
  })
}

function YearSelect({ year, tickets, onChange }: {
  year: string; tickets: Ticket[]; onChange: (year: string) => void
}) {
  return (
    <label className="insights-select">
      <select aria-label="対象年" value={year} onChange={event => onChange(event.target.value)}>
        <option value="">すべての年</option>
        {validYears(tickets).map(option => <option key={option} value={option}>{option}年</option>)}
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </label>
  )
}

function useMapGestures(original: View) {
  const [view, setView] = useState(original)
  const [size, setSize] = useState({ width: 800, height: 432 })
  const [dragging, setDragging] = useState(false)
  const mapRef = useRef<SVGSVGElement>(null)
  const pointers = useRef(new Map<number, Point>())
  const movement = useRef(0)
  const activeRoute = useRef<string | undefined>(undefined)

  useEffect(() => setView(original), [original])
  useEffect(() => {
    if (!mapRef.current) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) setSize({ width, height })
    })
    observer.observe(mapRef.current)
    return () => observer.disconnect()
  }, [])

  function transform(dx: number, dy: number, scale: number, anchorX = 0, anchorY = 0) {
    setView(current => {
      const width = Math.min(360, Math.max(.025, current.width * scale))
      return {
        width,
        x: wrap(current.x - dx * current.width + anchorX * (current.width - width)),
        y: Math.min(88, Math.max(-88, current.y - dy * current.width + anchorY * (current.width - width))),
      }
    })
  }

  function pointerDown(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return
    if (!pointers.current.size) {
      movement.current = 0
      activeRoute.current = (event.target as Element).closest('[data-route]')?.getAttribute('data-route') || undefined
    }
    pointers.current.set(event.pointerId, [event.clientX, event.clientY])
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function pointerMove(event: PointerEvent<SVGSVGElement>) {
    const previous = pointers.current.get(event.pointerId)
    if (!previous) return
    const next: Point = [event.clientX, event.clientY]
    const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1]
    const bounds = event.currentTarget.getBoundingClientRect()
    pointers.current.set(event.pointerId, next)
    movement.current += Math.hypot(next[0] - previous[0], next[1] - previous[1])
    if (movement.current <= 3 && !other) return
    setDragging(true)
    if (other) {
      const before = Math.hypot(previous[0] - other[0], previous[1] - other[1])
      const after = Math.hypot(next[0] - other[0], next[1] - other[1])
      if (before < 2 || after < 2) return
      transform(
        (next[0] - previous[0]) / (bounds.width * 2),
        (next[1] - previous[1]) / (bounds.width * 2),
        before / after,
        ((previous[0] + other[0]) / 2 - bounds.left - bounds.width / 2) / bounds.width,
        ((previous[1] + other[1]) / 2 - bounds.top - bounds.height / 2) / bounds.width,
      )
      return
    }
    transform((next[0] - previous[0]) / bounds.width, (next[1] - previous[1]) / bounds.width, 1)
  }

  function pointerEnd(event: PointerEvent<SVGSVGElement>) {
    const select = event.type === 'pointerup' && movement.current <= 3 && pointers.current.size === 1
    pointers.current.delete(event.pointerId)
    if (pointers.current.size === 0) setDragging(false)
    return select ? activeRoute.current : undefined
  }

  function keyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (event.target !== event.currentTarget) return
    const moves: Record<string, [number, number, number]> = {
      ArrowLeft: [.11, 0, 1], ArrowRight: [-.11, 0, 1],
      ArrowUp: [0, .11, 1], ArrowDown: [0, -.11, 1],
      '+': [0, 0, .75], '=': [0, 0, .75], '-': [0, 0, 1 / .75],
    }
    if (event.key === 'Home') setView(original)
    else if (moves[event.key]) transform(...moves[event.key])
    else return
    event.preventDefault()
  }

  return { view, size, mapRef, dragging, pointerDown, pointerMove, pointerEnd, keyDown,
    zoom: (factor: number) => transform(0, 0, factor), reset: () => setView(original) }
}

function RouteMap({ routes, selected, onSelect }: {
  routes: LocatedRoute[]; selected: string | null; onSelect: (id: string) => void
}) {
  const initial = useMemo(() => fit(routes), [routes])
  const map = useMapGestures(initial)
  const { view, size } = map
  const height = view.width * size.height / size.width
  const left = view.x - view.width / 2
  const top = view.y - height / 2
  const unit = view.width / size.width
  const currentRoutes = useMemo(() => {
    return routes.map(route => ({ ...route, points: projectedRoute(route, view.x) }))
  }, [routes, view.x])
  const selectedRoute = currentRoutes.find(route => route.ticket.id === selected)
  const routeLabels = selectedRoute ? [selectedRoute] : currentRoutes
  const labels = new Map<string, RouteLabel>()
  for (const route of routeLabels) {
    const places = [[route.points[0], ticketPlace(route.ticket.origin)],
      [route.points[route.points.length - 1], ticketPlace(route.ticket.destination)]] as const
    for (const [point, label] of places) {
      const key = point.map(value => value.toFixed(3)).join(',')
      labels.set(key, { point, label, color: transport[route.ticket.transportType].color })
    }
  }
  const placedLabels = placeLabels([...labels.values()].slice(0, 24), {
    left: left + 4 * unit, right: left + view.width - 4 * unit,
    top: top + 4 * unit, bottom: top + height - 4 * unit,
  }, unit)

  return (
    <div className="route-map">
      <svg
        ref={map.mapRef}
        className={map.dragging ? 'route-map-dragging' : undefined}
        viewBox={`${left} ${top} ${view.width} ${height}`}
        aria-label="移動経路地図"
        tabIndex={0}
        onPointerDown={map.pointerDown}
        onPointerMove={map.pointerMove}
        onPointerUp={event => {
          const route = map.pointerEnd(event)
          if (route) onSelect(route)
        }}
        onPointerCancel={map.pointerEnd}
        onKeyDown={map.keyDown}
      >
        <defs>
          <g id="transit-natural-earth-land">
            {landPaths.map((path, index) => <path key={index} d={path} vectorEffect="non-scaling-stroke" />)}
          </g>
        </defs>
        <g className="route-map-land" aria-hidden="true">
          {[-360, 0, 360].map(x => <use key={x} x={x} href="#transit-natural-earth-land" />)}
        </g>
        {currentRoutes.map(({ ticket, points }) => {
          const path = points.map(([x, y], index) => `${index ? 'L' : 'M'}${x},${y}`).join('')
          const color = transport[ticket.transportType].color
          return (
            <g key={ticket.id} data-route={ticket.id} className="route-map-line">
              <path d={path} stroke={color} strokeOpacity={selected && selected !== ticket.id ? .28 : .9}
                strokeWidth={selected === ticket.id ? 4 : 2.4} vectorEffect="non-scaling-stroke" fill="none" />
              <path d={path} stroke="transparent" strokeWidth={22} vectorEffect="non-scaling-stroke" fill="none" />
            </g>
          )
        })}
        <g aria-hidden="true" pointerEvents="none">
          {[...labels.values()].map(({ point: [x, y], color }, index) =>
            <circle key={index} cx={x} cy={y} r={4 * unit} fill={color} stroke="white" strokeWidth={1.7 * unit} />)}
        </g>
        {placedLabels.map(({ name, placement }, index) => (
          <g key={index} className="route-map-label" aria-hidden="true" pointerEvents="none">
            {placement && (
              <text x={placement.labelX} y={placement.labelY} textAnchor={placement.alignRight ? 'end' : 'start'}
                fontSize={Math.max(.001, unit * 11)} paintOrder="stroke" strokeWidth={3 * unit}>{name}</text>
            )}
          </g>
        ))}
      </svg>
      <div className="route-map-controls" aria-label="地図表示">
        <button type="button" aria-label="拡大" disabled={view.width <= .025} onClick={() => map.zoom(.68)}>
          <Plus size={19} />
        </button>
        <button type="button" aria-label="縮小" disabled={view.width >= 360} onClick={() => map.zoom(1 / .68)}>
          <Minus size={19} />
        </button>
        <button type="button" aria-label="経路全体に戻す" onClick={map.reset}>
          <Focus size={17} />
        </button>
      </div>
      <a className="route-map-credit" href="https://www.naturalearthdata.com/" target="_blank" rel="noreferrer">
        Natural Earth
      </a>
    </div>
  )
}

export function MapPage({ tickets, trips = [], onOpen }: InsightsProps) {
  const [mode, setMode] = useState<ModeFilter>('all')
  const [year, setYear] = useState('')
  const [tripId, setTripId] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const filtered = useMemo(() => tickets.filter(ticket => (mode === 'all' || ticket.transportType === mode)
    && (!year || yearOf(ticket) === year) && (!tripId || ticket.tripId === tripId))
    .sort((a, b) => ticketDate(b).localeCompare(ticketDate(a))), [tickets, mode, year, tripId])
  const routes = useMemo(() => locatedRoutes(filtered), [filtered])
  const routeIds = useMemo(() => new Set(routes.map(route => route.ticket.id)), [routes])
  const activeRoute = selected && routeIds.has(selected) ? selected : null
  const activeTicket = activeRoute ? filtered.find(ticket => ticket.id === activeRoute) : undefined
  const activeDistance = activeTicket && ticketDistance(activeTicket)

  function selectRoute(id: string) {
    setSelected(current => current === id ? null : id)
  }

  return (
    <div className="insights-page">
      <header className="insights-header">
        <div><p className="insights-kicker">移動経路</p><h1>Map</h1></div>
        <div className="insights-controls">
          {trips.length > 0 && (
            <label className="insights-select">
              <select aria-label="旅行グループ" value={tripId} onChange={event => setTripId(event.target.value)}>
                <option value="">すべての旅行</option>
                {trips.map(trip => <option key={trip.id} value={trip.id}>{trip.name}</option>)}
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </label>
          )}
          <YearSelect year={year} tickets={tickets} onChange={setYear} />
        </div>
      </header>
      <div className="insights-filter" role="group" aria-label="地図の交通手段">
        {modeOptions.filter(option => option !== 'other' || tickets.some(ticket => ticket.transportType === 'other'))
          .map(option => (
            <button type="button" key={option} aria-pressed={mode === option} onClick={() => setMode(option)}>
              {option === 'all' ? 'すべて' : transport[option].label}
            </button>
          ))}
      </div>
      <RouteMap routes={routes} selected={activeRoute} onSelect={selectRoute} />
      <p className="insights-caption">地図の線は出発地と到着地を結ぶ概略区間です。</p>
      {activeTicket && (
        <button type="button" className="route-selected" onClick={() => onOpen(activeTicket.id)}>
          <MapPin size={17} aria-hidden="true" />
          <span><strong>{ticketRoute(activeTicket)}</strong><small>{ticketOperatorName(activeTicket)}{activeDistance && ` / ${number.format(activeDistance.km)} km`}</small></span>
          <span>詳細 <ArrowRight size={14} aria-hidden="true" /></span>
        </button>
      )}
      <section className="route-collection" aria-label="移動区間">
        <div className="insights-section-header"><h2>移動区間</h2><span>{routes.length}件を表示</span></div>
        {filtered.length > 0 ? (
          <ul className="route-list">
            {filtered.map(ticket => {
              const Icon = modeIcons[ticket.transportType]
              const hasCoordinates = routeIds.has(ticket.id)
              const active = activeRoute === ticket.id
              return (
                <li key={ticket.id} className={active ? 'route-list-active' : ''}>
                  <button type="button" className="route-list-main" aria-pressed={hasCoordinates ? active : undefined}
                    onClick={() => hasCoordinates ? selectRoute(ticket.id) : onOpen(ticket.id)}>
                    <span className="insights-mode-icon" style={{ '--mode-color': transport[ticket.transportType].color } as CSSProperties}>
                      <Icon size={18} strokeWidth={1.7} />
                    </span>
                    <span className="route-list-content">
                      <strong>{ticketRoute(ticket)}</strong>
                      <small>{[ticketOperatorName(ticket), ticketService(ticket), ticket.isDemo && 'サンプル'].filter(Boolean).join(' · ')}</small>
                    </span>
                    <small className="route-status">{hasCoordinates ? ticketDate(ticket) : '座標未登録'}</small>
                  </button>
                  <button className="route-list-open" type="button" aria-label={`${ticketRoute(ticket)}の詳細`}
                    onClick={() => onOpen(ticket.id)}><ChevronRight size={17} /></button>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="insights-empty"><MapPin size={26} strokeWidth={1.5} /><p>該当する移動区間がありません</p></div>
        )}
      </section>
    </div>
  )
}

const distanceMethods = { actual: '実測', route: '経路距離', geodesic: '直線距離', manual: '手入力' }

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)

function counts(values: string[]) {
  const items = new Map<string, number>()
  for (const value of values.filter(Boolean)) items.set(value, (items.get(value) || 0) + 1)
  return [...items].sort(([nameA, countA], [nameB, countB]) => countB - countA || nameA.localeCompare(nameB, 'ja'))
}

function StatsRank({ title, items }: { title: string; items: Array<[string, number]> }) {
  if (!items.length) return
  return <section className="insights-summary">
    <h2>{title}</h2>
    <ul>{items.map(([name, count]) => <li key={name}><span>{name}</span><strong>{number.format(count)}</strong></li>)}</ul>
  </section>
}

export function StatisticsPage({ tickets, onOpen }: InsightsProps) {
  const [year, setYear] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const records = tickets.filter(ticket => !ticket.isDemo)
  const current = records.filter(ticket => !year || yearOf(ticket) === year)
  const completed = current.filter(ticket => ticket.travelStatus === 'completed')
  const planned = current.filter(ticket => ticket.travelStatus === 'planned')
  const unknown = current.filter(ticket => ticket.travelStatus === 'unknown')
  const eligible = current.filter(ticket => ticket.travelStatus === 'completed'
    || (ticket.transportType === 'air' && ticket.travelStatus === 'unknown'))
  const flightRoutes = useMemo(() => locatedRoutes(tickets.filter(ticket => !ticket.isDemo
    && ticket.transportType === 'air' && (!year || yearOf(ticket) === year)
    && (ticket.travelStatus === 'completed' || ticket.travelStatus === 'unknown'))), [tickets, year])
  const distance = eligible.flatMap(ticket => {
    const estimate = ticketDistance(ticket)
    return estimate ? [{ ticket, ...estimate }] : []
  })
  const timed = completed.filter(ticket => positive(ticket.durationMinutes))
  const distanceTotal = sum(distance.map(item => item.km))
  const duration = Math.round(sum(timed.map(ticket => ticket.durationMinutes!)))
  const modeTotals = transportTypes.map(mode => ({
    mode, completed: completed.filter(ticket => ticket.transportType === mode).length,
    km: sum(distance.filter(item => item.ticket.transportType === mode).map(item => item.km)),
  }))
  const months = Array.from({ length: 12 }, (_, index) => {
    const month = String(index + 1).padStart(2, '0')
    const monthTickets = distance.filter(item => ticketDate(item.ticket).slice(5, 7) === month)
    return { month, known: monthTickets.length > 0, km: sum(monthTickets.map(item => item.km)) }
  })
  const monthlyMaximum = Math.max(1, ...months.map(month => month.km))
  const prices = new Map<string, number>()
  for (const ticket of completed) {
    if (!positive(ticket.price) || !ticket.currency?.trim()) continue
    const currency = ticket.currency.toUpperCase().trim()
    prices.set(currency, (prices.get(currency) ?? 0) + ticket.price)
  }
  const formatPrice = (currency: string, price: number) => /^[A-Z]{3}$/.test(currency)
    ? new Intl.NumberFormat('ja-JP', { style: 'currency', currency }).format(price)
    : `${number.format(price)} ${currency}`
  const methods = [...new Set(distance.map(item => item.method).filter(value => !!value))]
  const airports = new Set(completed.filter(ticket => ticket.transportType === 'air')
    .flatMap(ticket => [ticket.origin, ticket.destination].map(place => place.code || place.name)).filter(Boolean))
  const stations = new Set(completed.filter(ticket => ticket.transportType === 'train')
    .flatMap(ticket => [ticket.origin, ticket.destination].map(place => place.code || place.name)).filter(Boolean))
  const routes = new Set(completed.filter(ticket => ticket.transportType === 'train')
    .map(ticket => ticket.routeName).filter(Boolean))
  const premium = completed.filter(ticket => /グリーン|グランクラス|ビジネス|ファースト|特等|上級|business|first class/i.test(ticket.travelClass || ''))

  const unknownCoordinates = eligible.filter(ticket => ticket.transportType === 'air').length - flightRoutes.length
  const activeFlight = flightRoutes.find(route => route.ticket.id === selected)?.ticket
  const activeDistance = activeFlight && ticketDistance(activeFlight)

  return (
    <div className="insights-page">
      <header className="insights-header">
        <div><p className="insights-kicker">YOUR JOURNEY</p><h1>Statistics</h1></div>
        <YearSelect year={year} tickets={records} onChange={setYear} />
      </header>
      <section className="insights-distance" aria-label="総移動距離">
        <p className="distance-heading">総移動距離</p>
        <div className="distance-total">
          {distance.length ? <><strong>{number.format(distanceTotal)}</strong><span>km</span></> : <strong>—</strong>}
        </div>
        {distanceTotal > 0 && (
          <>
            <div className="distance-bar" role="img" aria-label="交通手段別の距離の内訳">
              {modeTotals.filter(mode => mode.km > 0).map(mode => <span key={mode.mode}
                style={{ width: `${(mode.km / distanceTotal) * 100}%`, background: transport[mode.mode].color }} />)}
            </div>
            <div className="distance-legend">
              {modeTotals.filter(mode => mode.km > 0).map(mode => <span key={mode.mode}>
                <i style={{ background: transport[mode.mode].color }} />{transport[mode.mode].label} {number.format(mode.km)} km
              </span>)}
            </div>
          </>
        )}
        <p className="insights-caption">
          {eligible.length ? `${eligible.length}件のうち、距離が分かる ${distance.length}件を集計。航空券は状況未設定の記録も含みます。` : '利用済みの記録や空港コードがある航空券の距離を表示します。'}
          {methods.length > 0 && ` ${methods.map(method => distanceMethods[method]).join('・')}を含みます。`}
        </p>
      </section>
      {(flightRoutes.length > 0 || unknownCoordinates > 0) && (
        <section aria-label="航空区間の地図" className="route-collection">
          <div className="insights-section-header"><h2>航空区間</h2><span>{flightRoutes.length}件</span></div>
          {flightRoutes.length > 0 && <RouteMap routes={flightRoutes} selected={selected} onSelect={id => setSelected(current => current === id ? null : id)} />}
          {activeFlight && activeDistance && (
            <button type="button" className="route-selected" onClick={() => onOpen(activeFlight.id)}>
              <MapPin size={17} aria-hidden="true" />
              <span><strong>{ticketRoute(activeFlight)}</strong><small>{number.format(activeDistance.km)} km</small></span>
              <span>詳細 <ArrowRight size={14} aria-hidden="true" /></span>
            </button>
          )}
          <p className="insights-caption">距離は空港間の大圏距離です。{unknownCoordinates > 0 && `座標が不足している ${unknownCoordinates}件は、券の編集画面から空港コードまたは座標を指定できます。`}</p>
        </section>
      )}
      <section aria-label="交通手段別の利用回数">
        <div className="insights-section-header">
          <h2>交通手段別の利用回数</h2>
          <span>{planned.length}件の予定{unknown.length ? ` · ${unknown.length}件の状況未設定` : ''}</span>
        </div>
        <div className="insights-modes">
          {modeTotals.filter(mode => mode.mode !== 'other' || mode.completed).map(mode => {
            const Icon = modeIcons[mode.mode]
            return (
              <div className="insights-metric" key={mode.mode}>
                <span className="insights-mode-icon" style={{ '--mode-color': transport[mode.mode].color } as CSSProperties}>
                  <Icon size={19} strokeWidth={1.8} />
                </span>
                <p>{transport[mode.mode].label}</p>
                <strong>{number.format(mode.completed)}</strong><span className="metric-unit">回</span>
              </div>
            )
          })}
        </div>
      </section>
      {completed.length > 0 && (
        <section className="insights-summary">
          <h2>利用記録</h2>
          <dl>
            {timed.length > 0 && <div><dt>総移動時間</dt><dd>{Math.floor(duration / 60)}時間 {duration % 60}分</dd></div>}
            {prices.size > 0 && <div><dt>総交通費</dt><dd>{[...prices].map(([currency, price]) => formatPrice(currency, price)).join(' ／ ')}</dd></div>}
            {airports.size > 0 && <div><dt>利用空港</dt><dd>{airports.size}か所</dd></div>}
            {stations.size > 0 && <div><dt>利用駅</dt><dd>{stations.size}か所</dd></div>}
            {routes.size > 0 && <div><dt>乗車した路線</dt><dd>{routes.size}路線</dd></div>}
            <div><dt>上位クラス利用</dt><dd>{premium.length}回</dd></div>
          </dl>
        </section>
      )}
      {months.some(month => month.known) && (
        <section className="insights-summary">
          <h2>月別の移動距離</h2>
          <div className="insights-months" role="list" aria-label="月別の移動距離">
            {months.map(({ month, km, known }) => <div key={month} role="listitem"
              aria-label={`${Number(month)}月、${known ? number.format(km) + 'キロメートル' : '記録なし'}`}>
              <span className="month-column" title={known ? `${number.format(km)} km` : '記録なし'}>
                <i style={{ height: known ? `${Math.max(2, (km / monthlyMaximum) * 100)}%` : 0 }} />
              </span>
              <span>{Number(month)}</span>
            </div>)}
          </div>
        </section>
      )}
      <div className="insights-ranks">
        <StatsRank title="事業者別の利用回数" items={counts(completed.map(ticketOperatorName))} />
        <StatsRank title="航空機材別の搭乗回数" items={counts(completed.filter(ticket => ticket.transportType === 'air').map(ticket => ticket.vehicleModel ?? ''))} />
        <StatsRank title="鉄道車両別の乗車回数" items={counts(completed.filter(ticket => ticket.transportType === 'train').map(ticket => ticket.vehicleModel ?? ''))} />
      </div>
    </div>
  )
}

// Natural Earth public-domain land outlines, from world-atlas v2 (1:110m; Japan: 1:50m).
const landPaths = [
  "M-59.57,80.04 -59.87,80.55 -60.16,81 -62.25,80.86 -64.49,80.92 -65.74,80.59 -65.74,80.55 -66.29,80.26 -64.04,80.29 -61" +
  ".88,80.39 -61.14,79.98 -60.61,79.63Z",
  "M-159.21,79.5 -161.13,79.63 -162.44,79.28 -163.03,78.93 -163.07,78.87 -163.71,78.6 -163.11,78.22 -161.24,78.38 -160.25" +
  ",78.69 -159.48,79.05Z",
  "M-45.15,78.05 -43.92,78.48 -43.49,79.09 -43.37,79.52 -43.33,80.03 -44.88,80.34 -46.51,80.59 -48.39,80.83 -50.48,81.03 " +
  "-52.85,80.97 -54.16,80.63 -53.99,80.22 -51.85,79.95 -50.99,79.61 -50.37,79.18 -49.91,78.81 -49.31,78.46 -48.66,78.05 -" +
  "48.15,78.05 -46.66,77.83Z",
  "M-121.21,73.5 -119.92,73.66 -118.72,73.48 -119.29,73.83 -120.23,74.09 -121.62,74.01 -122.62,73.66 -122.41,73.32Z",
  "M-125.56,73.48 -124.03,73.87 -124.62,73.83 -125.91,73.74 -127.28,73.46 -126.56,73.25Z",
  "M-98.98,71.93 -97.88,72.07 -96.79,71.95 -96.2,72.52 -96.98,72.44 -98.2,72.48 -99.43,72.44 -100.78,72.5 -101.8,72.31 -1" +
  "02.33,71.89 -101.7,71.72 -100.43,71.86Z",
  "M-68.45,70.96 -68.33,71.41 -68.51,71.8 -68.78,72.17 -69.96,72.31 -71.08,72.5 -72.39,72.48 -71.9,72.09 -73.08,72.23 -74" +
  ".19,72.37 -74.95,72.07 -75.01,71.66 -73.91,71.27 -73.23,71.15 -72.07,71.19 -71.78,70.68 -71.72,70.31 -71.74,69.51 -71." +
  "17,69.04 -70.25,68.88 -69.72,69.25 -69.49,69.62 -69.06,70.07 -68.73,70.5Z",
  "M-180,84.71 -179.94,84.72 -179.06,84.14 -177.26,84.45 -177.14,84.42 -176.86,84.33 -176.52,84.23 -176.23,84.14 -176.08," +
  "84.1 -175.94,84.1 -175.83,84.12 -174.38,84.53 -173.12,84.12 -172.89,84.06 -169.95,83.88 -169,84.12 -168.53,84.24 -167." +
  "02,84.57 -164.18,84.83 -161.93,85.14 -158.07,85.37 -155.19,85.1 -150.94,85.3 -148.53,85.61 -145.89,85.31 -143.11,85.04" +
  " -142.89,84.57 -146.83,84.53 -150.06,84.3 -150.9,83.9 -153.59,83.69 -153.41,83.24 -153.04,82.83 -152.66,82.45 -152.86," +
  "82.04 -154.53,81.77 -155.29,81.41 -156.84,81.1 -154.41,81.16 -152.1,81 -150.65,81.34 -148.87,81.04 -147.22,80.67 -146." +
  "42,80.34 -146.77,79.93 -148.06,79.65 -149.53,79.36 -151.59,79.3 -153.39,79.16 -155.33,79.06 -155.98,78.69 -157.27,78.3" +
  "8 -158.05,78.03 -158.36,76.89 -157.87,76.99 -156.97,77.3 -155.33,77.2 -153.74,77.07 -152.92,77.5 -151.33,77.4 -150,77." +
  "18 -148.75,76.91 -147.61,76.58 -146.11,76.48 -146.15,76.11 -146.49,75.73 -146.2,75.38 -144.91,75.2 -144.32,75.54 -142." +
  "79,75.34 -141.64,75.09 -140.21,75.07 -138.86,74.97 -137.51,74.73 -136.43,74.52 -135.22,74.3 -134.43,74.36 -133.75,74.4" +
  "4 -132.26,74.3 -130.92,74.48 -129.55,74.46 -128.24,74.32 -126.89,74.42 -125.4,74.52 -124.01,74.48 -122.56,74.5 -121.07" +
  ",74.52 -119.7,74.48 -118.68,74.18 -117.47,74.03 -116.21,74.24 -115.02,74.07 -113.94,73.72 -113.3,74.03 -112.95,74.38 -" +
  "112.3,74.71 -111.26,74.42 -110.07,74.79 -108.72,74.91 -107.56,75.18 -106.15,75.13 -104.87,74.95 -103.37,74.99 -102.02," +
  "75.13 -100.64,75.3 -100.12,74.87 -100.76,74.54 -101.25,74.18 -102.55,74.11 -103.11,73.73 -103.33,73.36 -103.68,72.62 -" +
  "102.92,72.75 -101.61,72.81 -100.31,72.75 -99.14,72.91 -98.12,73.21 -97.69,73.56 -96.34,73.62 -95.04,73.48 -93.67,73.28" +
  " -92.44,73.17 -91.42,73.4 -90.09,73.32 -89.23,72.56 -88.42,73.01 -87.27,73.19 -86.01,73.09 -85.19,73.48 -83.88,73.52 -" +
  "82.67,73.64 -81.47,73.85 -80.69,73.48 -80.3,73.13 -79.3,73.52 -77.92,73.42 -76.91,73.64 -76.22,73.97 -74.89,73.87 -73." +
  "85,73.66 -72.83,73.4 -71.62,73.26 -70.21,73.15 -68.94,73.01 -67.96,72.79 -67.37,72.48 -67.14,72.05 -67.25,71.64 -67.56" +
  ",71.25 -67.92,70.85 -68.23,70.46 -68.49,70.11 -68.54,69.72 -68.45,69.32 -67.98,68.95 -67.59,68.54 -67.43,68.15 -67.62," +
  "67.72 -67.74,67.33 -67.25,66.88 -66.7,66.58 -66.06,66.21 -65.37,65.9 -64.57,65.6 -64.18,65.17 -63.63,64.9 -63,64.64 -6" +
  "2.04,64.58 -61.41,64.27 -60.71,64.07 -59.89,63.96 -59.16,63.7 -58.6,63.39 -57.81,63.27 -57.22,63.53 -57.6,63.86 -58.61" +
  ",64.15 -59.05,64.37 -59.79,64.21 -60.61,64.31 -61.3,64.55 -62.02,64.8 -62.51,65.09 -62.65,65.48 -62.59,65.86 -62.12,66" +
  ".19 -62.8,66.43 -63.74,66.5 -64.29,66.84 -64.88,67.15 -65.51,67.58 -65.67,67.95 -65.31,68.37 -64.78,68.68 -63.96,68.91" +
  " -63.2,69.23 -62.79,69.62 -62.57,69.99 -62.28,70.38 -61.81,70.72 -61.51,71.09 -61.38,72.01 -61.08,72.38 -61,72.77 -60." +
  "69,73.17 -60.83,73.7 -61.38,74.11 -61.96,74.44 -63.29,74.58 -63.74,74.93 -64.35,75.26 -65.86,75.63 -67.19,75.79 -68.45" +
  ",76.01 -69.8,76.22 -70.6,76.64 -72.21,76.67 -73.97,76.64 -75.56,76.71 -77.24,76.71 -76.93,77.11 -75.4,77.28 -74.28,77." +
  "56 -73.65,77.91 -74.77,78.22 -76.5,78.12 -77.92,78.38 -77.99,78.79 -78.03,79.18 -76.85,79.51 -76.63,79.89 -75.36,80.26" +
  " -73.24,80.42 -71.44,80.69 -70.01,81 -68.19,81.32 -65.71,81.47 -63.25,81.75 -61.55,82.04 -59.69,82.38 -58.71,82.85 -58" +
  ".22,83.22 -57.01,82.87 -55.36,82.57 -53.62,82.26 -51.54,82 -49.76,81.73 -47.27,81.71 -44.83,81.85 -42.81,82.08 -42.16," +
  "81.65 -40.77,81.36 -38.24,81.34 -36.26,81.12 -34.39,80.91 -32.31,80.77 -30.1,80.59 -28.55,80.34 -29.26,79.98 -29.68,79" +
  ".63 -29.68,79.26 -31.62,79.3 -33.68,79.46 -35.64,79.46 -35.92,79.08 -35.78,78.34 -35.33,78.12 -33.9,77.89 -32.21,77.65" +
  " -31,77.36 -29.78,77.07 -28.88,76.67 -27.51,76.5 -26.16,76.36 -25.48,76.28 -23.93,76.24 -22.46,76.11 -21.22,75.91 -20." +
  "01,75.67 -18.91,75.44 -17.52,75.13 -16.64,74.79 -15.7,74.5 -15.41,74.11 -16.46,73.87 -16.11,73.46 -15.45,73.15 -14.41," +
  "72.95 -13.31,72.72 -12.29,72.4 -11.51,72.01 -11.02,71.54 -10.29,71.26 -9.1,71.32 -8.61,71.66 -7.42,71.7 -7.38,71.32 -6" +
  ".87,70.93 -5.79,71.03 -5.54,71.4 -4.34,71.46 -3.05,71.28 -1.79,71.17 -0.66,71.23 -0.23,71.64 0.87,71.31 1.89,71.13 3.0" +
  "2,70.99 4.14,70.85 5.16,70.62 6.27,70.46 7.14,70.25 7.74,69.89 8.49,70.15 9.52,70.01 10.25,70.48 10.82,70.83 11.95,70." +
  "64 12.4,70.25 13.42,69.97 14.74,70.03 15.13,70.4 15.95,70.03 17.03,69.91 18.2,69.88 19.26,69.89 20.37,70.01 21.45,70.0" +
  "7 21.92,70.4 22.57,70.7 23.66,70.52 24.84,70.48 25.98,70.48 27.09,70.46 28.09,70.33 29.15,70.21 30.03,69.93 30.97,69.7" +
  "6 31.99,69.66 32.75,69.38 33.3,68.84 33.87,68.5 34.91,68.66 35.3,69.01 36.16,69.25 37.2,69.17 37.91,69.52 38.65,69.78 " +
  "39.67,69.54 40.02,69.11 40.92,68.93 41.96,68.6 42.94,68.46 44.11,68.27 44.9,68.05 45.72,67.82 46.5,67.6 47.44,67.72 48" +
  ".34,67.37 48.99,67.09 49.93,67.11 50.76,66.88 50.95,66.52 51.79,66.25 52.61,66.05 53.61,65.9 54.54,65.82 55.41,65.88 5" +
  "6.36,65.98 57.16,66.25 57.26,66.68 58.14,67.01 58.74,67.29 59.94,67.41 60.6,67.68 61.43,67.95 62.39,68.01 63.19,67.82 " +
  "64.05,67.41 64.99,67.62 65.97,67.74 66.91,67.86 67.89,67.93 68.89,67.93 69.71,68.97 69.67,69.23 69.55,69.68 68.6,69.93" +
  " 67.81,70.3 67.95,70.7 69.06,70.68 68.93,71.07 68.42,71.44 67.95,71.85 68.71,72.17 69.87,72.26 71.02,72.09 71.57,71.7 " +
  "71.91,71.32 72.46,71.01 73.08,70.72 73.33,70.36 73.86,69.88 74.49,69.78 75.63,69.74 76.62,69.62 77.64,69.46 78.13,69.0" +
  "7 78.43,68.7 79.11,68.33 80.09,68.07 80.93,67.88 81.49,67.54 82.05,67.37 82.78,67.21 83.77,67.31 84.67,67.21 85.65,67." +
  "09 86.75,67.15 87.48,66.88 87.99,66.21 88.36,66.48 88.83,66.96 89.67,67.15 90.63,67.23 91.59,67.11 92.61,67.19 93.55,6" +
  "7.21 94.18,67.11 95.02,67.17 95.78,67.39 96.68,67.25 97.76,67.25 98.68,67.11 99.72,67.25 100.39,66.91 100.89,66.58 101" +
  ".58,66.31 102.83,65.56 103.48,65.7 104.24,65.98 104.91,66.33 106.18,66.94 107.16,66.96 108.08,66.96 109.16,66.84 110.2" +
  "3,66.7 111.06,66.43 111.74,66.13 112.86,66.09 113.6,65.88 114.39,66.07 114.9,66.39 115.6,66.7 116.7,66.66 117.38,66.91" +
  " 118.58,67.17 119.83,67.27 120.87,67.19 121.65,66.88 122.32,66.56 123.22,66.48 124.12,66.62 125.16,66.72 126.1,66.56 1" +
  "27,66.56 127.88,66.66 128.8,66.76 129.7,66.58 130.78,66.43 131.8,66.39 132.94,66.39 133.85,66.29 134.76,66.21 135.03,6" +
  "5.72 135.07,65.31 135.7,65.58 135.87,66.03 136.21,66.45 136.62,66.78 137.46,66.96 138.6,66.9 139.91,66.88 140.81,66.82" +
  " 142.12,66.82 143.06,66.8 144.37,66.84 145.49,66.91 146.2,67.23 146,67.6 146.65,67.89 147.72,68.13 148.84,68.39 150.13" +
  ",68.56 151.48,68.72 152.5,68.87 153.64,68.9 154.28,68.56 155.17,68.84 155.93,69.15 156.81,69.38 158.03,69.48 159.18,69" +
  ".6 159.67,69.99 160.81,70.23 161.57,70.58 162.69,70.74 163.84,70.72 164.92,70.78 166.11,70.76 167.31,70.83 168.43,70.9" +
  "7 169.46,71.21 170.5,71.4 171.21,71.7 171.09,72.09 170.56,72.44 170.11,72.89 169.76,73.24 169.29,73.66 167.98,73.81 16" +
  "7.39,74.17 166.09,74.38 165.64,74.77 164.96,75.15 164.24,75.46 163.82,75.87 163.57,76.24 163.47,76.69 163.49,77.07 164" +
  ".06,77.46 164.28,77.83 164.74,78.18 166.6,78.32 167,78.75 165.19,78.91 163.67,79.12 161.77,79.16 160.92,79.73 160.75,8" +
  "0.2 160.32,80.57 159.79,80.95 161.12,81.28 161.63,81.69 162.49,82.06 163.71,82.39 165.1,82.71 166.6,83.02 168.89,83.34" +
  " 169.41,83.83 172.29,84.04 172.48,84.12 173.22,84.41 175.99,84.16 178.28,84.47Z",
  "M-67.75,53.85 -66.45,54.45 -65.05,54.7 -65.5,55.2 -66.45,55.25 -66.96,54.9 -67.29,55.3 -68.15,55.61 -69.23,55.5 -69.96" +
  ",55.2 -71.01,55.05 -72.27,54.49 -73.28,53.96 -74.66,52.84 -73.84,53.05 -72.43,53.72 -71.11,54.07 -70.59,53.62 -70.27,5" +
  "2.93 -69.35,52.52 -68.63,52.64 -68.25,53.1Z",
  "M-58.55,51.1 -57.75,51.55 -58.05,51.9 -59.4,52.2 -59.85,51.85 -60.7,52.3 -61.2,51.85 -60,51.25 -59.15,51.5Z",
  "M70.28,49.71 68.74,49.77 68.72,49.24 68.87,48.83 68.94,48.62 69.58,48.94 70.53,49.07 70.56,49.25Z",
  "M145.4,40.79 146.36,41.14 146.91,41 147.69,40.81 148.29,40.87 148.36,42.06 148.02,42.41 147.91,43.21 147.56,42.94 146." +
  "87,43.64 146.66,43.58 146.05,43.55 145.43,42.69 145.3,42.03 144.72,41.16 144.74,40.7Z",
  "M173.02,40.92 173.25,41.33 173.96,40.93 174.25,41.35 174.25,41.77 173.88,42.23 173.22,42.97 172.71,43.37 173.08,43.85 " +
  "172.31,43.87 171.45,44.24 171.18,44.9 170.62,45.91 169.83,46.36 169.33,46.64 168.41,46.62 167.76,46.29 166.68,46.22 16" +
  "6.51,45.85 167.05,45.11 168.3,44.12 168.95,43.94 169.67,43.56 170.52,43.03 171.13,42.51 171.57,41.77 171.95,41.51 172." +
  "1,40.96 172.8,40.49Z",
  "M174.61,36.16 175.34,37.21 175.36,36.53 175.81,36.8 175.96,37.56 176.76,37.88 177.44,37.96 178.01,37.58 178.52,37.7 17" +
  "8.28,38.58 177.97,39.17 177.21,39.15 176.94,39.45 177.03,39.88 176.89,40.07 176.51,40.61 176.01,41.29 175.24,41.69 175" +
  ".07,41.43 174.65,41.28 175.23,40.46 174.9,39.91 173.82,39.51 173.85,39.15 174.57,38.8 174.74,38.03 174.7,37.38 174.29," +
  "36.71 174.32,36.53 173.84,36.12 173.06,35.24 172.63,34.53 173.01,34.45 173.55,35.01 174.33,35.27Z",
  "M167.12,22.16 166.74,22.4 166.19,22.13 165.47,21.68 164.83,21.15 164.17,20.45 164.03,20.11 164.46,20.12 165.02,20.46 1" +
  "65.46,20.8 165.78,21.08 166.6,21.7Z",
  "M178.37,17.34 178.72,17.63 178.55,18.15 177.93,18.29 177.38,18.16 177.29,17.72 177.67,17.38 178.12,17.51Z",
  "M-180,16.56 179.36,16.8 178.73,17.01 178.6,16.64 179.1,16.43 179.41,16.38 -180,16.07 -179.79,16.02 -179.92,16.5Z",
  "M167.85,16.47 167.52,16.6 167.18,16.16 167.22,15.89Z",
  "M167.11,14.93 167.27,15.74 167,15.61 166.79,15.67 166.65,15.39 166.63,14.63Z",
  "M50.06,13.56 50.22,14.76 50.48,15.23 50.38,15.71 50.2,16 49.86,15.41 49.67,15.71 49.86,16.45 49.78,16.87 49.5,17.11 49" +
  ".43,17.95 49.04,19.12 48.55,20.5 47.93,22.39 47.55,23.78 47.1,24.94 46.28,25.18 45.41,25.6 44.83,25.35 44.04,24.99 43." +
  "76,24.46 43.7,23.57 43.35,22.78 43.25,22.06 43.43,21.34 43.89,21.16 43.9,20.83 44.38,20.07 44.47,19.44 44.23,18.96 44." +
  "04,18.33 43.96,17.41 44.31,16.85 44.45,16.22 44.94,16.18 45.5,15.97 45.87,15.79 46.31,15.78 46.88,15.21 47.71,14.59 48" +
  ",14.09 47.87,13.66 48.29,13.78 48.84,13.09 48.87,12.49 49.2,12.04 49.54,12.47 49.81,12.9Z",
  "M143.56,13.76 143.92,14.55 144.56,14.17 144.9,14.59 145.37,14.99 145.27,15.43 145.49,16.29 145.64,16.78 145.89,16.91 1" +
  "46.16,17.76 146.06,18.28 146.39,18.96 147.47,19.48 148.18,19.96 148.85,20.39 148.72,20.63 149.29,21.26 149.68,22.34 15" +
  "0.08,22.12 150.48,22.56 150.73,22.4 150.9,23.46 151.61,24.08 152.07,24.46 152.86,25.27 153.14,26.07 153.16,26.64 153.0" +
  "9,27.26 153.57,28.11 153.51,28.99 153.34,29.46 153.07,30.35 153.09,30.92 152.89,31.64 152.45,32.55 151.71,33.04 151.34" +
  ",33.82 151.01,34.31 150.71,35.17 150.33,35.67 150.08,36.42 149.95,37.11 150,37.43 149.42,37.77 148.31,37.81 147.38,38." +
  "22 146.92,38.61 146.32,39.04 145.49,38.59 144.88,38.42 145.03,37.9 144.49,38.09 143.61,38.81 142.75,38.54 142.18,38.38" +
  " 141.61,38.31 140.64,38.02 139.99,37.4 139.81,36.64 139.58,36.14 139.08,35.73 138.12,35.61 138.45,35.13 138.21,34.39 1" +
  "37.72,35.08 136.83,35.26 137.35,34.71 137.51,34.13 137.89,33.64 137.81,32.9 137,33.75 136.37,34.09 135.99,34.89 135.21" +
  ",34.48 135.24,33.95 134.61,33.22 134.09,32.85 134.27,32.62 132.99,32.01 132.29,31.98 131.33,31.5 129.53,31.59 128.24,3" +
  "1.95 127.1,32.28 126.15,32.22 125.09,32.73 124.22,32.96 124.03,33.48 123.66,33.89 122.81,33.91 122.18,34 121.3,33.82 1" +
  "20.58,33.93 119.89,33.98 119.3,34.51 119.01,34.46 118.5,34.75 118.03,35.06 117.29,35.03 116.62,35.03 115.56,34.39 115." +
  "03,34.2 115.05,33.62 115.54,33.49 115.71,33.26 115.68,32.9 115.8,32.21 115.69,31.61 115.16,30.6 115,30.03 115.04,29.46" +
  " 114.64,28.81 114.62,28.52 114.17,28.12 114.05,27.33 113.48,26.54 113.34,26.12 113.78,26.55 113.44,25.62 113.94,25.91 " +
  "114.23,26.3 114.22,25.79 113.72,25 113.63,24.68 113.39,24.38 113.5,23.81 113.71,23.56 113.84,23.06 113.74,22.47 114.15" +
  ",21.76 114.22,22.52 114.65,21.83 115.46,21.49 115.95,21.07 116.71,20.7 117.16,20.62 117.44,20.75 118.23,20.37 118.84,2" +
  "0.26 118.99,20.04 119.25,19.95 119.8,19.98 120.86,19.68 121.4,19.24 121.65,18.71 122.24,18.2 122.29,17.8 122.31,17.26 " +
  "123.01,16.41 123.43,17.27 123.86,17.07 123.5,16.6 123.82,16.11 124.26,16.33 124.38,15.57 124.93,15.08 125.17,14.68 125" +
  ".67,14.51 125.69,14.23 126.13,14.35 126.14,14.1 126.58,13.95 127.07,13.82 127.8,14.28 128.36,14.87 128.98,14.88 129.62" +
  ",14.97 129.41,14.42 129.89,13.62 130.34,13.36 130.18,13.11 130.62,12.54 131.22,12.18 131.73,12.3 132.58,12.11 132.56,1" +
  "1.6 131.82,11.27 132.36,11.13 133.02,11.38 133.55,11.79 134.39,12.04 134.68,11.94 135.3,12.25 135.88,11.96 136.26,12.0" +
  "5 136.49,11.86 136.95,12.35 136.68,12.89 136.31,13.29 135.96,13.32 136.08,13.72 135.78,14.22 135.43,14.72 135.5,15 136" +
  ".3,15.55 137.07,15.87 137.58,16.22 138.3,16.81 138.59,16.81 139.11,17.06 139.26,17.37 140.22,17.71 140.87,17.37 141.07" +
  ",16.83 141.27,16.39 141.4,15.84 141.7,15.04 141.56,14.56 141.63,14.27 141.52,13.7 141.65,12.94 141.84,12.74 141.69,12." +
  "41 141.93,11.88 142.12,11.33 142.14,11.04 142.52,10.67 142.8,11.16 142.87,11.78 143.12,11.9 143.16,12.33 143.52,12.83 " +
  "143.6,13.4Z",
  "M162.12,10.48 162.4,10.83 161.7,10.82 161.32,10.21 161.92,10.45Z",
  "M120.71,10.24 120.29,10.26 118.97,9.56 119.9,9.36 120.43,9.67 120.78,9.97Z",
  "M160.85,9.87 160.46,9.9 159.85,9.79 159.64,9.64 159.7,9.24 160.36,9.4 160.69,9.61Z",
  "M161.68,9.6 161.53,9.78 160.79,8.92 160.58,8.32 160.92,8.32 161.28,9.12Z",
  "M124.44,10.14 123.58,10.36 123.46,10.24 123.55,9.9 123.98,9.29 124.97,8.89 125.09,8.66 125.95,8.43 126.64,8.4 126.96,8" +
  ".27 127.34,8.4 126.97,8.67 125.93,9.11 125.09,9.39Z",
  "M117.9,8.09 118.26,8.36 118.88,8.28 119.13,8.71 117.97,8.91 117.28,9.04 116.74,9.03 117.08,8.46 117.63,8.45Z",
  "M122.9,8.09 122.76,8.65 121.25,8.93 119.92,8.81 119.92,8.45 120.71,8.24 121.34,8.54 122.01,8.46Z",
  "M159.88,8.34 159.92,8.54 159.13,8.11 158.59,7.75 158.21,7.42 158.36,7.32 158.82,7.56 159.64,8.02Z",
  "M157.54,7.35 157.34,7.4 156.9,7.18 156.49,6.77 156.54,6.6 157.14,7.02Z",
  "M108.62,6.78 110.54,6.88 110.76,6.46 112.61,6.95 112.98,7.59 114.48,7.78 115.71,8.37 114.57,8.75 113.46,8.35 112.56,8." +
  "38 111.52,8.3 110.59,8.12 109.43,7.74 108.69,7.64 108.28,7.77 106.45,7.36 106.28,6.93 105.36,6.85 106.05,5.9 107.26,5." +
  "96 108.07,6.35 108.49,6.42Z",
  "M134.73,6.21 134.21,6.89 134.11,6.14 134.29,5.78 134.5,5.44 134.73,5.74Z",
  "M155.88,6.82 155.6,6.92 155.17,6.54 154.73,5.9 154.52,5.14 154.65,5.04 154.76,5.34 155.06,5.57 155.55,6.2 156.02,6.54Z",
  "M151.98,5.48 151.46,5.56 151.3,5.84 150.75,6.08 150.24,6.32 149.71,6.32 148.89,6.03 148.32,5.75 148.4,5.44 149.3,5.58 " +
  "149.85,5.51 150,5.03 150.14,5 150.24,5.53 150.81,5.46 151.09,5.11 151.65,4.76 151.54,4.17 152.14,4.15 152.34,4.31 152." +
  "32,4.87Z",
  "M127.25,3.46 126.87,3.79 126.18,3.61 125.99,3.18 127,3.13Z",
  "M130.47,3.09 130.83,3.86 129.99,3.45 129.16,3.36 128.59,3.43 127.9,3.39 128.13,2.84 129.37,2.8Z",
  "M153.14,4.5 152.83,4.77 152.64,4.18 152.41,3.79 151.95,3.46 151.38,3.04 150.66,2.74 150.94,2.5 151.48,2.78 151.82,3 15" +
  "2.24,3.24 152.64,3.66 153.02,3.98Z",
  "M134.14,1.15 134.42,2.77 135.46,3.37 136.29,2.31 137.44,1.7 138.33,1.7 139.19,2.05 139.93,2.41 141,2.6 142.74,3.29 144" +
  ".58,3.86 145.27,4.37 145.83,4.88 145.98,5.47 147.65,6.08 147.89,6.61 146.97,6.72 147.19,7.39 148.09,8.04 148.73,9.11 1" +
  "49.31,9.07 149.27,9.51 150.04,9.68 149.74,9.87 150.8,10.29 150.69,10.58 150.03,10.65 149.78,10.39 148.92,10.28 147.91," +
  "10.13 147.14,9.49 146.57,8.94 146.05,8.07 144.74,7.63 143.9,7.92 143.29,8.25 143.41,8.98 142.63,9.33 142.07,9.16 141.0" +
  "3,9.12 140.14,8.3 139.13,8.1 138.88,8.38 137.61,8.41 138.04,7.6 138.67,7.32 138.41,6.23 137.93,5.39 135.99,4.55 135.17" +
  ",4.46 133.66,3.54 133.37,4.02 132.98,4.11 132.76,3.75 132.75,3.31 131.99,2.82 133.07,2.46 133.78,2.48 133.7,2.21 132.2" +
  "3,2.21 131.84,1.62 130.94,1.43 130.52,0.94 131.87,0.7 132.38,0.37 133.98,0.78Z",
  "M125.24,-1.42 124.44,-0.43 123.68,-0.24 122.72,-0.43 121.06,-0.38 120.18,-0.24 120.04,0.52 120.93,1.41 121.47,0.96 123" +
  ".34,0.62 123.26,1.08 122.82,0.93 122.39,1.52 121.51,1.91 122.45,3.19 122.27,3.53 123.17,4.68 123.16,5.34 122.63,5.63 1" +
  "22.24,5.28 122.72,4.46 121.74,4.85 121.49,4.57 121.62,4.19 120.9,3.6 120.97,2.63 120.3,2.93 120.39,4.1 120.43,5.53 119" +
  ".8,5.67 119.37,5.38 119.65,4.46 119.5,3.49 119.08,3.49 118.77,2.8 119.18,2.15 119.32,1.35 119.83,-0.15 120.03,-0.57 12" +
  "0.89,-1.31 121.67,-1.01 122.93,-0.88 124.08,-0.92 125.07,-1.64Z",
  "M128.69,-1.13 128.63,-0.26 128.12,-0.36 127.97,0.25 128.38,0.78 128.1,0.9 127.7,0.27 127.4,-1.01 127.6,-1.81 127.93,-2" +
  ".17 128,-1.63 128.6,-1.54Z",
  "M105.82,5.85 104.71,5.87 103.87,5.04 102.58,4.22 102.16,3.61 101.4,2.8 100.9,2.05 100.14,0.65 99.26,-0.18 98.97,-1.04 " +
  "98.6,-1.82 97.7,-2.45 97.18,-3.31 96.43,-3.87 95.38,-4.97 95.29,-5.48 95.94,-5.44 97.48,-5.25 98.37,-4.27 99.14,-3.59 " +
  "99.69,-3.17 100.64,-2.1 101.66,-2.08 102.5,-1.4 103.08,-0.56 103.84,-0.1 103.44,0.71 104.01,1.06 104.37,1.08 104.54,1." +
  "78 104.89,2.34 105.62,2.43 106.11,3.06 105.86,4.31Z",
  "M117.87,-1.83 119,-0.9 117.81,-0.78 117.48,-0.1 117.52,0.8 116.56,1.49 116.53,2.48 116.15,4.01 116,3.66 114.86,4.11 11" +
  "4.47,3.5 113.76,3.44 113.26,3.12 112.07,3.48 111.7,3 111.05,3.05 110.22,2.93 110.07,1.59 109.57,1.31 109.09,0.46 108.9" +
  "5,-0.42 109.07,-1.34 109.66,-2.01 110.4,-1.66 111.17,-1.85 111.37,-2.7 111.8,-2.89 113,-3.1 113.71,-3.89 114.21,-4.53 " +
  "114.6,-4.9 115.45,-5.45 116.22,-6.14 116.73,-6.92 117.13,-6.93 117.64,-6.42 117.69,-5.99 118.35,-5.71 119.18,-5.41 119" +
  ".11,-5.02 118.44,-4.97 118.62,-4.48 117.88,-4.14 117.31,-3.24 118.05,-2.29Z",
  "M126.38,-8.41 126.48,-7.75 126.54,-7.19 126.2,-6.27 125.83,-7.29 125.36,-6.79 125.68,-6.05 125.4,-5.58 124.22,-6.16 12" +
  "3.94,-6.89 124.24,-7.36 123.61,-7.83 123.3,-7.42 122.82,-7.46 122.09,-6.9 121.92,-7.19 122.31,-8.04 122.94,-8.32 123.4" +
  "9,-8.69 123.84,-8.24 124.6,-8.51 124.76,-8.96 125.47,-8.99 125.41,-9.76 126.22,-9.29 126.31,-8.78Z",
  "M81.22,-6.2 80.35,-5.97 79.87,-6.76 79.7,-8.2 80.15,-9.82 80.84,-9.27 81.31,-8.56 81.79,-7.52 81.64,-6.48Z",
  "M-60.94,-10.11 -61.77,-10 -61.95,-10.09 -61.66,-10.37 -61.68,-10.76 -61.11,-10.89 -60.9,-10.85Z",
  "M123.98,-10.28 123.62,-9.95 123.31,-9.32 123,-9.02 122.38,-9.71 122.59,-9.98 122.84,-10.26 122.95,-10.88 123.5,-10.94 " +
  "123.34,-10.27 124.08,-11.23Z",
  "M118.5,-9.32 117.18,-8.37 117.67,-9.07 118.39,-9.68 118.99,-10.38 119.51,-11.37 119.69,-10.55 119.03,-10Z",
  "M121.88,-11.89 122.48,-11.58 123.12,-11.58 123.1,-11.17 122.64,-10.74 122,-10.44 121.97,-10.91 122.04,-11.42Z",
  "M125.5,-12.16 125.78,-11.05 125.01,-11.31 125.03,-10.98 125.28,-10.36 124.8,-10.13 124.76,-10.84 124.46,-10.89 124.3,-" +
  "11.49 124.89,-11.42 124.88,-11.79 124.27,-12.56 125.23,-12.54Z",
  "M121.53,-13.07 121.26,-12.21 120.83,-12.7 120.32,-13.47 121.18,-13.43Z",
  "M121.32,-18.5 121.94,-18.22 122.24,-18.48 122.34,-18.22 122.17,-17.81 122.51,-17.09 122.25,-16.26 121.66,-15.93 121.51" +
  ",-15.13 121.73,-14.33 122.26,-14.22 122.7,-14.34 123.95,-13.78 123.85,-13.24 124.18,-13 124.08,-12.54 123.3,-13.03 122" +
  ".93,-13.55 122.67,-13.19 122.04,-13.78 121.13,-13.64 120.63,-13.86 120.68,-14.27 120.99,-14.53 120.69,-14.76 120.56,-1" +
  "4.4 120.07,-14.97 119.92,-15.41 119.88,-16.36 120.29,-16.03 120.39,-17.6 120.71,-18.51Z",
  "M-65.59,-18.23 -65.85,-17.98 -66.6,-17.98 -67.19,-17.95 -67.24,-18.37 -67.1,-18.52 -66.28,-18.52 -65.77,-18.43Z",
  "M-76.9,-17.87 -77.2,-17.7 -77.77,-17.86 -78.34,-18.23 -78.22,-18.45 -77.8,-18.52 -77.57,-18.49 -76.89,-18.4 -76.37,-18" +
  ".16 -76.2,-17.89Z",
  "M-72.58,-19.87 -71.71,-19.71 -71.59,-19.88 -70.81,-19.88 -70.21,-19.62 -69.95,-19.65 -69.77,-19.29 -69.22,-19.31 -69.2" +
  "6,-19.01 -68.81,-18.98 -68.32,-18.61 -68.69,-18.21 -69.17,-18.42 -69.62,-18.38 -69.95,-18.43 -70.13,-18.25 -70.52,-18." +
  "18 -70.67,-18.43 -71,-18.28 -71.4,-17.6 -71.66,-17.76 -71.71,-18.04 -72.37,-18.21 -72.84,-18.14 -73.45,-18.22 -73.92,-" +
  "18.03 -74.46,-18.34 -74.37,-18.66 -73.45,-18.53 -72.69,-18.45 -72.33,-18.67 -72.79,-19.1 -72.78,-19.48 -73.41,-19.64 -" +
  "73.19,-19.92Z",
  "M110.34,-18.68 109.48,-18.2 108.65,-18.51 108.63,-19.37 109.12,-19.82 110.21,-20.1 110.79,-20.08 111.01,-19.7 110.57,-" +
  "19.26Z",
  "M-155.54,-19.08 -155.69,-18.92 -155.94,-19.06 -155.91,-19.34 -156.07,-19.7 -156.02,-19.81 -155.85,-19.98 -155.92,-20.1" +
  "7 -155.86,-20.27 -155.79,-20.25 -155.4,-20.08 -155.22,-19.99 -155.06,-19.86 -154.81,-19.51 -154.83,-19.45 -155.22,-19." +
  "24Z",
  "M-156.08,-20.64 -156.42,-20.57 -156.59,-20.78 -156.7,-20.86 -156.71,-20.93 -156.61,-21.01 -156.26,-20.92 -155.99,-20.7" +
  "6Z",
  "M-156.76,-21.18 -156.79,-21.07 -157.33,-21.1 -157.25,-21.22Z",
  "M-157.65,-21.32 -157.71,-21.26 -157.78,-21.28 -158.13,-21.31 -158.25,-21.54 -158.29,-21.58 -158.03,-21.72 -157.94,-21." +
  "65Z",
  "M-159.35,-21.98 -159.47,-21.88 -159.8,-22.06 -159.75,-22.14 -159.59,-22.24 -159.36,-22.22Z",
  "M-79.68,-22.77 -79.28,-22.4 -78.35,-22.51 -77.99,-22.28 -77.15,-21.66 -76.52,-21.21 -76.19,-21.22 -75.6,-21.02 -75.67," +
  "-20.73 -74.93,-20.69 -74.18,-20.28 -74.3,-20.05 -74.96,-19.92 -75.63,-19.87 -76.32,-19.95 -77.76,-19.86 -77.09,-20.41 " +
  "-77.49,-20.67 -78.14,-20.74 -78.48,-21.03 -78.72,-21.6 -79.29,-21.56 -80.22,-21.83 -80.52,-22.04 -81.82,-22.19 -82.17," +
  "-22.39 -81.79,-22.64 -82.78,-22.69 -83.49,-22.17 -83.91,-22.15 -84.05,-21.91 -84.55,-21.8 -84.97,-21.9 -84.45,-22.21 -" +
  "84.23,-22.57 -83.78,-22.79 -83.27,-22.98 -82.51,-23.08 -82.27,-23.19 -81.41,-23.12 -80.62,-23.11Z",
  "M-77.54,-23.76 -77.78,-23.71 -78.03,-24.29 -78.41,-24.57 -78.19,-25.21 -77.89,-25.17 -77.54,-24.34Z",
  "M121.18,-22.79 120.75,-21.97 120.22,-22.81 120.11,-23.56 120.69,-24.54 121.5,-25.3 121.95,-25 121.78,-24.39Z",
  "M-77.82,-26.58 -78.91,-26.42 -78.98,-26.79 -78.51,-26.87 -77.85,-26.84Z",
  "M-77,-26.59 -77.17,-25.88 -77.36,-26.01 -77.34,-26.53 -77.79,-26.93 -77.79,-27.04Z",
  "M34.58,-35.67 33.9,-35.25 33.98,-35.06 34,-34.98 32.98,-34.57 32.49,-34.7 32.26,-35.1 32.73,-35.14 32.8,-35.14 32.95,-" +
  "35.39 33.67,-35.37Z",
  "M23.7,-35.71 24.25,-35.37 25.03,-35.43 25.77,-35.35 25.75,-35.18 26.29,-35.3 26.16,-35 24.72,-34.92 24.73,-35.09 23.51" +
  ",-35.28Z",
  "M15.52,-38.23 15.16,-37.44 15.31,-37.13 15.1,-36.62 14.33,-37 13.83,-37.1 12.43,-37.61 12.57,-38.13 13.74,-38.04 14.76" +
  ",-38.14Z",
  "M9.21,-41.21 9.81,-40.5 9.67,-39.18 9.21,-39.24 8.81,-38.91 8.43,-39.17 8.39,-40.38 8.16,-40.95 8.71,-40.9Z",
  "M9.56,-42.15 9.23,-41.38 8.78,-41.58 8.54,-42.26 8.75,-42.63 9.39,-43.01Z",
  "M-63.66,-46.55 -62.94,-46.42 -62.01,-46.44 -62.51,-46.03 -62.87,-45.97 -64.14,-46.39 -64.39,-46.73 -64.01,-47.04Z",
  "M-61.81,-49.11 -62.29,-49.09 -63.59,-49.4 -64.52,-49.87 -64.17,-49.96 -62.86,-49.71 -61.84,-49.29Z",
  "M-123.51,-48.51 -124.01,-48.37 -125.65,-48.83 -125.96,-49.18 -126.85,-49.53 -127.03,-49.81 -128.06,-50 -128.44,-50.54 " +
  "-128.36,-50.77 -127.31,-50.55 -126.69,-50.4 -125.75,-50.29 -125.42,-49.95 -124.92,-49.48 -123.92,-49.06Z",
  "M-56.13,-50.69 -56.8,-49.81 -56.14,-50.15 -55.47,-49.94 -55.82,-49.59 -54.93,-49.31 -54.47,-49.56 -53.48,-49.25 -53.79" +
  ",-48.52 -53.09,-48.69 -52.96,-48.16 -52.65,-47.54 -53.07,-46.66 -53.52,-46.62 -54.18,-46.81 -53.96,-47.63 -54.24,-47.7" +
  "5 -55.4,-46.88 -56,-46.92 -55.29,-47.39 -56.25,-47.63 -57.33,-47.57 -59.27,-47.6 -59.42,-47.9 -58.8,-48.25 -59.23,-48." +
  "52 -58.39,-49.13 -57.36,-50.72 -56.74,-51.29 -55.87,-51.63 -55.41,-51.59 -55.6,-51.32Z",
  "M-132.71,-54.04 -131.75,-54.12 -132.05,-52.98 -131.18,-52.18 -131.58,-52.18 -132.18,-52.64 -132.55,-53.1 -133.06,-53.4" +
  "1 -133.24,-53.85 -133.18,-54.17Z",
  "M143.65,-50.75 144.65,-48.98 143.18,-49.31 142.56,-47.86 143.54,-46.84 143.51,-46.14 142.75,-46.74 142.09,-45.97 141.9" +
  "1,-46.81 142.02,-47.78 141.9,-48.86 142.13,-49.61 142.18,-50.95 141.59,-51.94 141.68,-53.3 142.61,-53.76 142.21,-54.23" +
  " 142.65,-54.37 142.92,-53.7 143.26,-52.74 143.24,-51.76Z",
  "M-6.79,-52.26 -8.56,-51.67 -9.98,-51.82 -9.17,-52.86 -9.69,-53.88 -8.33,-54.67 -7.57,-55.13 -6.73,-55.17 -5.66,-54.56 " +
  "-6.2,-53.87 -6.03,-53.15Z",
  "M12.69,-55.61 12.09,-54.8 11.04,-55.36 10.9,-55.78 12.37,-56.11Z",
  "M-153.01,-57.12 -154,-56.74 -154.52,-56.99 -154.67,-57.46 -153.76,-57.82 -153.23,-57.97 -152.56,-57.9 -152.14,-57.59Z",
  "M-3,-58.63 -4.07,-57.55 -3.05,-57.69 -1.96,-57.68 -2.22,-56.87 -3.12,-55.97 -2.09,-55.91 -1.11,-54.62 -0.43,-54.46 0.1" +
  "9,-53.32 0.47,-52.93 1.68,-52.74 1.56,-52.1 1.05,-51.81 1.45,-51.29 0.55,-50.77 -0.79,-50.78 -2.49,-50.5 -2.96,-50.7 -" +
  "3.62,-50.23 -4.54,-50.34 -5.24,-49.96 -5.78,-50.16 -4.31,-51.21 -3.41,-51.43 -4.98,-51.59 -5.27,-51.99 -4.22,-52.3 -4." +
  "77,-52.84 -4.58,-53.5 -3.09,-53.4 -2.95,-53.98 -3.63,-54.61 -4.84,-54.79 -5.08,-55.06 -4.72,-55.51 -5.05,-55.78 -5.59," +
  "-55.31 -5.65,-56.27 -6.15,-56.78 -5.79,-57.82 -5.01,-58.63 -4.21,-58.55Z",
  "M-165.58,-59.91 -166.19,-59.75 -166.85,-59.94 -167.45,-60.21 -166.47,-60.38 -165.68,-60.29Z",
  "M-79.27,-62.16 -79.66,-61.63 -80.1,-61.72 -80.36,-62.02 -80.32,-62.09 -79.93,-62.38 -79.52,-62.36Z",
  "M-81.9,-62.71 -83.07,-62.16 -83.77,-62.18 -83.99,-62.45 -83.25,-62.91 -81.88,-62.9Z",
  "M-171.73,-63.78 -171.12,-63.59 -170.49,-63.69 -169.68,-63.43 -168.69,-63.3 -168.77,-63.19 -169.53,-62.98 -170.29,-63.1" +
  "9 -170.67,-63.38 -171.55,-63.32 -171.79,-63.41Z",
  "M-85.16,-65.66 -84.98,-65.22 -84.46,-65.37 -83.88,-65.11 -82.79,-64.77 -81.64,-64.45 -81.55,-63.98 -80.82,-64.06 -80.1" +
  ",-63.73 -80.99,-63.41 -82.55,-63.65 -83.11,-64.1 -84.1,-63.57 -85.52,-63.05 -85.87,-63.64 -87.22,-63.54 -86.35,-64.04 " +
  "-86.23,-64.82 -85.88,-65.74Z",
  "M-14.51,-66.46 -14.74,-65.81 -13.61,-65.13 -14.91,-64.36 -17.79,-63.68 -18.66,-63.5 -19.97,-63.64 -22.76,-63.96 -21.78" +
  ",-64.4 -23.96,-64.89 -22.19,-65.08 -22.23,-65.38 -24.33,-65.61 -23.65,-66.26 -22.13,-66.41 -20.58,-65.73 -19.06,-66.28" +
  " -17.8,-65.99 -16.17,-66.53Z",
  "M-75.87,-67.15 -76.99,-67.1 -77.24,-67.59 -76.81,-68.15 -75.89,-68.29 -75.11,-68.01 -75.1,-67.58 -75.22,-67.44Z",
  "M-180,-68.96 -177.55,-68.2 -174.93,-67.21 -175.01,-66.58 -174.34,-66.34 -174.57,-67.06 -171.86,-66.91 -169.9,-65.98 -1" +
  "70.89,-65.54 -172.53,-65.44 -172.56,-64.46 -172.95,-64.25 -173.89,-64.28 -174.65,-64.63 -175.98,-64.92 -176.21,-65.36 " +
  "-177.22,-65.52 -178.36,-65.39 -178.9,-65.74 -178.69,-66.11 -179.88,-65.87 -179.43,-65.4 -180,-64.98 179.99,-64.97 178." +
  "71,-64.53 177.41,-64.61 178.31,-64.08 178.91,-63.25 179.37,-62.98 179.49,-62.57 179.23,-62.3 177.36,-62.52 174.57,-61." +
  "77 173.68,-61.65 172.15,-60.95 170.7,-60.34 170.33,-59.88 168.9,-60.57 166.29,-59.79 165.84,-60.16 164.88,-59.73 163.5" +
  "4,-59.87 163.22,-59.21 162.02,-58.24 162.05,-57.84 163.19,-57.62 163.06,-56.16 162.13,-56.12 161.7,-55.29 162.12,-54.8" +
  "5 160.37,-54.35 160.02,-53.2 158.53,-52.96 158.23,-51.94 156.79,-51.01 156.42,-51.7 155.99,-53.16 155.43,-55.38 155.92" +
  ",-56.77 156.76,-57.36 156.81,-57.83 158.36,-58.06 160.15,-59.31 161.87,-60.34 163.67,-61.14 164.47,-62.55 163.26,-62.4" +
  "7 162.66,-61.64 160.12,-60.55 159.3,-61.77 156.72,-61.43 154.22,-59.76 155.04,-59.15 152.81,-58.88 151.26,-58.78 151.3" +
  "4,-59.5 149.78,-59.66 148.55,-59.16 145.49,-59.34 142.2,-59.04 138.96,-57.09 135.13,-54.73 136.7,-54.6 137.19,-53.98 1" +
  "38.16,-53.75 138.8,-54.26 139.9,-54.19 141.35,-53.09 141.38,-52.24 140.6,-51.24 140.51,-50.05 140.06,-48.45 138.56,-47" +
  " 138.22,-46.31 136.86,-45.14 135.51,-43.99 134.87,-43.4 133.54,-42.81 132.91,-42.8 132.28,-43.28 130.94,-42.55 130.78," +
  "-42.22 130.4,-42.28 129.97,-41.94 129.67,-41.6 129.7,-40.88 129.19,-40.66 129.01,-40.48 128.63,-40.19 127.97,-40.03 12" +
  "7.53,-39.76 127.5,-39.32 127.39,-39.21 127.79,-39.05 128.35,-38.61 129.21,-37.43 129.46,-36.78 129.47,-35.63 129.09,-3" +
  "5.08 128.18,-34.89 127.39,-34.48 126.49,-34.39 126.37,-34.93 126.56,-35.68 126.12,-36.73 126.86,-36.89 126.18,-37.75 1" +
  "25.69,-37.94 125.57,-37.75 125.28,-37.67 125.24,-37.86 124.98,-37.95 124.71,-38.11 124.99,-38.55 125.22,-38.67 125.13," +
  "-38.85 125.39,-39.39 125.32,-39.55 124.74,-39.66 124.26,-39.93 122.87,-39.64 122.13,-39.17 121.05,-38.9 121.59,-39.36 " +
  "121.38,-39.75 122.17,-40.42 121.64,-40.95 120.77,-40.59 119.64,-39.9 119.02,-39.25 118.04,-39.2 117.53,-38.74 118.06,-" +
  "38.06 118.88,-37.9 118.91,-37.45 119.7,-37.16 120.82,-37.87 121.71,-37.48 122.36,-37.46 122.52,-36.93 121.1,-36.65 120" +
  ".64,-36.11 119.66,-35.61 119.15,-34.91 120.23,-34.36 120.62,-33.38 121.23,-32.46 121.91,-31.69 121.89,-30.95 121.27,-3" +
  "0.68 121.5,-30.14 122.09,-29.83 121.94,-29.02 121.68,-28.23 121.13,-28.14 120.39,-27.05 119.58,-25.74 118.66,-24.55 11" +
  "7.28,-23.63 115.89,-22.78 114.76,-22.67 114.15,-22.22 113.81,-22.55 113.24,-22.05 111.84,-21.55 110.79,-21.4 110.44,-2" +
  "0.34 109.89,-20.28 109.63,-21.01 109.86,-21.39 108.52,-21.72 108.05,-21.55 106.71,-20.7 105.88,-19.75 105.66,-19.06 10" +
  "6.43,-18 107.36,-16.7 108.27,-16.08 108.88,-15.28 109.33,-13.43 109.2,-11.67 108.37,-11.01 107.22,-10.36 106.4,-9.53 1" +
  "05.16,-8.6 104.8,-9.24 105.08,-9.92 104.33,-10.49 103.5,-10.63 103.09,-11.15 102.58,-12.19 101.69,-12.65 100.83,-12.63" +
  " 100.98,-13.41 100.1,-13.41 100.02,-12.31 99.48,-10.85 99.15,-9.96 99.22,-9.24 99.87,-9.21 100.28,-8.3 100.46,-7.43 10" +
  "1.02,-6.86 101.62,-6.74 102.14,-6.22 102.37,-6.13 102.96,-5.53 103.38,-4.85 103.44,-4.18 103.33,-3.73 103.43,-3.38 103" +
  ".5,-2.79 103.86,-2.52 104.25,-1.63 104.23,-1.29 103.52,-1.23 102.57,-1.97 101.39,-2.76 101.27,-3.27 100.69,-3.94 100.5" +
  "6,-4.77 100.2,-5.31 100.31,-6.04 100.09,-6.46 99.69,-6.85 99.52,-7.34 98.99,-7.91 98.5,-8.38 98.34,-7.79 98.15,-8.35 9" +
  "8.26,-8.97 98.55,-9.93 98.46,-10.68 98.77,-11.44 98.43,-12.03 98.51,-13.12 98.1,-13.64 97.78,-14.84 97.6,-16.1 97.16,-" +
  "16.93 96.5,-16.43 95.37,-15.71 94.81,-15.8 94.19,-16.04 94.54,-17.28 94.33,-18.21 93.54,-19.37 93.66,-19.73 93.08,-19." +
  "86 92.37,-20.67 92.08,-21.19 92.03,-21.7 91.84,-22.18 91.42,-22.77 90.5,-22.8 90.59,-22.39 90.27,-21.84 89.85,-22.04 8" +
  "9.7,-21.86 89.42,-21.97 89.03,-22.06 88.89,-21.69 88.21,-21.7 86.98,-21.5 87.03,-20.74 86.5,-20.15 85.06,-19.48 83.94," +
  "-18.3 83.19,-17.67 82.19,-17.02 82.19,-16.56 81.69,-16.31 80.79,-15.95 80.33,-15.9 80.02,-15.14 80.23,-13.84 80.29,-13" +
  ".01 79.86,-12.06 79.86,-10.36 79.34,-10.31 78.89,-9.55 79.19,-9.22 78.28,-8.93 77.94,-8.25 77.54,-7.97 76.59,-8.9 76.1" +
  "3,-10.3 75.75,-11.31 75.4,-11.78 74.86,-12.74 74.62,-13.99 74.44,-14.62 73.53,-15.99 73.12,-17.93 72.82,-19.21 72.82,-" +
  "20.42 72.63,-21.36 71.17,-20.76 70.47,-20.88 69.17,-22.09 69.64,-22.45 69.35,-22.84 68.18,-23.69 67.44,-23.95 67.15,-2" +
  "4.66 66.37,-25.42 64.53,-25.24 62.91,-25.22 61.5,-25.08 59.61,-25.38 58.53,-25.61 57.4,-25.74 56.97,-26.97 56.49,-27.1" +
  "4 55.72,-26.96 54.72,-26.48 53.49,-26.81 52.48,-27.58 51.52,-27.87 50.85,-28.81 50.11,-30.15 49.58,-29.99 48.94,-30.32" +
  " 48.57,-29.93 47.98,-29.98 48.18,-29.53 48.09,-29.31 48.42,-28.55 48.81,-27.69 49.3,-27.46 49.47,-27.11 50.15,-26.69 5" +
  "0.21,-26.28 50.11,-25.94 50.24,-25.61 50.53,-25.33 50.66,-25 50.81,-24.75 50.74,-25.48 51.01,-26.01 51.29,-26.12 51.59" +
  ",-25.8 51.61,-25.22 51.39,-24.63 51.58,-24.24 51.76,-24.29 51.8,-24.02 52.58,-24.18 53.4,-24.15 54.01,-24.12 54.69,-24" +
  ".8 55.44,-25.44 56.07,-26.06 56.36,-26.4 56.49,-26.31 56.39,-25.9 56.26,-25.71 56.4,-24.93 56.85,-24.24 57.4,-23.88 58" +
  ".14,-23.75 58.73,-23.57 59.18,-22.99 59.45,-22.66 59.81,-22.53 59.81,-22.31 59.44,-21.71 59.28,-21.43 58.86,-21.11 58." +
  "49,-20.43 58.03,-20.48 57.83,-20.24 57.67,-19.74 57.79,-19.07 57.7,-18.95 57.24,-18.95 56.61,-18.57 56.51,-18.09 56.28" +
  ",-17.88 55.66,-17.88 55.27,-17.63 55.27,-17.23 54.79,-16.95 54.24,-17.04 53.57,-16.71 53.11,-16.65 52.39,-16.38 52.19," +
  "-15.94 52.17,-15.6 51.17,-15.18 49.57,-14.71 48.68,-14 48.24,-13.95 47.94,-14.01 47.35,-13.59 46.72,-13.4 45.88,-13.35" +
  " 45.63,-13.29 45.41,-13.03 45.14,-12.95 44.99,-12.7 44.49,-12.72 44.17,-12.59 43.48,-12.64 43.22,-13.22 43.25,-13.77 4" +
  "3.09,-14.06 42.89,-14.8 42.6,-15.21 42.81,-15.26 42.7,-15.72 42.82,-15.91 42.78,-16.35 42.65,-16.78 42.35,-17.08 42.27" +
  ",-17.47 41.76,-17.83 41.22,-18.67 40.94,-19.49 40.25,-20.17 39.8,-20.34 39.14,-21.29 39.02,-21.99 39.07,-22.58 38.49,-" +
  "23.69 38.03,-24.08 37.49,-24.29 37.15,-24.86 37.21,-25.08 36.93,-25.6 36.64,-25.83 36.25,-26.57 35.64,-27.38 35.13,-28" +
  ".06 34.63,-28.06 34.79,-28.61 34.83,-28.96 34.95,-29.36 34.92,-29.5 34.64,-29.1 34.43,-28.34 34.16,-27.82 33.92,-27.65" +
  " 33.59,-27.97 33.14,-28.42 32.42,-29.85 32.32,-29.76 32.73,-28.7 33.35,-27.7 34.1,-26.14 34.47,-25.6 34.8,-25.03 35.69" +
  ",-23.93 35.49,-23.75 35.53,-23.1 36.69,-22.21 36.87,-22 37.19,-21.02 36.97,-20.84 37.11,-19.81 37.48,-18.61 37.86,-18." +
  "37 38.41,-18 38.99,-16.84 39.27,-15.92 39.81,-15.44 41.18,-14.49 41.73,-13.92 42.28,-13.34 42.59,-13 43.08,-12.7 43.32" +
  ",-12.39 43.29,-11.98 42.72,-11.74 43.14,-11.46 43.47,-11.28 43.67,-10.87 44.12,-10.45 44.61,-10.44 45.56,-10.7 46.64,-" +
  "10.82 47.53,-11.13 48.02,-11.19 48.38,-11.38 48.95,-11.41 49.27,-11.43 49.73,-11.58 50.26,-11.68 50.73,-12.02 51.11,-1" +
  "2.02 51.13,-11.75 51.04,-11.17 51.05,-10.64 50.83,-10.28 50.55,-9.2 50.07,-8.08 49.45,-6.8 48.6,-5.34 47.74,-4.22 46.5" +
  "6,-2.86 45.56,-2.05 44.07,-1.05 43.14,-0.29 42.04,0.92 41.81,1.45 41.59,1.68 40.88,2.08 40.64,2.5 40.26,2.57 40.12,3.2" +
  "8 39.8,3.68 39.61,4.35 39.2,4.68 38.74,5.91 38.8,6.48 39.44,6.84 39.47,7.1 39.2,7.7 39.25,8.01 39.19,8.49 39.54,9.11 3" +
  "9.95,10.1 40.32,10.32 40.48,10.77 40.44,11.76 40.56,12.64 40.6,14.2 40.78,14.69 40.48,15.41 40.09,16.1 39.45,16.72 38." +
  "54,17.1 37.41,17.59 36.28,18.66 35.9,18.84 35.2,19.55 34.79,19.78 34.7,20.5 35.18,21.25 35.37,21.84 35.39,22.14 35.56," +
  "22.09 35.53,23.07 35.37,23.53 35.61,23.71 35.46,24.12 35.04,24.48 34.22,24.82 33.01,25.36 32.57,25.73 32.66,26.15 32.9" +
  "2,26.22 32.83,26.74 32.58,27.47 32.46,28.3 32.2,28.75 31.52,29.26 31.33,29.4 30.9,29.91 30.62,30.42 30.05,31.14 28.92," +
  "32.17 28.22,32.77 27.47,33.23 26.42,33.62 25.91,33.67 25.78,33.95 25.17,33.8 24.68,33.99 23.59,33.79 22.99,33.92 22.57" +
  ",33.86 21.54,34.26 20.69,34.42 20.07,34.8 19.61,34.82 19.19,34.46 18.86,34.44 18.42,34 18.38,34.14 18.24,33.87 18.25,3" +
  "3.28 17.93,32.61 18.25,32.43 18.22,31.66 17.57,30.73 17.07,29.88 17.06,29.88 16.35,28.58 15.6,27.82 15.21,27.09 14.99," +
  "26.12 14.74,25.39 14.41,23.85 14.38,22.66 14.26,22.11 13.87,21.7 13.35,20.87 12.83,19.67 12.61,19.05 11.8,18.07 11.73," +
  "17.3 11.64,16.67 11.78,15.79 12.12,14.88 12.18,14.45 12.5,13.55 12.74,13.14 13.31,12.48 13.64,12.04 13.74,11.3 13.69,1" +
  "0.73 13.39,10.37 13.12,9.77 12.88,9.17 12.93,8.96 13.24,8.56 12.93,7.6 12.73,6.93 12.23,6.29 12.32,6.1 12.18,5.79 11.9" +
  "1,5.04 11.09,3.98 10.07,2.97 9.41,2.14 8.8,1.11 8.83,0.78 9.05,0.46 9.29,-0.27 9.49,-1.01 9.3,-1.16 9.65,-2.28 9.79,-3" +
  ".07 9.41,-3.73 8.95,-3.9 8.75,-4.35 8.49,-4.5 8.5,-4.77 7.46,-4.41 7.08,-4.47 6.7,-4.24 5.9,-4.26 5.36,-4.89 5.03,-5.6" +
  "1 4.33,-6.27 3.57,-6.26 2.69,-6.26 1.87,-6.14 1.06,-5.93 -0.51,-5.34 -1.06,-5 -1.96,-4.71 -2.86,-5 -3.31,-4.98 -4.01,-" +
  "5.18 -4.65,-5.17 -5.83,-4.99 -6.53,-4.71 -7.52,-4.34 -7.71,-4.36 -7.98,-4.36 -9.01,-4.83 -9.91,-5.59 -10.77,-6.14 -11." +
  "44,-6.79 -11.71,-6.86 -12.43,-7.26 -12.95,-7.8 -13.12,-8.16 -13.25,-8.9 -13.69,-9.49 -14.07,-9.89 -14.33,-10.02 -14.58" +
  ",-10.22 -14.69,-10.66 -14.84,-10.88 -15.13,-11.04 -15.67,-11.46 -16.09,-11.53 -16.31,-11.81 -16.31,-11.96 -16.61,-12.1" +
  "7 -16.68,-12.39 -16.84,-13.15 -16.71,-13.6 -17.13,-14.37 -17.62,-14.73 -17.18,-14.92 -16.7,-15.62 -16.46,-16.14 -16.55" +
  ",-16.67 -16.27,-17.17 -16.15,-18.11 -16.26,-19.1 -16.38,-19.59 -16.28,-20.09 -16.54,-20.57 -17.06,-21 -17.02,-21.42 -1" +
  "6.97,-21.89 -16.59,-22.16 -16.26,-22.68 -16.33,-23.02 -15.98,-23.72 -15.42,-24.36 -15.09,-24.52 -14.82,-25.1 -14.8,-25" +
  ".64 -14.44,-26.25 -13.78,-26.62 -13.14,-27.64 -12.62,-28.04 -11.69,-28.15 -10.9,-28.83 -10.4,-29.1 -9.56,-29.93 -9.82," +
  "-31.18 -9.43,-32.04 -9.3,-32.57 -8.66,-33.24 -7.66,-33.7 -6.91,-34.11 -6.24,-35.15 -5.93,-35.76 -5.19,-35.76 -4.59,-35" +
  ".33 -3.64,-35.4 -2.6,-35.18 -2.17,-35.17 -1.21,-35.72 -0.13,-35.89 0.5,-36.3 1.47,-36.61 3.16,-36.78 4.82,-36.86 5.32," +
  "-36.72 6.26,-37.11 7.33,-37.12 7.74,-36.89 8.42,-36.95 9.51,-37.35 10.21,-37.23 10.18,-36.72 11.03,-37.09 11.1,-36.9 1" +
  "0.6,-36.41 10.59,-35.95 10.94,-35.7 10.81,-34.83 10.15,-34.33 10.34,-33.79 10.86,-33.77 11.11,-33.29 11.49,-33.14 12.6" +
  "6,-32.79 13.08,-32.88 13.92,-32.71 15.24,-32.27 15.71,-31.38 16.61,-31.18 18.02,-30.76 19.09,-30.27 19.58,-30.53 20.05" +
  ",-30.99 19.82,-31.75 20.13,-32.24 20.85,-32.71 21.54,-32.84 22.89,-32.64 23.24,-32.19 23.61,-32.19 23.93,-32.02 24.92," +
  "-31.9 25.17,-31.57 26.49,-31.59 27.46,-31.32 28.45,-31.03 28.91,-30.87 29.68,-31.19 30.09,-31.47 30.98,-31.56 31.69,-3" +
  "1.43 31.96,-30.93 32.19,-31.26 32.99,-31.02 33.77,-30.97 34.27,-31.22 34.55,-31.55 34.49,-31.61 34.75,-32.07 34.95,-32" +
  ".83 35.1,-33.08 35.13,-33.09 35.48,-33.91 35.98,-34.61 36,-34.65 35.9,-35.41 36.15,-35.82 35.78,-36.28 36.16,-36.65 35" +
  ".55,-36.56 34.71,-36.8 34.03,-36.22 32.51,-36.11 31.7,-36.64 30.62,-36.68 30.39,-36.26 29.7,-36.14 28.73,-36.68 27.64," +
  "-36.66 27.05,-37.65 26.32,-38.21 26.8,-38.99 26.17,-39.46 27.28,-40.42 28.82,-40.46 29.24,-41.22 31.15,-41.09 32.35,-4" +
  "1.74 33.51,-42.02 35.17,-42.04 36.91,-41.34 38.35,-40.95 39.51,-41.1 40.37,-41.01 41.55,-41.54 41.7,-41.96 41.45,-42.6" +
  "4 40.88,-43.01 40.32,-43.13 39.95,-43.44 38.68,-44.28 37.54,-44.66 36.68,-45.24 37.4,-45.41 38.23,-46.24 37.67,-46.64 " +
  "39.15,-47.05 39.12,-47.26 38.22,-47.1 37.42,-47.02 36.76,-46.7 35.82,-46.65 34.96,-46.27 35.02,-45.65 35.51,-45.41 36." +
  "53,-45.47 36.33,-45.11 35.24,-44.94 33.88,-44.36 33.33,-44.57 33.55,-45.03 32.45,-45.33 32.63,-45.52 33.59,-45.85 33.3" +
  ",-46.08 31.74,-46.33 31.67,-46.71 30.75,-46.58 30.38,-46.03 29.6,-45.29 29.63,-45.04 29.14,-44.82 28.84,-44.91 28.56,-" +
  "43.71 28.04,-43.29 27.68,-42.58 28,-42.01 28.11,-41.62 28.99,-41.3 28.81,-41.06 27.62,-41 27.19,-40.69 26.36,-40.15 26" +
  ".04,-40.62 26.06,-40.82 25.45,-40.85 24.92,-40.95 23.72,-40.69 24.41,-40.12 23.9,-39.96 23.34,-39.96 22.82,-40.48 22.6" +
  "3,-40.26 22.85,-39.66 23.35,-39.19 22.97,-38.97 23.53,-38.51 24.02,-38.22 24.04,-37.65 23.11,-37.92 23.41,-37.41 22.78" +
  ",-37.3 23.15,-36.42 22.49,-36.41 21.67,-36.85 21.3,-37.64 21.12,-38.31 20.73,-38.77 20.22,-39.34 20.15,-39.63 19.98,-3" +
  "9.69 19.96,-39.91 19.41,-40.25 19.32,-40.73 19.4,-41.41 19.54,-41.72 19.37,-41.88 19.16,-41.96 18.88,-42.28 18.45,-42." +
  "48 17.51,-42.85 16.93,-43.21 16.01,-43.51 15.18,-44.24 15.38,-44.32 14.92,-44.74 14.9,-45.08 14.26,-45.23 13.95,-44.8 " +
  "13.66,-45.14 13.68,-45.48 13.71,-45.5 13.94,-45.59 13.14,-45.74 12.33,-45.38 12.38,-44.89 12.26,-44.6 12.59,-44.09 13." +
  "53,-43.59 14.03,-42.76 15.14,-41.96 15.92,-41.96 16.17,-41.74 15.89,-41.54 16.79,-41.18 17.52,-40.88 18.38,-40.36 18.4" +
  "8,-40.17 18.29,-39.81 17.74,-40.28 16.87,-40.44 16.45,-39.8 17.17,-39.43 17.05,-38.9 16.63,-38.84 16.1,-37.99 15.68,-3" +
  "7.91 15.69,-38.22 15.89,-38.75 16.11,-38.96 15.72,-39.54 15.41,-40.05 15,-40.17 14.7,-40.61 14.06,-40.79 13.63,-41.19 " +
  "12.89,-41.25 12.11,-41.71 11.19,-42.36 10.51,-42.93 10.2,-43.92 9.7,-44.04 8.89,-44.37 8.43,-44.23 7.85,-43.77 7.44,-4" +
  "3.69 6.53,-43.13 4.56,-43.4 3.1,-43.07 2.99,-42.47 3.04,-41.89 2.09,-41.23 0.81,-41.01 0.72,-40.68 0.11,-40.12 -0.28,-" +
  "39.31 0.11,-38.74 -0.47,-38.29 -0.68,-37.64 -1.44,-37.44 -2.15,-36.67 -3.41,-36.66 -4.37,-36.68 -5,-36.32 -5.38,-35.95" +
  " -5.87,-36.03 -6.24,-36.37 -6.52,-36.94 -7.45,-37.1 -7.86,-36.84 -8.38,-36.98 -8.9,-36.87 -8.75,-37.65 -8.84,-38.27 -9" +
  ".29,-38.36 -9.53,-38.74 -9.45,-39.39 -9.05,-39.76 -8.98,-40.16 -8.77,-40.76 -8.79,-41.18 -8.99,-41.54 -9.03,-41.88 -8." +
  "98,-42.59 -9.39,-43.03 -7.98,-43.75 -6.76,-43.57 -5.41,-43.57 -4.35,-43.4 -3.52,-43.46 -1.9,-43.42 -1.38,-44.02 -1.19," +
  "-46.01 -2.23,-47.06 -2.96,-47.57 -4.49,-47.96 -4.59,-48.68 -3.3,-48.9 -1.62,-48.64 -1.94,-49.78 -0.99,-49.35 1.34,-50." +
  "13 1.64,-50.95 2.51,-51.15 3.31,-51.35 3.83,-51.62 4.71,-53.09 6.08,-53.51 6.91,-53.48 7.1,-53.69 7.94,-53.75 8.12,-53" +
  ".53 8.8,-54.02 8.57,-54.4 8.53,-54.96 8.12,-55.52 8.09,-56.54 8.26,-56.81 8.54,-57.11 9.42,-57.17 9.78,-57.45 10.58,-5" +
  "7.73 10.55,-57.22 10.25,-56.89 10.37,-56.61 10.91,-56.46 10.67,-56.08 10.37,-56.19 9.65,-55.47 9.92,-54.98 9.94,-54.6 " +
  "10.95,-54.36 10.94,-54.01 11.96,-54.2 12.52,-54.47 13.65,-54.08 14.12,-53.76 14.8,-54.05 16.36,-54.51 17.62,-54.85 18." +
  "62,-54.68 18.7,-54.44 19.66,-54.43 19.89,-54.87 21.27,-55.19 21.05,-56.03 21.09,-56.78 21.58,-57.41 22.52,-57.75 23.32" +
  ",-57.01 24.12,-57.03 24.31,-57.79 24.43,-58.38 24.06,-58.26 23.43,-58.61 23.34,-59.19 24.6,-59.47 25.86,-59.61 26.95,-" +
  "59.45 27.98,-59.48 29.12,-60.03 28.07,-60.5 26.26,-60.42 24.5,-60.06 22.87,-59.85 22.29,-60.39 21.32,-60.72 21.54,-61." +
  "7 21.06,-62.61 21.54,-63.19 22.44,-63.82 24.73,-64.9 25.4,-65.11 25.3,-65.53 23.9,-66.01 22.18,-65.72 21.21,-65.03 21." +
  "37,-64.41 19.78,-63.61 17.85,-62.75 17.12,-61.34 17.83,-60.64 18.79,-60.08 17.87,-58.95 16.83,-58.72 16.45,-57.04 15.8" +
  "8,-56.1 14.67,-56.2 14.1,-55.41 12.94,-55.36 12.62,-56.31 11.79,-57.44 11.03,-58.86 10.36,-59.47 8.38,-58.31 7.05,-58." +
  "08 5.66,-58.59 5.31,-59.66 4.99,-61.97 5.91,-62.62 8.55,-63.45 10.53,-64.49 12.36,-65.88 14.76,-67.81 16.44,-68.56 19." +
  "18,-69.82 21.38,-70.26 23.02,-70.2 24.55,-71.03 26.37,-70.99 28.16,-71.19 31.29,-70.45 30,-70.19 31.1,-69.56 32.13,-69" +
  ".91 33.77,-69.3 36.51,-69.06 40.29,-67.93 41.06,-67.46 41.13,-66.79 40.02,-66.27 38.38,-66 33.92,-66.76 33.18,-66.63 3" +
  "4.81,-65.9 34.94,-64.41 36.23,-64.11 37.01,-63.85 37.14,-64.33 36.52,-64.78 37.18,-65.14 39.59,-64.52 40.44,-64.76 39." +
  "76,-65.5 42.09,-66.48 43.02,-66.42 43.95,-66.07 44.53,-66.76 43.7,-67.35 44.19,-67.95 43.45,-68.57 46.25,-68.25 46.82," +
  "-67.69 45.56,-67.57 45.56,-67.01 46.35,-66.67 47.89,-66.88 48.14,-67.52 50.23,-68 53.72,-68.86 54.47,-68.81 53.49,-68." +
  "2 54.73,-68.1 55.44,-68.44 57.32,-68.47 58.8,-68.88 59.94,-68.28 61.08,-68.94 60.03,-69.52 60.55,-69.85 63.5,-69.55 64" +
  ".89,-69.23 68.51,-68.09 69.18,-68.62 68.16,-69.14 68.14,-69.36 66.93,-69.45 67.26,-69.93 66.72,-70.71 66.7,-71.03 68.5" +
  "4,-71.93 69.19,-72.84 69.94,-73.04 72.59,-72.78 72.79,-72.22 71.85,-71.41 72.47,-71.09 72.79,-70.39 72.56,-69.02 73.67" +
  ",-68.41 73.24,-67.74 71.28,-66.32 72.42,-66.17 72.82,-66.53 73.92,-66.79 74.19,-67.28 75.05,-67.76 74.47,-68.33 74.94," +
  "-68.99 73.84,-69.07 73.6,-69.63 74.4,-70.63 73.1,-71.45 74.89,-72.12 74.66,-72.83 75.16,-72.86 75.68,-72.3 75.29,-71.3" +
  "4 76.36,-71.15 75.9,-71.87 77.58,-72.27 79.65,-72.32 81.5,-71.75 80.61,-72.58 80.51,-73.65 82.25,-73.85 84.66,-73.81 8" +
  "6.82,-73.94 86.01,-74.46 87.17,-75.12 88.31,-75.14 90.26,-75.64 92.9,-75.77 93.24,-76.05 95.86,-76.14 96.68,-75.92 98." +
  "92,-76.45 100.76,-76.43 101.04,-76.86 101.99,-77.29 104.35,-77.7 106.07,-77.37 104.71,-77.13 106.97,-76.97 107.24,-76." +
  "48 108.15,-76.72 111.08,-76.71 113.33,-76.22 114.13,-75.85 113.89,-75.33 112.78,-75.03 110.15,-74.48 109.4,-74.18 110." +
  "64,-74.04 112.12,-73.79 113.02,-73.98 113.53,-73.34 113.97,-73.59 115.57,-73.75 118.78,-73.59 119.02,-73.12 123.2,-72." +
  "97 123.26,-73.74 125.38,-73.56 126.98,-73.57 128.59,-73.04 129.05,-72.4 128.46,-71.98 129.71,-71.19 131.29,-70.79 132." +
  "25,-71.84 133.86,-71.39 135.56,-71.66 137.5,-71.35 138.23,-71.63 139.87,-71.49 139.15,-72.42 140.47,-72.85 149.5,-72.2" +
  " 150.35,-71.61 152.97,-70.84 157.01,-71.03 159,-70.87 159.83,-70.45 159.71,-69.72 160.94,-69.44 162.28,-69.64 164.05,-" +
  "69.67 165.94,-69.47 167.84,-69.58 169.58,-68.69 170.82,-69.01 170.01,-69.65 170.45,-70.1 173.64,-69.82 175.72,-69.88 1" +
  "78.6,-69.4ZM49.11,-41.28 49.62,-40.57 50.09,-40.53 50.39,-40.26 49.57,-40.18 49.39,-39.4 49.23,-39.05 48.86,-38.82 48." +
  "88,-38.32 49.2,-37.58 50.15,-37.37 50.84,-36.87 52.26,-36.7 53.83,-36.96 53.92,-37.2 53.74,-37.91 53.88,-38.95 53.1,-3" +
  "9.29 53.36,-39.98 52.7,-40.03 52.92,-40.88 53.86,-40.63 54.74,-40.95 54.01,-41.55 53.72,-42.12 52.92,-41.87 52.81,-41." +
  "13 52.5,-41.78 52.45,-42.03 52.69,-42.44 52.5,-42.79 51.34,-43.13 50.89,-44.03 50.34,-44.28 50.31,-44.61 51.28,-44.51 " +
  "51.32,-45.25 52.17,-45.41 53.04,-45.26 53.22,-46.23 53.04,-46.85 52.04,-46.8 51.19,-47.05 50.04,-46.61 49.1,-46.4 48.6" +
  "5,-45.81 47.68,-45.64 46.68,-44.61 47.59,-43.66 47.49,-42.99 48.58,-41.81Z",
  "M-95.65,-69.11 -96.27,-68.76 -97.62,-69.06 -98.43,-68.95 -99.8,-69.4 -98.92,-69.71 -98.22,-70.14 -97.16,-69.86 -96.56," +
  "-69.68 -96.26,-69.49Z",
  "M-180,-71.52 180,-70.83 178.9,-70.78 178.73,-71.1Z",
  "M-180,-71.52 -179.87,-71.56 -179.02,-71.56 -177.58,-71.27 -177.66,-71.13 -178.69,-70.89 -180,-70.83Z",
  "M-90.55,-69.5 -90.55,-68.47 -89.21,-69.26 -88.02,-68.62 -88.32,-67.87 -87.35,-67.2 -86.31,-67.92 -85.58,-68.78 -85.52," +
  "-69.88 -84.1,-69.81 -82.62,-69.66 -81.28,-69.16 -81.22,-68.67 -81.96,-68.13 -81.26,-67.6 -81.39,-67.11 -83.35,-66.41 -" +
  "84.74,-66.26 -85.77,-66.56 -86.07,-66.06 -87.03,-65.21 -87.32,-64.78 -88.48,-64.1 -89.91,-64.03 -90.7,-63.61 -90.77,-6" +
  "2.96 -91.93,-62.84 -93.16,-62.02 -94.24,-60.9 -94.63,-60.11 -94.68,-58.95 -93.21,-58.78 -92.76,-57.85 -92.3,-57.09 -90" +
  ".9,-57.29 -89.04,-56.85 -88.04,-56.47 -87.32,-56 -86.07,-55.72 -85.01,-55.3 -83.36,-55.25 -82.27,-55.15 -82.44,-54.28 " +
  "-82.13,-53.28 -81.4,-52.16 -79.91,-51.21 -79.14,-51.53 -78.6,-52.56 -79.12,-54.14 -79.83,-54.67 -78.23,-55.14 -77.1,-5" +
  "5.84 -76.54,-56.53 -76.62,-57.2 -77.3,-58.05 -78.52,-58.81 -77.34,-59.85 -77.77,-60.76 -78.11,-62.32 -77.41,-62.55 -75" +
  ".7,-62.28 -74.67,-62.18 -73.84,-62.44 -72.91,-62.11 -71.68,-61.53 -71.37,-61.14 -69.59,-61.06 -69.62,-60.22 -69.29,-58" +
  ".96 -68.37,-58.8 -67.65,-58.21 -66.2,-58.77 -65.25,-59.87 -64.58,-60.34 -63.81,-59.44 -62.5,-58.17 -61.4,-56.97 -61.8," +
  "-56.34 -60.47,-55.78 -59.57,-55.2 -57.98,-54.95 -57.33,-54.63 -56.94,-53.78 -56.16,-53.65 -55.76,-53.27 -55.68,-52.15 " +
  "-56.41,-51.77 -57.13,-51.42 -58.78,-51.07 -60.03,-50.24 -61.72,-50.08 -63.86,-50.29 -65.36,-50.3 -66.4,-50.23 -67.24,-" +
  "49.51 -68.51,-49.07 -69.95,-47.74 -71.11,-46.82 -70.26,-46.99 -68.65,-48.3 -66.55,-49.13 -65.05,-49.23 -64.17,-48.74 -" +
  "65.12,-48.07 -64.8,-46.99 -64.47,-46.24 -63.17,-45.74 -61.52,-45.88 -60.52,-47.01 -60.45,-46.28 -59.8,-45.92 -61.04,-4" +
  "5.26 -63.25,-44.67 -64.25,-44.27 -65.36,-43.55 -66.12,-43.62 -66.16,-44.47 -64.42,-45.29 -66.03,-45.26 -67.14,-45.14 -" +
  "66.97,-44.81 -68.03,-44.33 -69.06,-43.98 -70.12,-43.68 -70.69,-43.03 -70.81,-42.86 -70.83,-42.33 -70.49,-41.81 -70.08," +
  "-41.78 -70.18,-42.15 -69.89,-41.92 -69.96,-41.64 -70.64,-41.48 -71.12,-41.5 -71.86,-41.32 -72.29,-41.27 -72.88,-41.22 " +
  "-73.71,-40.93 -72.24,-41.12 -71.94,-40.93 -73.35,-40.63 -73.98,-40.63 -73.95,-40.75 -74.26,-40.47 -73.96,-40.43 -74.18" +
  ",-39.71 -74.91,-38.94 -74.98,-39.2 -75.2,-39.25 -75.53,-39.5 -75.32,-38.96 -75.08,-38.78 -75.06,-38.4 -75.38,-38.02 -7" +
  "5.94,-37.22 -76.03,-37.26 -75.72,-37.94 -76.23,-38.32 -76.35,-39.15 -76.54,-38.72 -76.33,-38.08 -76.96,-38.23 -76.3,-3" +
  "7.92 -76.26,-36.97 -75.97,-36.9 -75.87,-36.55 -75.73,-35.55 -76.36,-34.81 -77.4,-34.51 -78.05,-33.93 -78.55,-33.86 -79" +
  ".06,-33.49 -79.2,-33.16 -80.3,-32.51 -80.87,-32.03 -81.34,-31.44 -81.49,-30.73 -81.31,-30.04 -80.98,-29.18 -80.53,-28." +
  "47 -80.53,-28.04 -80.06,-26.88 -80.09,-26.21 -80.13,-25.82 -80.38,-25.21 -80.68,-25.08 -81.17,-25.2 -81.33,-25.64 -81." +
  "71,-25.87 -82.24,-26.73 -82.71,-27.49 -82.86,-27.89 -82.65,-28.55 -82.93,-29.1 -83.71,-29.94 -84.1,-30.09 -85.11,-29.6" +
  "4 -85.29,-29.69 -85.77,-30.15 -86.4,-30.4 -87.53,-30.27 -88.42,-30.39 -89.18,-30.32 -89.61,-30.18 -89.41,-29.89 -89.43" +
  ",-29.49 -89.22,-29.29 -89.41,-29.16 -89.78,-29.31 -90.15,-29.12 -90.88,-29.15 -91.63,-29.68 -92.5,-29.55 -93.22,-29.78" +
  " -93.85,-29.71 -94.69,-29.48 -95.6,-28.74 -96.59,-28.31 -97.14,-27.83 -97.37,-27.38 -97.38,-26.69 -97.33,-26.21 -97.14" +
  ",-25.87 -97.14,-25.87 -97.14,-25.87 -97.53,-24.99 -97.7,-24.27 -97.78,-22.93 -97.87,-22.44 -97.7,-21.9 -97.39,-21.41 -" +
  "97.19,-20.64 -96.53,-19.89 -96.29,-19.32 -95.9,-18.83 -94.84,-18.56 -94.43,-18.14 -93.55,-18.42 -92.79,-18.53 -92.04,-" +
  "18.71 -91.41,-18.88 -90.77,-19.28 -90.53,-19.87 -90.45,-20.71 -90.28,-21 -89.6,-21.26 -88.54,-21.49 -87.66,-21.46 -87." +
  "05,-21.54 -86.81,-21.33 -86.85,-20.85 -87.38,-20.26 -87.62,-19.65 -87.44,-19.47 -87.59,-19.04 -87.84,-18.26 -88.09,-18" +
  ".52 -88.3,-18.5 -88.3,-18.35 -88.11,-18.35 -88.12,-18.08 -88.29,-17.64 -88.2,-17.49 -88.3,-17.13 -88.24,-17.04 -88.35," +
  "-16.53 -88.55,-16.27 -88.73,-16.23 -88.93,-15.89 -88.61,-15.71 -88.52,-15.85 -88.22,-15.73 -88.12,-15.69 -87.9,-15.86 " +
  "-87.62,-15.88 -87.52,-15.8 -87.37,-15.85 -86.9,-15.76 -86.44,-15.78 -86.12,-15.89 -86,-16.01 -85.68,-15.95 -85.45,-15." +
  "89 -85.18,-15.91 -84.98,-16 -84.53,-15.86 -84.37,-15.83 -84.06,-15.65 -83.77,-15.42 -83.41,-15.27 -83.15,-15 -83.23,-1" +
  "4.9 -83.29,-14.68 -83.18,-14.31 -83.41,-13.97 -83.52,-13.57 -83.55,-13.13 -83.5,-12.87 -83.47,-12.42 -83.63,-12.32 -83" +
  ".72,-11.89 -83.65,-11.63 -83.85,-11.37 -83.81,-11.1 -83.66,-10.94 -83.4,-10.4 -83.02,-9.99 -82.55,-9.57 -82.19,-9.21 -" +
  "82.21,-9 -81.81,-8.95 -81.72,-9.03 -81.44,-8.79 -80.95,-8.86 -80.52,-9.11 -79.92,-9.31 -79.57,-9.61 -79.02,-9.55 -79.0" +
  "6,-9.46 -78.5,-9.42 -78.05,-9.25 -77.73,-8.95 -77.35,-8.67 -76.84,-8.64 -76.08,-9.34 -75.67,-9.44 -75.66,-9.77 -75.48," +
  "-10.62 -74.91,-11.08 -74.28,-11.1 -74.2,-11.31 -73.41,-11.23 -72.63,-11.73 -72.24,-11.96 -71.75,-12.44 -71.4,-12.38 -7" +
  "1.14,-12.11 -71.33,-11.78 -71.36,-11.54 -71.95,-11.42 -71.62,-10.97 -71.63,-10.45 -72.07,-9.87 -71.7,-9.07 -71.26,-9.1" +
  "4 -71.04,-9.86 -71.35,-10.21 -71.4,-10.97 -70.16,-11.38 -70.29,-11.85 -69.94,-12.16 -69.58,-11.46 -68.88,-11.44 -68.23" +
  ",-10.89 -68.19,-10.56 -67.3,-10.55 -66.23,-10.65 -65.66,-10.2 -64.89,-10.08 -64.33,-10.39 -64.32,-10.64 -63.08,-10.7 -" +
  "61.88,-10.72 -62.73,-10.42 -62.39,-9.95 -61.59,-9.87 -60.83,-9.38 -60.67,-8.58 -60.15,-8.6 -59.76,-8.37 -59.1,-8 -58.4" +
  "8,-7.35 -58.46,-6.83 -58.08,-6.81 -57.54,-6.32 -57.15,-5.97 -55.95,-5.77 -55.84,-5.95 -55.03,-6.03 -53.96,-5.76 -53.62" +
  ",-5.65 -52.88,-5.41 -51.82,-4.57 -51.66,-4.16 -51.32,-4.2 -51.07,-3.65 -50.51,-1.9 -49.97,-1.74 -49.95,-1.05 -50.7,-0." +
  "22 -50.39,0.08 -48.62,0.23 -48.58,1.24 -47.82,0.58 -46.57,0.94 -44.91,1.55 -44.42,2.14 -44.58,2.69 -43.42,2.38 -41.47," +
  "2.91 -39.98,2.87 -38.5,3.7 -37.22,4.82 -36.45,5.11 -35.6,5.15 -35.24,5.46 -34.9,6.74 -34.73,7.34 -35.13,9 -35.64,9.65 " +
  "-37.05,11.04 -37.68,12.17 -38.42,13.04 -38.67,13.06 -38.95,13.79 -38.88,15.67 -39.16,17.21 -39.27,17.87 -39.58,18.26 -" +
  "39.76,19.6 -40.78,20.9 -40.95,21.94 -41.76,22.37 -41.99,22.97 -43.08,22.97 -44.65,23.35 -45.35,23.8 -46.47,24.09 -47.6" +
  "5,24.89 -48.49,25.88 -48.64,26.62 -48.48,27.18 -48.66,28.19 -48.89,28.67 -49.59,29.22 -50.7,30.99 -51.58,31.78 -52.26," +
  "32.25 -52.71,33.2 -53.37,33.77 -53.81,34.4 -54.93,34.95 -55.67,34.75 -56.22,34.86 -57.14,34.43 -57.82,34.46 -58.43,33." +
  "91 -58.5,34.43 -57.22,35.29 -57.36,35.98 -56.74,36.41 -56.79,36.9 -57.75,38.18 -59.23,38.72 -61.24,38.93 -62.34,38.83 " +
  "-62.12,39.42 -62.33,40.17 -62.15,40.68 -62.75,41.03 -63.77,41.17 -64.73,40.8 -65.12,41.06 -64.98,42.06 -64.3,42.36 -63" +
  ".75,42.04 -63.46,42.56 -64.38,42.87 -65.18,43.49 -65.33,44.5 -65.57,45.04 -66.51,45.04 -67.29,45.55 -67.58,46.3 -66.6," +
  "47.03 -65.64,47.24 -65.99,48.13 -67.17,48.7 -67.82,49.87 -68.73,50.27 -69.14,50.73 -68.82,51.77 -68.15,52.35 -68.57,52" +
  ".3 -69.46,52.29 -69.94,52.54 -70.84,52.9 -71.01,53.83 -71.43,53.86 -72.56,53.53 -73.7,52.83 -74.95,52.26 -75.26,51.63 " +
  "-74.98,51.04 -75.48,50.38 -75.61,48.67 -75.18,47.71 -74.13,46.94 -75.65,46.65 -74.69,45.76 -74.35,44.1 -73.24,44.45 -7" +
  "2.72,42.38 -73.39,42.12 -73.7,43.37 -74.33,43.23 -74.02,41.8 -73.68,39.94 -73.22,39.26 -73.5,38.28 -73.59,37.16 -73.17" +
  ",37.12 -72.55,35.51 -71.86,33.91 -71.44,32.42 -71.67,30.92 -71.37,30.1 -71.49,28.86 -70.9,27.64 -70.72,25.71 -70.4,23." +
  "63 -70.09,21.39 -70.16,19.76 -70.37,18.35 -71.38,17.77 -71.46,17.36 -73.45,16.36 -75.24,15.27 -76.01,14.65 -76.42,13.8" +
  "2 -76.26,13.53 -77.11,12.22 -78.09,10.38 -79.04,8.39 -79.45,7.93 -79.76,7.19 -80.54,6.54 -81.25,6.14 -80.93,5.69 -81.4" +
  "1,4.74 -81.1,4.04 -80.3,3.4 -79.77,2.66 -79.99,2.22 -80.37,2.69 -80.97,2.25 -80.77,1.96 -80.93,1.06 -80.59,0.91 -80.4," +
  "0.28 -80.02,-0.36 -80.09,-0.77 -79.54,-0.98 -78.86,-1.38 -78.99,-1.69 -78.62,-1.77 -78.66,-2.27 -78.43,-2.63 -77.93,-2" +
  ".7 -77.51,-3.32 -77.13,-3.85 -77.5,-4.09 -77.31,-4.67 -77.53,-5.58 -77.32,-5.84 -77.48,-6.69 -77.88,-7.22 -78.22,-7.51" +
  " -78.43,-8.05 -78.18,-8.32 -78.44,-8.39 -78.62,-8.72 -79.12,-9 -79.56,-8.93 -79.76,-8.59 -80.16,-8.33 -80.38,-8.3 -80." +
  "48,-8.09 -80.01,-7.55 -80.28,-7.42 -80.42,-7.27 -80.89,-7.22 -81.06,-7.82 -81.19,-7.65 -81.52,-7.71 -81.72,-8.11 -82.1" +
  "3,-8.18 -82.39,-8.29 -82.82,-8.29 -82.85,-8.07 -82.96,-8.22 -83.51,-8.45 -83.71,-8.66 -83.59,-8.83 -83.63,-9.05 -83.91" +
  ",-9.29 -84.3,-9.49 -84.65,-9.62 -84.71,-9.91 -84.98,-10.09 -84.91,-9.8 -85.11,-9.56 -85.34,-9.83 -85.66,-9.93 -85.8,-1" +
  "0.14 -85.79,-10.44 -85.66,-10.76 -85.94,-10.9 -85.71,-11.09 -86.06,-11.4 -86.53,-11.81 -86.74,-12.14 -87.17,-12.46 -87" +
  ".67,-12.91 -87.56,-13.07 -87.39,-12.91 -87.32,-12.98 -87.49,-13.3 -87.79,-13.39 -87.9,-13.15 -88.48,-13.16 -88.84,-13." +
  "26 -89.26,-13.46 -89.81,-13.52 -90.1,-13.74 -90.61,-13.91 -91.23,-13.93 -91.69,-14.13 -92.23,-14.54 -93.36,-15.62 -93." +
  "88,-15.94 -94.69,-16.2 -95.25,-16.13 -96.05,-15.75 -96.56,-15.65 -97.26,-15.92 -98.01,-16.11 -98.95,-16.57 -99.7,-16.7" +
  "1 -100.83,-17.17 -101.67,-17.65 -101.92,-17.92 -102.48,-17.98 -103.5,-18.29 -103.92,-18.75 -104.99,-19.32 -105.49,-19." +
  "95 -105.73,-20.43 -105.4,-20.53 -105.5,-20.82 -105.27,-21.08 -105.27,-21.42 -105.6,-21.87 -105.69,-22.27 -106.03,-22.7" +
  "7 -106.91,-23.77 -107.92,-24.55 -108.4,-25.17 -109.26,-25.58 -109.44,-25.83 -109.29,-26.44 -109.8,-26.68 -110.39,-27.1" +
  "6 -110.64,-27.86 -111.18,-27.94 -111.76,-28.47 -112.23,-28.96 -112.27,-29.27 -112.81,-30.02 -113.17,-30.79 -113.15,-31" +
  ".17 -113.87,-31.57 -114.21,-31.52 -114.78,-31.8 -114.94,-31.39 -114.77,-30.91 -114.67,-30.16 -114.33,-29.75 -113.59,-2" +
  "9.06 -113.42,-28.83 -113.27,-28.76 -113.14,-28.41 -112.96,-28.43 -112.76,-27.78 -112.46,-27.53 -112.24,-27.17 -111.62," +
  "-26.66 -111.29,-25.73 -110.99,-25.29 -110.71,-24.83 -110.66,-24.3 -110.17,-24.27 -109.77,-23.81 -109.41,-23.36 -109.43" +
  ",-23.19 -109.85,-22.82 -110.03,-22.82 -110.3,-23.43 -110.95,-24 -111.67,-24.49 -112.18,-24.74 -112.15,-25.47 -112.3,-2" +
  "6.01 -112.78,-26.32 -113.46,-26.77 -113.6,-26.64 -113.85,-26.9 -114.46,-27.14 -115.06,-27.72 -114.98,-27.8 -114.57,-27" +
  ".74 -114.2,-28.12 -114.16,-28.57 -114.93,-29.28 -115.52,-29.56 -115.89,-30.18 -116.26,-30.84 -116.72,-31.64 -117.13,-3" +
  "2.53 -117.29,-33.05 -117.94,-33.62 -118.41,-33.74 -118.52,-34.03 -119.08,-34.08 -119.44,-34.35 -120.37,-34.45 -120.62," +
  "-34.61 -120.74,-35.16 -121.72,-36.16 -122.55,-37.55 -122.51,-37.78 -122.95,-38.11 -123.73,-38.95 -123.86,-39.77 -124.4" +
  ",-40.31 -124.18,-41.14 -124.21,-42 -124.53,-42.77 -124.14,-43.71 -123.9,-45.52 -124.08,-46.86 -124.4,-47.72 -124.69,-4" +
  "8.18 -124.57,-48.38 -123.12,-48.04 -122.59,-47.1 -122.34,-47.36 -122.5,-48.18 -122.84,-49 -122.98,-49 -124.91,-49.99 -" +
  "125.63,-50.42 -127.44,-50.83 -127.99,-51.72 -127.85,-52.33 -129.13,-52.76 -129.3,-53.56 -130.51,-54.29 -130.54,-54.8 -" +
  "131.09,-55.18 -131.97,-55.5 -132.25,-56.37 -133.54,-57.18 -134.08,-58.12 -135.04,-58.19 -136.63,-58.21 -137.8,-58.5 -1" +
  "39.87,-59.54 -140.82,-59.73 -142.57,-60.08 -143.96,-60 -145.93,-60.46 -147.11,-60.89 -148.23,-60.67 -148.02,-59.98 -14" +
  "8.57,-59.91 -149.73,-59.71 -150.61,-59.37 -151.71,-59.16 -151.86,-59.74 -151.41,-60.73 -150.35,-61.03 -150.62,-61.28 -" +
  "151.89,-60.73 -152.58,-60.06 -154.02,-59.35 -153.29,-58.86 -154.23,-58.15 -155.31,-57.73 -156.31,-57.42 -156.56,-56.98" +
  " -158.12,-56.46 -158.43,-55.99 -159.6,-55.57 -160.29,-55.64 -161.22,-55.36 -162.24,-55.02 -163.07,-54.69 -164.79,-54.4" +
  " -164.94,-54.57 -163.85,-55.04 -162.87,-55.35 -161.81,-55.9 -160.56,-56.01 -160.07,-56.42 -158.68,-57.02 -158.46,-57.2" +
  "2 -157.72,-57.57 -157.55,-58.33 -157.04,-58.92 -158.19,-58.62 -158.52,-58.79 -159.06,-58.42 -159.71,-58.93 -159.98,-58" +
  ".57 -160.35,-59.07 -161.36,-58.67 -161.97,-58.67 -162.05,-59.27 -161.87,-59.63 -162.52,-59.99 -163.82,-59.8 -164.66,-6" +
  "0.27 -165.35,-60.51 -165.35,-61.07 -166.12,-61.5 -165.73,-62.08 -164.92,-62.63 -164.56,-63.15 -163.75,-63.22 -163.07,-" +
  "63.06 -162.26,-63.54 -161.54,-63.46 -160.77,-63.77 -160.96,-64.22 -161.52,-64.4 -160.78,-64.79 -161.39,-64.78 -162.45," +
  "-64.56 -162.76,-64.34 -163.55,-64.56 -164.96,-64.45 -166.42,-64.69 -166.85,-65.09 -168.11,-65.67 -166.71,-66.09 -164.4" +
  "7,-66.58 -163.65,-66.58 -163.79,-66.08 -161.68,-66.12 -162.49,-66.73 -163.72,-67.12 -164.43,-67.62 -165.39,-68.04 -166" +
  ".76,-68.36 -166.2,-68.88 -164.43,-68.91 -163.17,-69.37 -162.93,-69.86 -161.91,-70.33 -160.93,-70.45 -159.04,-70.89 -15" +
  "8.12,-70.82 -156.58,-71.36 -155.07,-71.15 -154.34,-70.7 -153.9,-70.89 -152.21,-70.83 -152.27,-70.6 -150.74,-70.43 -149" +
  ".72,-70.53 -147.61,-70.21 -145.69,-70.12 -144.92,-69.99 -143.59,-70.15 -142.07,-69.85 -140.99,-69.71 -139.12,-69.47 -1" +
  "37.54,-68.99 -136.5,-68.9 -135.63,-69.32 -134.42,-69.63 -132.93,-69.51 -131.43,-69.94 -129.79,-70.19 -129.11,-69.78 -1" +
  "28.36,-70.01 -128.14,-70.48 -127.45,-70.38 -125.75,-69.48 -124.43,-70.16 -124.29,-69.4 -123.06,-69.56 -122.68,-69.86 -" +
  "121.47,-69.8 -119.94,-69.38 -117.6,-69.01 -116.23,-68.84 -115.25,-68.91 -113.9,-68.4 -115.3,-67.9 -113.5,-67.69 -110.8" +
  ",-67.81 -109.95,-67.98 -108.88,-67.38 -107.79,-67.89 -108.81,-68.31 -108.17,-68.65 -106.95,-68.7 -106.15,-68.8 -105.34" +
  ",-68.56 -104.34,-68.02 -103.22,-68.1 -101.45,-67.65 -99.9,-67.81 -98.44,-67.78 -98.56,-68.4 -97.67,-68.58 -96.12,-68.2" +
  "4 -96.13,-67.29 -95.49,-68.09 -94.69,-68.06 -94.23,-69.07 -95.31,-69.68 -96.47,-70.09 -96.39,-71.19 -95.21,-71.92 -93." +
  "89,-71.76 -92.88,-71.32 -91.52,-70.19 -92.41,-69.7Z",
  "M-114.17,-73.12 -114.67,-72.65 -112.44,-72.95 -111.05,-72.45 -109.92,-72.96 -109.01,-72.63 -108.19,-71.65 -107.69,-72." +
  "06 -108.4,-73.09 -107.52,-73.24 -106.52,-73.08 -105.4,-72.67 -104.77,-71.7 -104.46,-70.99 -102.79,-70.5 -100.98,-70.03" +
  " -101.09,-69.59 -102.73,-69.5 -102.09,-69.12 -102.43,-68.75 -104.24,-68.91 -105.96,-69.18 -107.12,-69.12 -109,-68.78 -" +
  "111.97,-68.61 -113.31,-68.54 -113.86,-69.01 -115.22,-69.28 -116.11,-69.17 -117.34,-69.96 -116.68,-70.07 -115.13,-70.24" +
  " -113.72,-70.19 -112.42,-70.37 -114.35,-70.6 -116.49,-70.52 -117.91,-70.54 -118.43,-70.91 -116.11,-71.31 -117.65,-71.2" +
  "9 -119.4,-71.56 -118.56,-72.31 -117.87,-72.71 -115.19,-73.31Z",
  "M-104.5,-73.42 -105.38,-72.76 -106.94,-73.46 -106.6,-73.6 -105.26,-73.64Z",
  "M-76.34,-73.1 -76.25,-72.83 -77.32,-72.86 -78.39,-72.88 -79.49,-72.74 -79.77,-72.8 -80.88,-73.33 -80.83,-73.69 -80.35," +
  "-73.76 -78.06,-73.65Z",
  "M-86.56,-73.16 -85.77,-72.53 -84.85,-73.34 -82.32,-73.75 -80.6,-72.72 -80.75,-72.06 -78.77,-72.35 -77.82,-72.75 -75.61" +
  ",-72.24 -74.23,-71.77 -74.1,-71.33 -72.24,-71.56 -71.2,-70.92 -68.79,-70.52 -67.92,-70.12 -66.97,-69.19 -68.81,-68.72 " +
  "-66.45,-68.07 -64.86,-67.85 -63.42,-66.93 -61.85,-66.86 -62.16,-66.16 -63.92,-65 -65.15,-65.43 -66.72,-66.39 -68.01,-6" +
  "6.26 -68.14,-65.69 -67.09,-65.11 -65.73,-64.65 -65.32,-64.38 -64.67,-63.39 -65.01,-62.67 -66.27,-62.95 -68.78,-63.75 -" +
  "67.37,-62.88 -66.33,-62.28 -66.17,-61.93 -68.88,-62.33 -71.02,-62.91 -72.24,-63.4 -71.89,-63.68 -73.38,-64.19 -74.84,-" +
  "64.68 -74.82,-64.39 -77.71,-64.23 -78.55,-64.57 -77.9,-65.31 -76.02,-65.33 -73.96,-65.46 -74.29,-65.81 -73.95,-66.31 -" +
  "72.65,-67.28 -72.93,-67.73 -73.31,-68.07 -74.84,-68.55 -76.87,-68.89 -76.23,-69.15 -77.29,-69.77 -78.17,-69.83 -78.96," +
  "-70.17 -79.49,-69.87 -81.31,-69.74 -84.94,-69.97 -87.06,-70.26 -88.68,-70.41 -89.51,-70.76 -88.47,-71.22 -89.89,-71.22" +
  " -90.2,-72.24 -89.44,-73.13 -88.41,-73.54 -85.83,-73.8Z",
  "M-100.36,-73.84 -99.16,-73.63 -97.38,-73.76 -97.12,-73.47 -98.05,-72.99 -96.54,-72.56 -96.72,-71.66 -98.36,-71.27 -99." +
  "32,-71.36 -100.01,-71.74 -102.5,-72.51 -102.48,-72.83 -100.44,-72.71 -101.54,-73.36Z",
  "M143.6,-73.21 142.09,-73.21 140.04,-73.32 139.86,-73.37 140.81,-73.77 142.06,-73.86 143.48,-73.47Z",
  "M-93.2,-72.77 -94.27,-72.02 -95.41,-72.06 -96.03,-72.94 -96.02,-73.44 -95.5,-73.86 -94.5,-74.13 -92.42,-74.1 -90.51,-7" +
  "3.86 -92,-72.97Z",
  "M-120.46,-71.4 -123.09,-70.9 -123.62,-71.34 -125.93,-71.87 -125.59,-72.19 -124.81,-73.02 -123.94,-73.68 -124.92,-74.29" +
  " -121.54,-74.45 -120.11,-74.24 -117.56,-74.19 -116.59,-73.9 -115.51,-73.47 -116.77,-73.22 -119.22,-72.52 -120.46,-71.8" +
  "2Z",
  "M150.73,-75.08 149.58,-74.69 147.98,-74.78 146.12,-75.17 146.36,-75.5 148.22,-75.35Z",
  "M-93.61,-74.98 -94.16,-74.59 -95.61,-74.67 -96.82,-74.93 -96.29,-75.38 -94.85,-75.65 -93.98,-75.3Z",
  "M145.09,-75.56 144.3,-74.82 140.62,-74.85 138.96,-74.61 136.98,-75.26 137.51,-75.95 138.83,-76.14 141.47,-76.09Z",
  "M-98.5,-76.72 -97.74,-76.26 -97.7,-75.74 -98.16,-75 -99.81,-74.9 -100.88,-75.06 -100.86,-75.64 -102.5,-75.56 -102.57,-" +
  "76.34 -101.49,-76.31 -99.98,-76.65 -98.58,-76.59Z",
  "M-108.21,-76.2 -107.82,-75.85 -106.93,-76.01 -105.88,-75.97 -105.71,-75.48 -106.31,-75 -109.7,-74.85 -112.22,-74.42 -1" +
  "13.74,-74.39 -113.87,-74.72 -111.79,-75.16 -116.31,-75.04 -117.71,-75.22 -116.35,-76.2 -115.4,-76.48 -112.59,-76.14 -1" +
  "10.81,-75.55 -109.07,-75.47 -110.5,-76.43 -109.58,-76.79 -108.55,-76.68Z",
  "M57.53,-70.72 56.94,-70.63 53.68,-70.76 53.41,-71.21 51.6,-71.47 51.46,-72.02 52.48,-72.23 52.44,-72.78 54.43,-73.63 5" +
  "3.51,-73.75 55.9,-74.63 55.63,-75.08 57.87,-75.61 61.17,-76.25 64.5,-76.44 66.21,-76.81 68.16,-76.94 68.85,-76.54 68.1" +
  "8,-76.23 64.64,-75.74 61.58,-75.26 58.48,-74.31 56.99,-73.33 55.42,-72.37 55.62,-71.54Z",
  "M-94.68,-77.1 -93.57,-76.78 -91.6,-76.78 -90.74,-76.45 -90.97,-76.07 -89.82,-75.85 -89.19,-75.61 -87.84,-75.57 -86.38," +
  "-75.48 -84.79,-75.7 -82.75,-75.78 -81.13,-75.71 -80.06,-75.34 -79.83,-74.92 -80.46,-74.66 -81.95,-74.44 -83.23,-74.56 " +
  "-86.1,-74.41 -88.15,-74.39 -89.77,-74.52 -92.42,-74.84 -92.77,-75.39 -92.89,-75.88 -93.89,-76.32 -95.96,-76.44 -97.12," +
  "-76.75 -96.75,-77.16Z",
  "M-116.2,-77.65 -116.34,-76.88 -117.11,-76.53 -118.04,-76.48 -119.9,-76.05 -121.5,-75.9 -122.86,-76.12 -121.16,-76.86 -" +
  "119.11,-77.51 -117.57,-77.5Z",
  "M-93.84,-77.52 -94.29,-77.49 -96.17,-77.56 -96.44,-77.83 -94.42,-77.82 -93.72,-77.63Z",
  "M-110.19,-77.7 -112.05,-77.41 -113.53,-77.73 -112.73,-78.05 -111.26,-78.15 -109.85,-78Z",
  "M24.72,-77.85 22.49,-77.45 20.73,-77.68 21.41,-77.93 20.81,-78.25 22.88,-78.46 23.28,-78.08Z",
  "M-109.66,-78.6 -110.88,-78.41 -112.54,-78.41 -112.52,-78.55 -111.5,-78.85 -110.96,-78.8Z",
  "M-95.83,-78.06 -97.31,-77.85 -98.12,-78.08 -98.55,-78.46 -98.63,-78.87 -97.34,-78.83 -96.75,-78.77 -95.56,-78.42Z",
  "M-100.06,-78.33 -99.67,-77.91 -101.3,-78.02 -102.95,-78.34 -105.18,-78.38 -104.21,-78.68 -105.42,-78.92 -105.49,-79.3 " +
  "-103.53,-79.16 -100.82,-78.8Z",
  "M105.08,-78.31 99.44,-77.92 101.26,-79.23 102.09,-79.35 102.84,-79.28 105.37,-78.71Z",
  "M18.25,-79.7 21.54,-78.96 19.03,-78.56 18.47,-77.83 17.6,-77.64 17.12,-76.81 15.91,-76.77 13.76,-77.38 14.67,-77.74 13" +
  ".17,-78.02 11.22,-78.87 10.45,-79.65 13.17,-80.01 13.72,-79.66 15.14,-79.67 15.52,-80.02 16.99,-80.05Z",
  "M25.45,-80.41 27.41,-80.06 25.93,-79.52 23.02,-79.4 20.08,-79.57 19.9,-79.84 18.46,-79.86 17.37,-80.32 20.46,-80.6 21." +
  "91,-80.36 22.92,-80.66Z",
  "M51.14,-80.55 49.79,-80.42 48.89,-80.34 48.75,-80.18 47.59,-80.01 46.5,-80.25 47.07,-80.56 44.85,-80.59 46.8,-80.77 48" +
  ".32,-80.78 48.52,-80.51 49.1,-80.75 50.04,-80.92 51.52,-80.7Z",
  "M99.94,-78.88 97.76,-78.76 94.97,-79.04 93.31,-79.43 92.54,-80.14 91.18,-80.34 93.78,-81.03 95.94,-81.25 97.88,-80.75 " +
  "100.19,-79.78Z",
  "M-87.02,-79.66 -85.82,-79.34 -87.19,-79.04 -89.03,-78.29 -90.81,-78.22 -92.88,-78.34 -93.95,-78.75 -93.94,-79.11 -93.1" +
  "5,-79.38 -94.97,-79.37 -96.08,-79.7 -96.71,-80.16 -96.01,-80.6 -95.32,-80.91 -94.3,-80.98 -94.74,-81.21 -92.41,-81.26 " +
  "-91.13,-80.72 -89.45,-80.51 -87.81,-80.32Z",
  "M-68.5,-83.11 -65.83,-83.03 -63.68,-82.9 -61.85,-82.63 -61.89,-82.36 -64.33,-81.93 -66.75,-81.73 -67.66,-81.5 -65.48,-" +
  "81.51 -67.84,-80.9 -69.47,-80.62 -71.18,-79.8 -73.24,-79.63 -73.88,-79.43 -76.91,-79.32 -75.53,-79.2 -76.22,-79.02 -75" +
  ".39,-78.53 -76.34,-78.18 -77.89,-77.9 -78.36,-77.51 -79.76,-77.21 -79.62,-76.98 -77.91,-77.02 -77.89,-76.78 -80.56,-76" +
  ".18 -83.17,-76.45 -86.11,-76.3 -87.6,-76.42 -89.49,-76.47 -89.62,-76.95 -87.77,-77.18 -88.26,-77.9 -87.65,-77.97 -84.9" +
  "8,-77.54 -86.34,-78.18 -87.96,-78.37 -87.15,-78.76 -85.38,-79 -85.1,-79.35 -86.51,-79.74 -86.93,-80.25 -84.2,-80.21 -8" +
  "3.41,-80.1 -81.85,-80.46 -84.1,-80.58 -87.6,-80.52 -89.37,-80.86 -90.2,-81.26 -91.37,-81.55 -91.59,-81.9 -90.1,-82.08 " +
  "-88.93,-82.12 -86.97,-82.28 -85.5,-82.65 -84.26,-82.6 -83.18,-82.32 -82.42,-82.86 -81.1,-83.02 -79.31,-83.13 -76.25,-8" +
  "3.17 -75.72,-83.06 -72.83,-83.23 -70.67,-83.17Z",
  "M-27.1,-83.52 -20.85,-82.73 -22.69,-82.34 -26.52,-82.3 -31.9,-82.2 -31.4,-82.02 -27.86,-82.13 -24.85,-81.79 -22.9,-82." +
  "09 -22.07,-81.73 -23.17,-81.15 -20.62,-81.52 -15.77,-81.91 -12.77,-81.72 -12.21,-81.29 -16.28,-80.58 -16.85,-80.35 -20" +
  ".05,-80.18 -17.73,-80.13 -18.9,-79.4 -19.7,-78.75 -19.67,-77.64 -18.47,-76.98 -20.04,-76.94 -21.68,-76.63 -19.83,-76.1" +
  " -19.6,-75.25 -20.67,-75.16 -19.37,-74.3 -21.59,-74.22 -20.44,-73.82 -20.76,-73.46 -22.17,-73.31 -23.57,-73.31 -22.31," +
  "-72.63 -22.3,-72.18 -24.28,-72.6 -24.79,-72.33 -23.44,-72.08 -22.13,-71.47 -21.75,-70.66 -23.54,-70.47 -24.31,-70.86 -" +
  "25.54,-71.43 -25.2,-70.75 -26.36,-70.23 -23.73,-70.18 -22.35,-70.13 -25.03,-69.26 -27.75,-68.47 -30.67,-68.12 -31.78,-" +
  "68.12 -32.81,-67.74 -34.2,-66.68 -36.35,-65.98 -37.04,-65.94 -38.37,-65.69 -39.81,-65.46 -40.67,-64.84 -40.68,-64.14 -" +
  "41.19,-63.48 -42.82,-62.68 -42.42,-61.9 -42.87,-61.07 -43.38,-60.1 -44.79,-60.04 -46.26,-60.85 -48.26,-60.86 -49.23,-6" +
  "1.41 -49.9,-62.38 -51.63,-63.63 -52.14,-64.28 -52.28,-65.18 -53.66,-66.1 -53.3,-66.84 -53.97,-67.19 -52.98,-68.36 -51." +
  "48,-68.73 -51.08,-69.15 -50.87,-69.93 -52.02,-69.57 -52.56,-69.43 -53.46,-69.28 -54.68,-69.61 -54.75,-70.29 -54.36,-70" +
  ".82 -53.43,-70.84 -51.39,-70.57 -53.11,-71.2 -54.01,-71.55 -55,-71.41 -55.83,-71.66 -54.72,-72.59 -55.33,-72.96 -56.12" +
  ",-73.65 -57.33,-74.71 -58.6,-75.1 -58.59,-75.52 -61.27,-76.1 -63.39,-76.18 -66.07,-76.14 -68.5,-76.06 -69.67,-76.38 -7" +
  "1.4,-77.01 -68.78,-77.32 -66.76,-77.38 -71.04,-77.64 -73.3,-78.04 -73.16,-78.43 -69.37,-78.91 -65.71,-79.4 -65.32,-79." +
  "76 -68.02,-80.12 -67.15,-80.52 -63.69,-81.21 -62.24,-81.32 -62.65,-81.77 -60.28,-82.03 -57.21,-82.19 -54.14,-82.2 -53." +
  "04,-81.89 -50.39,-82.44 -48,-82.06 -46.6,-81.99 -44.52,-81.66 -46.9,-82.2 -46.76,-82.63 -43.41,-83.23 -39.9,-83.18 -38" +
  ".62,-83.55 -35.09,-83.65Z",
  "M143.82,-44.12 143.95,-44.11 144.01,-44.12 144.1,-44.1 144.48,-43.95 144.6,-43.93 144.72,-43.93 144.8,-43.94 144.87,-4" +
  "3.98 145.1,-44.17 145.34,-44.33 145.37,-44.33 145.37,-44.28 145.35,-44.23 145.25,-44.08 145.13,-43.87 145.1,-43.77 145" +
  ".14,-43.66 145.21,-43.58 145.27,-43.46 145.34,-43.3 145.44,-43.28 145.49,-43.28 145.58,-43.33 145.67,-43.39 145.75,-43" +
  ".4 145.83,-43.39 145.72,-43.34 145.62,-43.29 145.54,-43.19 145.5,-43.18 145.4,-43.18 145.35,-43.18 145.23,-43.14 145.1" +
  "3,-43.09 145.03,-43.03 144.92,-43 144.81,-42.99 144.63,-42.95 144.51,-42.94 144.3,-42.98 144.2,-42.97 143.97,-42.88 14" +
  "3.76,-42.75 143.58,-42.6 143.43,-42.42 143.37,-42.32 143.33,-42.22 143.33,-42.15 143.31,-42.08 143.28,-42.04 143.24,-4" +
  "2 143.11,-42.02 142.91,-42.12 142.51,-42.26 142.09,-42.47 141.85,-42.58 141.41,-42.55 140.99,-42.34 140.95,-42.36 140." +
  "79,-42.5 140.71,-42.56 140.62,-42.57 140.55,-42.57 140.48,-42.56 140.39,-42.49 140.35,-42.44 140.32,-42.38 140.32,-42." +
  "33 140.33,-42.29 140.42,-42.2 140.53,-42.13 140.58,-42.12 140.68,-42.12 140.73,-42.12 140.91,-41.98 141.11,-41.85 141." +
  "15,-41.81 141.08,-41.76 141,-41.74 140.91,-41.74 140.82,-41.76 140.66,-41.82 140.59,-41.77 140.49,-41.67 140.43,-41.57" +
  " 140.39,-41.52 140.27,-41.46 140.15,-41.42 140.09,-41.43 140.04,-41.47 140.01,-41.52 140,-41.58 140.02,-41.7 140.08,-4" +
  "1.8 140.11,-41.91 140.06,-42.07 140.03,-42.1 139.9,-42.19 139.83,-42.28 139.82,-42.39 139.83,-42.45 139.86,-42.58 139." +
  "89,-42.65 139.95,-42.67 140.01,-42.69 140.12,-42.73 140.22,-42.79 140.33,-42.87 140.43,-42.95 140.49,-43.05 140.4,-43." +
  "17 140.38,-43.24 140.39,-43.3 140.49,-43.34 140.58,-43.31 140.78,-43.21 140.82,-43.21 140.95,-43.2 141.14,-43.18 141.2" +
  "5,-43.19 141.3,-43.2 141.38,-43.28 141.41,-43.38 141.4,-43.51 141.4,-43.64 141.45,-43.75 141.6,-43.92 141.65,-44.02 14" +
  "1.66,-44.26 141.72,-44.37 141.76,-44.48 141.78,-44.72 141.72,-44.94 141.66,-45.05 141.58,-45.16 141.59,-45.26 141.65,-" +
  "45.35 141.65,-45.38 141.67,-45.4 141.78,-45.42 141.83,-45.44 141.88,-45.48 141.94,-45.51 141.98,-45.48 142.02,-45.44 1" +
  "42.17,-45.33 142.42,-45.12 142.7,-44.82 142.88,-44.67 143.07,-44.53 143.29,-44.4 143.51,-44.28 143.65,-44.22 143.76,-4" +
  "4.13Z",
  "M141.23,-41.37 141.27,-41.35 141.45,-41.4 141.42,-41.25 141.4,-41.1 141.41,-40.84 141.43,-40.72 141.46,-40.61 141.54,-" +
  "40.53 141.65,-40.47 141.8,-40.29 141.88,-40.07 141.94,-39.96 141.98,-39.84 141.99,-39.79 141.99,-39.74 141.98,-39.67 1" +
  "41.99,-39.61 141.98,-39.43 141.91,-39.22 141.9,-39.11 141.84,-39.09 141.81,-39.04 141.77,-39.02 141.74,-39 141.69,-38." +
  "99 141.66,-38.98 141.65,-38.92 141.62,-38.86 141.58,-38.82 141.55,-38.76 141.52,-38.63 141.51,-38.5 141.47,-38.4 141.3" +
  "7,-38.38 141.25,-38.38 141.11,-38.34 141.08,-38.31 140.96,-38.15 140.93,-38.05 140.93,-37.95 140.96,-37.82 141,-37.7 1" +
  "41.04,-37.47 141,-37.11 140.97,-37 140.9,-36.93 140.84,-36.89 140.79,-36.85 140.73,-36.73 140.63,-36.5 140.62,-36.44 1" +
  "40.62,-36.39 140.59,-36.31 140.57,-36.23 140.59,-36.14 140.62,-36.06 140.76,-35.85 140.81,-35.78 140.87,-35.72 140.64," +
  "-35.66 140.6,-35.63 140.46,-35.51 140.41,-35.39 140.42,-35.27 140.39,-35.22 140.36,-35.18 140.31,-35.15 140.16,-35.1 1" +
  "40.06,-35.04 139.96,-34.95 139.92,-34.9 139.85,-34.92 139.8,-34.96 139.84,-35.01 139.83,-35.07 139.85,-35.23 139.83,-3" +
  "5.3 139.91,-35.35 139.94,-35.42 140.03,-35.48 140.09,-35.54 140.1,-35.59 140.04,-35.63 139.99,-35.67 139.91,-35.67 139" +
  ".83,-35.66 139.79,-35.61 139.77,-35.55 139.77,-35.52 139.77,-35.49 139.65,-35.41 139.67,-35.32 139.7,-35.27 139.74,-35" +
  ".25 139.73,-35.22 139.68,-35.15 139.64,-35.14 139.56,-35.24 139.47,-35.3 139.36,-35.3 139.25,-35.28 139.16,-35.21 139." +
  "13,-35.15 139.11,-35.1 139.12,-34.96 139.09,-34.84 139.02,-34.74 138.98,-34.7 138.9,-34.63 138.84,-34.62 138.79,-34.65" +
  " 138.76,-34.7 138.8,-34.88 138.8,-34.97 138.9,-35.02 138.82,-35.1 138.72,-35.12 138.58,-35.09 138.54,-35.04 138.51,-34" +
  ".99 138.43,-34.92 138.35,-34.85 138.25,-34.73 138.19,-34.6 137.98,-34.64 137.87,-34.65 137.75,-34.65 137.54,-34.66 137" +
  ".32,-34.64 137.06,-34.58 137.08,-34.62 137.29,-34.7 137.3,-34.73 137.27,-34.77 137.22,-34.77 137.1,-34.76 137.03,-34.7" +
  "7 137,-34.81 136.96,-34.84 136.94,-34.81 136.94,-34.72 136.91,-34.71 136.87,-34.73 136.89,-34.81 136.86,-34.91 136.85," +
  "-34.98 136.9,-35.03 136.85,-35.06 136.8,-35.05 136.74,-35.02 136.69,-34.98 136.58,-34.79 136.53,-34.68 136.62,-34.59 1" +
  "36.84,-34.46 136.88,-34.43 136.88,-34.38 136.85,-34.32 136.79,-34.3 136.54,-34.26 136.33,-34.18 136.27,-34.1 136.07,-3" +
  "3.78 135.92,-33.56 135.69,-33.49 135.45,-33.55 135.4,-33.63 135.35,-33.72 135.26,-33.81 135.18,-33.9 135.13,-34.01 135" +
  ".14,-34.18 135.1,-34.29 135.13,-34.32 135.27,-34.38 135.31,-34.42 135.38,-34.5 135.41,-34.55 135.42,-34.62 135.36,-34." +
  "65 135.2,-34.65 135.04,-34.63 134.93,-34.66 134.78,-34.75 134.74,-34.77 134.59,-34.77 134.47,-34.76 134.36,-34.72 134." +
  "25,-34.71 134.21,-34.7 134.07,-34.59 133.97,-34.53 133.88,-34.5 133.68,-34.49 133.58,-34.47 133.47,-34.43 133.44,-34.4" +
  "3 133.34,-34.39 133.21,-34.34 133.14,-34.3 133.02,-34.33 132.77,-34.26 132.66,-34.25 132.53,-34.29 132.42,-34.35 132.3" +
  "1,-34.32 132.24,-34.23 132.2,-34.03 132.16,-33.94 132.14,-33.84 132.09,-33.86 131.76,-34.05 131.74,-34.05 131.48,-34.0" +
  "2 131.41,-34 131.32,-33.97 131.23,-33.95 131.15,-33.98 131.07,-34.02 131,-34.01 130.92,-33.98 130.89,-34.26 130.9,-34." +
  "3 130.95,-34.35 131,-34.39 131.13,-34.41 131.26,-34.39 131.35,-34.41 131.43,-34.47 131.51,-34.55 131.61,-34.61 131.73," +
  "-34.67 131.86,-34.73 131.96,-34.81 132.07,-34.9 132.16,-34.97 132.26,-35.02 132.41,-35.16 132.62,-35.31 132.7,-35.42 1" +
  "32.75,-35.45 132.92,-35.51 133.16,-35.56 133.27,-35.56 133.38,-35.46 133.44,-35.47 133.49,-35.5 133.62,-35.51 133.74,-" +
  "35.49 133.86,-35.49 133.98,-35.51 134.21,-35.54 134.34,-35.58 134.46,-35.63 134.88,-35.66 135.18,-35.75 135.22,-35.74 " +
  "135.27,-35.72 135.27,-35.66 135.23,-35.59 135.27,-35.55 135.33,-35.53 135.6,-35.52 135.68,-35.5 135.8,-35.55 135.9,-35" +
  ".61 136.01,-35.68 136.09,-35.77 136.02,-35.87 136.01,-35.99 136.07,-36.12 136.16,-36.22 136.26,-36.29 136.36,-36.36 13" +
  "6.55,-36.57 136.7,-36.74 136.75,-36.95 136.72,-37.2 136.84,-37.38 136.96,-37.41 137.2,-37.5 137.32,-37.52 137.34,-37.4" +
  "9 137.34,-37.44 137.15,-37.28 137.04,-37.22 136.98,-37.2 136.93,-37.17 136.9,-37.12 136.99,-37.03 137.02,-36.96 137.01" +
  ",-36.9 137.02,-36.84 137.12,-36.77 137.25,-36.75 137.3,-36.75 137.34,-36.77 137.48,-36.93 137.51,-36.95 137.91,-37.06 " +
  "138.11,-37.15 138.22,-37.17 138.32,-37.22 138.55,-37.39 138.63,-37.47 138.71,-37.56 138.77,-37.66 138.82,-37.77 138.88" +
  ",-37.84 139.25,-38.01 139.36,-38.1 139.4,-38.14 139.45,-38.27 139.48,-38.4 139.52,-38.5 139.58,-38.6 139.66,-38.7 139." +
  "75,-38.79 139.8,-38.88 139.88,-39.1 139.91,-39.23 139.94,-39.27 139.98,-39.31 140.01,-39.36 140.04,-39.41 140.05,-39.4" +
  "6 140.06,-39.62 140.05,-39.75 140,-39.86 139.95,-39.89 139.89,-39.89 139.81,-39.88 139.74,-39.92 139.76,-39.96 139.83," +
  "-39.97 139.87,-39.99 139.91,-40.02 139.97,-40.14 140.01,-40.26 140.01,-40.31 139.96,-40.41 139.92,-40.53 139.92,-40.6 " +
  "139.97,-40.67 140.03,-40.73 140.09,-40.75 140.15,-40.75 140.2,-40.77 140.25,-40.81 140.28,-40.85 140.33,-40.95 140.34," +
  "-41.01 140.32,-41.16 140.35,-41.2 140.39,-41.23 140.44,-41.21 140.5,-41.21 140.57,-41.21 140.63,-41.2 140.64,-41.16 14" +
  "0.68,-40.89 140.7,-40.86 140.75,-40.83 140.8,-40.83 140.85,-40.87 140.87,-40.93 140.94,-40.94 141.12,-40.88 141.18,-40" +
  ".92 141.22,-40.99 141.26,-41.1 141.25,-41.21 141.2,-41.24 141.16,-41.24 141.12,-41.21 141.07,-41.19 140.8,-41.14 140.8" +
  ",-41.25 140.86,-41.43 140.89,-41.48 140.94,-41.5 141.05,-41.48 141.11,-41.46Z",
  "M134.36,-34.26 134.5,-34.22 134.64,-34.23 134.64,-34.04 134.65,-33.98 134.69,-33.93 134.68,-33.85 134.74,-33.82 134.55" +
  ",-33.73 134.38,-33.61 134.3,-33.53 134.24,-33.44 134.2,-33.35 134.18,-33.25 134.12,-33.29 133.96,-33.45 133.85,-33.49 " +
  "133.69,-33.52 133.63,-33.51 133.29,-33.36 133.24,-33.25 133.15,-33.08 133.1,-33.03 133.05,-33.01 133.02,-32.98 132.98," +
  "-32.84 132.87,-32.75 132.8,-32.75 132.69,-32.78 132.64,-32.76 132.71,-32.9 132.6,-32.92 132.49,-32.92 132.49,-33.01 13" +
  "2.43,-33.06 132.48,-33.13 132.48,-33.18 132.5,-33.21 132.52,-33.26 132.51,-33.29 132.45,-33.3 132.4,-33.33 132.41,-33." +
  "43 132.38,-33.43 132.28,-33.42 132.09,-33.34 132.03,-33.34 132.12,-33.39 132.29,-33.47 132.36,-33.51 132.54,-33.63 132" +
  ".64,-33.69 132.7,-33.79 132.72,-33.85 132.75,-33.91 132.79,-33.99 132.84,-34.02 132.94,-34.1 132.99,-34.09 133.05,-34 " +
  "133.13,-33.93 133.19,-33.93 133.3,-33.97 133.35,-33.98 133.47,-33.97 133.58,-34.02 133.63,-34.07 133.64,-34.13 133.6,-" +
  "34.24 133.66,-34.23 133.71,-34.24 133.83,-34.31 133.95,-34.35 134.07,-34.36 134.22,-34.32Z",
  "M131.18,-33.6 131.31,-33.57 131.37,-33.57 131.42,-33.58 131.5,-33.62 131.58,-33.65 131.64,-33.64 131.69,-33.6 131.72,-" +
  "33.55 131.71,-33.5 131.62,-33.39 131.54,-33.27 131.72,-33.25 131.9,-33.25 131.85,-33.18 131.85,-33.12 131.9,-33.09 131" +
  ".95,-33.05 131.94,-33.01 131.91,-32.97 132.01,-32.92 132,-32.88 131.98,-32.84 131.73,-32.59 131.66,-32.47 131.61,-32.3" +
  "3 131.57,-32.22 131.53,-32.12 131.5,-32 131.46,-31.88 131.48,-31.78 131.46,-31.67 131.34,-31.4 131.25,-31.41 131.14,-3" +
  "1.44 131.07,-31.44 131.04,-31.38 131.1,-31.26 130.9,-31.11 130.69,-31.01 130.68,-31.06 130.7,-31.09 130.74,-31.12 130." +
  "76,-31.15 130.79,-31.27 130.77,-31.38 130.71,-31.53 130.7,-31.58 130.75,-31.6 130.78,-31.6 130.79,-31.62 130.8,-31.67 " +
  "130.78,-31.71 130.72,-31.72 130.65,-31.72 130.61,-31.67 130.56,-31.56 130.53,-31.46 130.54,-31.4 130.56,-31.35 130.64," +
  "-31.27 130.62,-31.22 130.59,-31.18 130.31,-31.27 130.25,-31.27 130.2,-31.29 130.15,-31.41 130.26,-31.44 130.29,-31.45 " +
  "130.31,-31.49 130.32,-31.6 130.27,-31.7 130.23,-31.73 130.19,-31.77 130.21,-31.85 130.2,-31.95 130.19,-32.09 130.22,-3" +
  "2.11 130.32,-32.14 130.4,-32.22 130.46,-32.3 130.56,-32.46 130.64,-32.62 130.56,-32.63 130.5,-32.66 130.57,-32.73 130." +
  "55,-32.83 130.44,-32.95 130.38,-33.09 130.29,-33.15 130.24,-33.18 130.18,-33.14 130.13,-33.1 130.17,-33.01 130.17,-32." +
  "93 130.18,-32.85 130.22,-32.85 130.28,-32.87 130.33,-32.85 130.35,-32.81 130.36,-32.76 130.34,-32.7 130.3,-32.68 130.2" +
  "4,-32.68 130.19,-32.71 130.15,-32.75 130.05,-32.77 129.95,-32.72 129.85,-32.62 129.77,-32.57 129.81,-32.64 129.83,-32." +
  "73 129.79,-32.78 129.69,-32.88 129.67,-32.93 129.66,-33 129.68,-33.06 129.78,-32.98 129.83,-32.89 129.9,-32.85 129.99," +
  "-32.85 129.92,-32.99 129.9,-33.02 129.8,-33.08 129.66,-33.19 129.58,-33.24 129.61,-33.34 129.66,-33.36 129.7,-33.36 12" +
  "9.84,-33.32 129.86,-33.38 129.84,-33.4 129.83,-33.44 129.92,-33.48 130.07,-33.52 130.1,-33.54 130.13,-33.58 130.17,-33" +
  ".6 130.28,-33.6 130.37,-33.63 130.44,-33.73 130.46,-33.79 130.49,-33.84 130.67,-33.92 130.72,-33.93 130.84,-33.92 130." +
  "95,-33.87 131.01,-33.78 131.06,-33.67Z",
  "M126.75,-34.34 126.77,-34.3 126.69,-34.31 126.65,-34.35 126.65,-34.39 126.7,-34.4Z",
  "M134.35,-34.48 134.33,-34.46 134.32,-34.47 134.25,-34.42 134.24,-34.47 134.19,-34.5 134.18,-34.52 134.33,-34.53 134.37" +
  ",-34.52Z",
  "M124.29,-24.52 124.24,-24.36 124.19,-24.34 124.13,-24.35 124.08,-24.44 124.12,-24.47 124.17,-24.45 124.21,-24.46 124.3" +
  ",-24.59 124.33,-24.57Z",
  "M123.89,-24.28 123.83,-24.27 123.75,-24.28 123.68,-24.29 123.68,-24.32 123.75,-24.35 123.75,-24.39 123.77,-24.41 123.9" +
  "4,-24.36 123.93,-24.32Z",
  "M125.45,-24.74 125.36,-24.72 125.27,-24.73 125.28,-24.87 125.32,-24.85 125.33,-24.8 125.4,-24.78Z",
  "M128.26,-26.65 128.16,-26.61 128.13,-26.55 128.04,-26.53 127.95,-26.46 127.87,-26.44 127.87,-26.38 127.9,-26.33 127.85" +
  ",-26.32 127.79,-26.26 127.79,-26.21 127.81,-26.17 127.8,-26.15 127.73,-26.1 127.65,-26.09 127.65,-26.16 127.66,-26.2 1" +
  "27.73,-26.31 127.73,-26.43 127.8,-26.45 127.82,-26.47 127.93,-26.56 127.95,-26.59 127.89,-26.63 127.89,-26.67 127.91,-" +
  "26.69 127.99,-26.68 128.03,-26.65 128.05,-26.64 128.1,-26.67 128.12,-26.71 128.22,-26.8 128.26,-26.88 128.33,-26.81 12" +
  "8.31,-26.72Z",
  "M129,-27.72 128.96,-27.7 128.9,-27.73 128.88,-27.84 128.91,-27.9 128.95,-27.91 128.99,-27.81 129.02,-27.77Z",
  "M129.45,-28.21 129.37,-28.13 129.28,-28.2 129.16,-28.25 129.22,-28.26 129.25,-28.28 129.25,-28.31 129.32,-28.36 129.47" +
  ",-28.39 129.51,-28.4 129.56,-28.43 129.58,-28.46 129.6,-28.48 129.69,-28.52 129.71,-28.47 129.71,-28.43 129.64,-28.41 " +
  "129.57,-28.36 129.51,-28.3 129.46,-28.27 129.44,-28.25Z",
  "M129.32,-28.1 129.33,-28.08 129.23,-28.1 129.19,-28.19 129.26,-28.18 129.28,-28.14Z",
  "M130.62,-30.26 130.51,-30.24 130.45,-30.26 130.39,-30.39 130.5,-30.47 130.64,-30.39 130.67,-30.37Z",
  "M130.96,-30.4 130.87,-30.39 130.87,-30.44 130.94,-30.58 130.95,-30.67 131.01,-30.79 131.04,-30.82 131.06,-30.83 131.08" +
  ",-30.79 131.06,-30.64 130.99,-30.53Z",
  "M128.67,-32.78 128.7,-32.76 128.76,-32.77 128.81,-32.78 128.84,-32.76 128.88,-32.69 128.89,-32.65 128.82,-32.65 128.79" +
  ",-32.64 128.75,-32.59 128.69,-32.6 128.66,-32.63 128.65,-32.66Z",
  "M130.08,-32.23 130,-32.19 129.99,-32.23 129.96,-32.24 130.02,-32.29 130.02,-32.31 129.98,-32.35 130.02,-32.47 130.01,-" +
  "32.52 130.17,-32.54 130.2,-32.49 130.2,-32.34Z",
  "M130.38,-32.42 130.29,-32.42 130.25,-32.43 130.24,-32.46 130.37,-32.53 130.46,-32.52 130.42,-32.46Z",
  "M133.37,-36.2 133.33,-36.17 133.24,-36.18 133.19,-36.23 133.21,-36.29 133.3,-36.34 133.38,-36.25Z",
  "M138.34,-37.82 138.25,-37.82 138.23,-37.83 138.28,-37.85 138.29,-37.9 138.32,-37.97 138.32,-37.99 138.25,-37.99 138.25" +
  ",-38.08 138.31,-38.16 138.46,-38.29 138.5,-38.32 138.51,-38.26 138.46,-38.12 138.45,-38.08 138.57,-38.07 138.5,-37.9Z",
  "M139.48,-42.08 139.46,-42.08 139.43,-42.08 139.41,-42.16 139.43,-42.2 139.5,-42.23 139.56,-42.24 139.51,-42.1Z",
  "M141.07,-45.33 141.03,-45.27 140.98,-45.36 140.97,-45.46 141,-45.46 141.06,-45.45 141.07,-45.4Z",
  "M141.3,-45.12 141.23,-45.11 141.14,-45.15 141.13,-45.21 141.2,-45.25 141.25,-45.23 141.31,-45.18 141.33,-45.15Z",
  "M139.84,-33.06 139.82,-33.05 139.78,-33.08 139.77,-33.11 139.78,-33.13 139.81,-33.13 139.87,-33.09Z",
  "M139.46,-34.73 139.45,-34.68 139.39,-34.69 139.37,-34.72 139.37,-34.78 139.43,-34.78Z",
  "M134.93,-34.29 134.82,-34.2 134.73,-34.21 134.68,-34.25 134.67,-34.29 134.76,-34.37 134.83,-34.47 134.9,-34.52 134.96," +
  "-34.55 135,-34.54 134.91,-34.4Z",
  "M129.08,-32.84 129.05,-32.83 129.02,-32.92 129,-32.95 129.03,-32.97 129.11,-33.13 129.12,-33.07 129.15,-33 129.18,-32." +
  "99 129.15,-32.95 129.11,-32.93Z",
  "M129.49,-33.22 129.42,-33.18 129.37,-33.18 129.42,-33.23 129.42,-33.26 129.46,-33.33 129.54,-33.36 129.57,-33.36 129.5" +
  "1,-33.29Z",
  "M129.8,-33.75 129.73,-33.71 129.68,-33.74 129.7,-33.83 129.72,-33.86 129.78,-33.83Z",
  "M129.28,-34.12 129.21,-34.08 129.19,-34.14 129.21,-34.32 129.34,-34.28 129.34,-34.23Z",
  "M129.39,-34.35 129.37,-34.31 129.3,-34.34 129.27,-34.37 129.33,-34.52 129.32,-34.58 129.33,-34.61 129.45,-34.69 129.47" +
  ",-34.67 129.48,-34.65 129.47,-34.61 129.48,-34.54 129.38,-34.42Z",
  "M132.58,-34.11 132.55,-34.07 132.46,-34.09 132.5,-34.12 132.52,-34.16 132.54,-34.17 132.56,-34.13Z",
  "M132.27,-33.94 132.31,-33.91 132.43,-33.92 132.44,-33.91 132.41,-33.88 132.36,-33.85 132.27,-33.87 132.21,-33.87 132.2" +
  ",-33.93 132.21,-33.95Z",
  "M128.74,-34.8 128.65,-34.74 128.52,-34.82 128.49,-34.86 128.58,-34.93 128.67,-35.01 128.72,-35.01Z",
  "M128.07,-34.81 128.06,-34.71 127.98,-34.7 127.94,-34.77 127.9,-34.74 127.88,-34.73 127.84,-34.81 127.83,-34.88 127.91," +
  "-34.92 127.97,-34.89 128.04,-34.88Z",
  "M127.8,-34.61 127.79,-34.58 127.74,-34.63 127.79,-34.68Z",
  "M126.33,-33.22 126.28,-33.2 126.24,-33.22 126.23,-33.23 126.18,-33.28 126.17,-33.31 126.2,-33.37 126.34,-33.46 126.69," +
  "-33.55 126.76,-33.55 126.9,-33.52 126.93,-33.44 126.91,-33.38 126.87,-33.34 126.71,-33.27 126.58,-33.24Z",
  "M126.23,-34.37 126.17,-34.35 126.13,-34.39 126.11,-34.4 126.12,-34.44 126.23,-34.53 126.25,-34.56 126.35,-34.55 126.38" +
  ",-34.5 126.33,-34.43Z",
  "M126.52,-37.74 126.51,-37.6 126.46,-37.61 126.42,-37.62 126.41,-37.65 126.37,-37.77 126.41,-37.82 126.49,-37.78Z",
  "M129.72,-31.66 129.69,-31.64 129.71,-31.72 129.79,-31.79 129.79,-31.74Z",
  "M126.42,-36.49 126.4,-36.43 126.34,-36.47 126.32,-36.61 126.39,-36.57Z",
  "M124.91,-39.54 124.85,-39.51 124.85,-39.56 124.89,-39.6 124.93,-39.61Z",
  "M126.17,-34.73 126.16,-34.71 126.11,-34.71 126.07,-34.78 126.05,-34.84 126.01,-34.87 126.08,-34.92 126.17,-34.83Z",
  "M142.19,-26.62 142.17,-26.62 142.11,-26.72 142.12,-26.73 142.16,-26.71 142.2,-26.65Z",
  "M130.92,-37.48 130.87,-37.45 130.82,-37.48 130.81,-37.51 130.84,-37.54 130.9,-37.55 130.94,-37.53Z",
  "M145.88,-43.46 145.9,-43.45 145.91,-43.45 145.93,-43.46 145.94,-43.45 145.94,-43.43 145.93,-43.43 145.91,-43.42 145.89" +
  ",-43.42 145.89,-43.43 145.88,-43.44 145.87,-43.45 145.87,-43.46Z",
  "M124.74,-37.98 124.75,-37.97 124.75,-37.95 124.74,-37.95 124.72,-37.93 124.7,-37.92 124.66,-37.93 124.62,-37.94 124.64" +
  ",-37.98 124.66,-37.97 124.72,-37.99Z",
]
