import { lazy, Suspense, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import {
  Archive, ArrowDownToLine, ArrowDownUp, BusFront, ChartNoAxesColumn, ChevronRight,
  ClipboardPaste, CloudOff, FileArchive, FileImage, FolderOpen, HardDrive, Layers2, Map as MapIcon,
  MoreHorizontal, Pencil, Plane, Plus, Search, Settings, Ship, Ticket as TicketIcon, TrainFront,
  Trash2, Upload, UserRound, Wallet, X,
} from 'lucide-react'
import TicketCard from './TicketCard'
import Modal from './Modal'
import { importFiles, findDuplicate, validateBackup, exportTravelpass, type ImportDraft } from './importer'
import { assetFromFile, assignTrip, initialize, mergeLibrary, readLibrary, removeTickets, storeTicket, ticketAssetIds } from './storage'
import { createBackup, download, readBackupAssets } from './files'
import { newTicket, ticketDay, ticketRoute, ticketService, type Asset, type Ticket, type TransportType, type Trip } from './model'
import { resolveAirlineBrand } from './airline-logos'
import { airportPlace } from './airports'
import { useCloudLibrary, type Library } from './cloud'
import AccountPanel from './AccountPanel'

type Tab = 'wallet' | 'map' | 'statistics'
type Filter = 'all' | TransportType
type Sort = 'up' | 'down'
type Dialog = 'add' | 'settings' | 'sort' | 'context' | 'trip' | 'delete' | 'demos' | 'original' | 'clipboard' | 'shortcut' | 'account' | null
type EditSession = { ticket: Ticket; mode: 'manual' | 'edit' | 'import'; initialText?: string }

const TicketEditor = lazy(() => import('./Editor'))
const MapPage = lazy(() => import('./Insights').then(module => ({ default: module.MapPage })))
const StatisticsPage = lazy(() => import('./Insights').then(module => ({ default: module.StatisticsPage })))

const tabs = [
  { id: 'wallet', label: 'Wallet', icon: Wallet },
  { id: 'map', label: 'Map', icon: MapIcon },
  { id: 'statistics', label: 'Statistics', icon: ChartNoAxesColumn },
] as const

const filters = [
  { id: 'all', label: 'すべて', icon: Layers2 },
  { id: 'air', label: '航空', icon: Plane },
  { id: 'train', label: '鉄道', icon: TrainFront },
  { id: 'ferry', label: '船舶', icon: Ship },
  { id: 'bus', label: 'バス', icon: BusFront },
  { id: 'other', label: 'その他', icon: TicketIcon },
] as const

const dateKey = ticketDay
const errorText = (error: unknown) => (error instanceof Error ? error.message : '操作を完了できませんでした。')
const normalize = (text: string) => text.normalize('NFKC').toLocaleLowerCase('ja').trim()
const supportedFiles = '.pkpass,.pkpasses,.travelpass,.pdf,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff,.heic,.heif'
const getInitialTab = (): Tab => {
  const hash = location.hash.slice(1)
  return hash === 'map' || hash === 'statistics' ? hash : 'wallet'
}

function Nav({ tab, onSelect }: { tab: Tab; onSelect: (tab: Tab) => void }) {
  return (
    <nav className="nav-list" aria-label="メインナビゲーション">
      {tabs.map(({ id, label, icon: Icon }) => (
        <button key={id} className={id === tab ? 'nav-item active' : 'nav-item'} aria-current={id === tab ? 'page' : undefined} onClick={() => onSelect(id)}>
          <Icon size={21} strokeWidth={1.75} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  )
}

function Row({ icon, label, detail, onClick, danger = false }: { icon: ReactNode; label: string; detail?: string; onClick: () => void; danger?: boolean }) {
  return (
    <button className={danger ? 'action-row danger' : 'action-row'} onClick={onClick}>
      <span className="action-icon">{icon}</span>
      <span className="action-text"><strong>{label}</strong>{detail && <small>{detail}</small>}</span>
      <ChevronRight className="action-arrow" size={17} />
    </button>
  )
}

export default function App() {
  const [library, setLibrary] = useState<Library>({ tickets: [], trips: [], assets: [] })
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<Tab>(getInitialTab)
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [mobileSearch, setMobileSearch] = useState(false)
  const [sort, setSort] = useState<Sort>('up')
  const [grouped, setGrouped] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [targetId, setTargetId] = useState<string | null>(null)
  const [session, setSession] = useState<EditSession | null>(null)
  const [drafts, setDrafts] = useState<ImportDraft[]>([])
  const [draftPosition, setDraftPosition] = useState({ index: 1, total: 1 })
  const [importErrors, setImportErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null)
  const [tripChoice, setTripChoice] = useState('')
  const [tripName, setTripName] = useState('')
  const [clipboardText, setClipboardText] = useState('')
  const [withOriginals, setWithOriginals] = useState(false)
  const [online, setOnline] = useState(navigator.onLine)
  const [logoUrls, setLogoUrls] = useState(new Map<string, string>())
  const input = useRef<HTMLInputElement>(null)
  const unrestrictedInput = useRef<HTMLInputElement>(null)
  const attachmentInput = useRef<HTMLInputElement>(null)
  const backupInput = useRef<HTMLInputElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const inFlight = useRef(false)

  const account = useCloudLibrary(Boolean(dialog || session || drafts.length || busy))
  const accountName = account.cloud?.username
  const { tickets, trips, assets } = account.cloud?.library ?? library
  useEffect(() => {
    setSession(null)
    setDrafts([])
    setExpanded(null)
    setDialog(previous => previous === 'account' ? previous : null)
  }, [accountName])
  const target = tickets.find(ticket => ticket.id === targetId)
  const draft = drafts[0]
  const duplicate = draft && findDuplicate(draft.ticket, tickets)
  const visibleTickets = useMemo(() => {
    const text = normalize(search)
    return tickets.filter(ticket => {
      if (filter !== 'all' && ticket.transportType !== filter) return false
      if (!text) return true
      const airlineLabels = ticket.transportType === 'air' ? [
        resolveAirlineBrand(ticket).name, airportPlace(ticket.origin).name, airportPlace(ticket.destination).name,
      ] : []
      return normalize([
        ticket.operatorName, ticket.origin.name, ticket.origin.code, ticket.destination.name, ticket.destination.code,
        ticketService(ticket), ticketRoute(ticket), ticket.notes, dateKey(ticket),
        trips.find(trip => trip.id === ticket.tripId)?.name, ...airlineLabels,
      ].filter(Boolean).join(' ')).includes(text)
    })
      .sort((a, b) => {
        const first = dateKey(a)
        const second = dateKey(b)
        if (!first || !second) return Number(!first) - Number(!second) || a.createdAt.localeCompare(b.createdAt)
        return (sort === 'up' ? first.localeCompare(second) : second.localeCompare(first)) || a.createdAt.localeCompare(b.createdAt)
      })
  }, [tickets, trips, filter, search, sort])

  async function refresh() {
    setLibrary(await readLibrary())
  }

  function notify(text: string, error = false) {
    setToast({ text, error })
  }

  useEffect(() => {
    let active = true
    initialize().then(readLibrary).then(result => { if (active) setLibrary(result) })
      .catch(error => { if (active) notify(errorText(error), true) })
      .finally(() => { if (active) setLoading(false) })
    const onUrl = () => setTab(getInitialTab())
    const onConnection = () => setOnline(navigator.onLine)
    window.addEventListener('hashchange', onUrl)
    window.addEventListener('online', onConnection)
    window.addEventListener('offline', onConnection)
    return () => {
      active = false
      window.removeEventListener('hashchange', onUrl)
      window.removeEventListener('online', onConnection)
      window.removeEventListener('offline', onConnection)
    }
  }, [])

  useEffect(() => {
    const allowed = new Set(tickets.map(ticket => ticket.operatorLogoId))
    const urls = new Map(assets.filter(asset => allowed.has(asset.id) && /^image\/(png|jpeg|webp)$/.test(asset.mime))
      .map(asset => [asset.id, URL.createObjectURL(asset.blob)]))
    setLogoUrls(urls)
    return () => { urls.forEach(url => URL.revokeObjectURL(url)) }
  }, [assets, tickets])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 4700)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (mobileSearch) searchInput.current?.focus()
  }, [mobileSearch])

  function selectTab(next: Tab) {
    if (next === tab) return
    setTab(next)
    history.replaceState(null, '', next === 'wallet' ? location.pathname + location.search : '#' + next)
    window.scrollTo({ top: 0 })
  }

  function revealTicket(id: string) {
    selectTab('wallet')
    setFilter('all')
    setSearch('')
    setExpanded(id)
    setDialog(null)
    window.setTimeout(() => document.getElementById('ticket-' + id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 90)
  }

  function navigateTicket(id: string, direction: -1 | 1) {
    const index = visibleTickets.findIndex(ticket => ticket.id === id)
    const next = visibleTickets[index + direction]
    if (!next) return
    setExpanded(next.id)
    window.setTimeout(() => document.getElementById('ticket-' + next.id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 130)
  }

  async function loadFiles(files: File[]) {
    if (!files.length || inFlight.current) return
    inFlight.current = true
    setDialog(null)
    setBusy(true)
    setImportErrors([])
    try {
      const result = await importFiles(files)
      setDraftPosition({ index: 1, total: result.drafts.length })
      setDrafts(result.drafts)
      setImportErrors(result.errors)
      if (!result.drafts.length && !result.errors.length) notify('読み込めるファイルがありません。', true)
    } catch (error) {
      notify(errorText(error), true)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function restore(file: File) {
    setDialog(null)
    setBusy(true)
    try {
      if (file.size > 96 * 1024 * 1024) throw new Error('バックアップファイルが大きすぎます。')
      const content: unknown = JSON.parse(await file.text())
      const restored = validateBackup(content)
      const restoredAssets = readBackupAssets(content, restored.tickets)
      if (account.cloud) {
        await account.update({ ...restored, assets: restoredAssets })
      } else {
        await mergeLibrary(restored.tickets, restored.trips, restoredAssets)
        await refresh()
      }
      notify(`${restored.tickets.length}件のチケットを復元しました`)
    } catch (error) {
      notify(errorText(error), true)
    } finally {
      setBusy(false)
    }
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    const files = Array.from(event.dataTransfer.files)
    if (files.length === 1 && /\.json$/i.test(files[0].name)) void restore(files[0])
    else void loadFiles(files)
  }

  function closeEditor() {
    if (!draft) {
      setSession(null)
      return
    }
    setDrafts(current => current.slice(1))
    setDraftPosition(current => ({ ...current, index: current.index + 1 }))
  }

  async function saveFromEditor(ticket: Ticket, additions: { original?: File; attachments: File[] }, action: 'save' | 'update' | 'copy') {
    const replacing = action === 'update' ? duplicate : undefined
    if (action === 'update' && !replacing) throw new Error('更新するチケットが見つかりませんでした。')
    const stamp = new Date().toISOString()
    const saved: Ticket = {
      ...ticket,
      id: replacing?.id || ticket.id,
      createdAt: replacing?.createdAt ?? ticket.createdAt,
      tripId: ticket.tripId ?? replacing?.tripId,
      updatedAt: stamp,
    }
    const newAssets = [draft?.logo, additions.original, ...additions.attachments].filter((file): file is File => !!file).map(assetFromFile)
    let cursor = 0
    if (draft?.logo) saved.operatorLogoId = newAssets[cursor++].id
    else saved.operatorLogoId ??= replacing?.operatorLogoId
    if (additions.original) saved.originalFileId = newAssets[cursor++].id
    else saved.originalFileId ??= replacing?.originalFileId
    const attachmentIds = [...new Set([...(saved.attachmentIds || replacing?.attachmentIds || []), ...newAssets.slice(cursor).map(asset => asset.id)])]
    saved.attachmentIds = attachmentIds.length ? attachmentIds : undefined
    if (account.cloud) {
      await account.update({ tickets: [saved], assets: newAssets }, session?.mode === 'edit' ? session.ticket : undefined)
    } else {
      await storeTicket(saved, newAssets)
      await refresh()
    }
    closeEditor()
    setFilter('all')
    setSearch('')
    selectTab('wallet')
    notify(action === 'update' || session?.mode === 'edit' ? 'チケットを更新しました' : 'チケットを保存しました')
  }

  async function perform(operation: () => Promise<void>, message: string) {
    setBusy(true)
    try {
      await operation()
      if (!account.cloud) await refresh()
      setDialog(null)
      notify(message)
    } catch (error) {
      notify(errorText(error), true)
    } finally {
      setBusy(false)
    }
  }

  function openContext(ticket: Ticket) {
    setTargetId(ticket.id)
    setDialog('context')
  }

  async function exportTicket(ticket: Ticket) {
    try {
      const blob = await exportTravelpass(ticket, assets.filter(asset => ticketAssetIds(ticket).includes(asset.id)))
      const title = [ticket.origin.code || ticket.origin.name, ticket.destination.code || ticket.destination.name].join('-').replace(/[\\/:*?"<>|]/g, '-') || 'ticket'
      download(blob, title + '.travelpass')
      setDialog(null)
      notify('チケットを書き出しました')
    } catch (error) {
      notify(errorText(error), true)
    }
  }

  function openAsset(asset: Asset) {
    const type = asset.mime || asset.blob.type
    if (/^(image\/(png|jpeg|webp|gif|bmp)|application\/pdf)$/.test(type)) {
      const url = URL.createObjectURL(new Blob([asset.blob], { type }))
      window.open(url, '_blank', 'noopener,noreferrer')
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    } else {
      download(asset.blob, asset.name)
    }
  }

  async function makeBackup() {
    setBusy(true)
    try {
      const backup = await createBackup(tickets, trips, assets, withOriginals)
      download(backup, 'transit-wallet-' + new Date().toISOString().slice(0, 10) + '.json')
      setDialog(null)
      notify('バックアップを作成しました')
    } catch (error) {
      notify(errorText(error), true)
    } finally {
      setBusy(false)
    }
  }

  function renderCards(items: Ticket[]) {
    return (
      <div className="ticket-grid">
        {items.map(ticket => {
          const index = visibleTickets.indexOf(ticket)
          return (
            <div className="ticket-slot" key={ticket.id} id={'ticket-' + ticket.id}>
              <TicketCard ticket={ticket} expanded={expanded === ticket.id}
                onToggle={() => setExpanded(current => current === ticket.id ? null : ticket.id)}
                onContext={() => openContext(ticket)}
                onNavigate={direction => navigateTicket(ticket.id, direction)}
                canPrevious={index > 0} canNext={index < visibleTickets.length - 1}
                logoUrl={ticket.operatorLogoId ? logoUrls.get(ticket.operatorLogoId) : undefined} />
            </div>
          )
        })}
      </div>
    )
  }

  const groups = [
    ...trips.map(trip => ({ id: trip.id, name: trip.name, tickets: visibleTickets.filter(ticket => ticket.tripId === trip.id) })),
    { id: 'ungrouped', name: '未分類', tickets: visibleTickets.filter(ticket => !trips.some(trip => trip.id === ticket.tripId)) },
  ].filter(group => group.tickets.length)

  return (
    <div className="app-shell">
      <aside className="desktop-sidebar">
        <button className="brand" aria-label="Transit Wallet ホーム" onClick={() => selectTab('wallet')}>
          <span className="brand-mark"><Wallet size={23} strokeWidth={1.8} /><i /></span>
          <span>Transit Wallet</span>
        </button>
        <Nav tab={tab} onSelect={selectTab} />
        <div className="sidebar-bottom">
          <button className="nav-item" onClick={() => setDialog('account')}><UserRound size={20} strokeWidth={1.7} /><span>マイページ</span></button>
          <button className="nav-item settings-nav" onClick={() => setDialog('settings')}><Settings size={20} strokeWidth={1.7} /><span>設定</span></button>
          <div className="device-status"><span />{accountName ? 'アカウントに保存' : 'この端末に保存'}</div>
        </div>
      </aside>

      <main className={dragging ? 'workspace dragging' : 'workspace'} onDragEnter={event => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        dragDepth.current += 1
        setDragging(true)
      }} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
      onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) }}
      onDrop={handleDrop}>
        <div className="workspace-inner">
          {!online && <div className="offline-notice"><CloudOff size={16} /> オフラインで利用中</div>}
          {tab === 'wallet' && (
            <>
              <header className="wallet-header">
                <div>
                  <h1>Wallet</h1>
                  <p>移動を、手のひらに残す。</p>
                </div>
                <div className="header-actions">
                  <button aria-label="設定" className="icon-button mobile-settings" onClick={() => setDialog('settings')}><MoreHorizontal size={22} /></button>
                  <button className="add-button" onClick={() => setDialog('add')} aria-label="チケットを追加">
                    <Plus size={20} strokeWidth={2.2} /><span>チケットを追加</span>
                  </button>
                </div>
              </header>

              <div className="wallet-tools">
                <div className="segments" role="group" aria-label="交通手段で絞り込む">
                  {filters.filter(item => item.id !== 'other' || tickets.some(ticket => ticket.transportType === 'other')).map(({ id, label, icon: Icon }) => (
                    <button key={id} aria-pressed={filter === id} onClick={() => { setFilter(id); setExpanded(null) }}>
                      <Icon size={16} strokeWidth={1.8} /><span>{label}</span>
                    </button>
                  ))}
                </div>
                <label className={mobileSearch || search ? 'search-field search-open' : 'search-field'}>
                  <Search size={17} strokeWidth={1.8} />
                  <input ref={searchInput} id="pass-search" type="search" placeholder="チケットを検索" aria-label="チケットを検索" value={search} onChange={event => setSearch(event.target.value)} />
                  {search && <button className="icon-button clear-search" aria-label="検索をクリア" onClick={() => setSearch('')}><X size={14} /></button>}
                </label>
              </div>

              <section className="collection" aria-labelledby="collection-title">
                <div className="collection-header">
                  <div className="collection-title"><h2 id="collection-title">コレクション</h2><span>{loading ? '—' : visibleTickets.length} {visibleTickets.length === 1 ? 'PASS' : 'PASSES'}</span></div>
                  <div className="collection-controls">
                    <button className="icon-button mobile-search-toggle" aria-label={mobileSearch || search ? '検索欄を閉じる' : '検索欄を開く'} aria-controls="pass-search" aria-expanded={mobileSearch || !!search}
                      onClick={() => { setMobileSearch(!(mobileSearch || search)); setSearch('') }}><Search size={17} strokeWidth={1.7} /></button>
                    <button className="sort-button" aria-label="コレクションの表示設定" onClick={() => setDialog('sort')}><ArrowDownUp size={16} strokeWidth={1.7} /><span>表示設定</span></button>
                  </div>
                </div>
                {loading ? <div className="empty-panel" role="status">チケットを読み込み中…</div> : visibleTickets.length ? (
                  grouped ? <div className="trip-groups">{groups.map(group => (
                    <section className="trip-group" key={group.id} aria-label={group.name}>
                      <h3><Layers2 size={16} />{group.name}<span>{group.tickets.length}</span></h3>
                      {renderCards(group.tickets)}
                    </section>
                  ))}</div> : renderCards(visibleTickets)
                ) : (
                  <div className="empty-panel">
                    <span className="empty-icon"><TicketIcon size={26} strokeWidth={1.5} /></span>
                    <h3>{search || filter !== 'all' ? '一致するチケットがありません' : 'チケットはまだありません'}</h3>
                    <button className="text-button" onClick={() => {
                      if (search || filter !== 'all') { setSearch(''); setFilter('all') }
                      else setDialog('add')
                    }}>{search || filter !== 'all' ? '絞り込みを解除' : '最初のチケットを追加'}</button>
                  </div>
                )}
              </section>

              <button type="button" className={'dropzone' + (dragging ? ' dropzone-active' : '')} onClick={() => input.current?.click()}>
                <span className="drop-icon"><Upload size={20} strokeWidth={1.65} /></span>
                <span className="drop-text">
                  <strong>{dragging ? 'ここにファイルをドロップ' : 'パスファイルをインポート'}</strong>
                  <span className="drop-wide">.pkpass、.pkpasses、.travelpass をここにドロップ</span>
                  <span className="drop-narrow">.pkpass / .pkpasses / .travelpass</span>
                </span>
                <span className="drop-action"><span>ファイルを選択</span><ChevronRight size={16} strokeWidth={1.8} aria-hidden="true" /></span>
              </button>
            </>
          )}
          <Suspense fallback={<div className="empty-panel" role="status">読み込み中…</div>}>
            {tab === 'map' && <MapPage tickets={tickets} trips={trips} onOpen={revealTicket} />}
            {tab === 'statistics' && <StatisticsPage tickets={tickets} onOpen={revealTicket} />}
          </Suspense>
        </div>
      </main>

      <div className="mobile-nav"><Nav tab={tab} onSelect={selectTab} /></div>

      <input ref={input} type="file" hidden multiple accept={supportedFiles} aria-label="パスファイルを選ぶ" onChange={event => { void loadFiles(Array.from(event.target.files || [])); event.target.value = '' }} />
      <input ref={unrestrictedInput} type="file" hidden multiple aria-label="すべてのファイルから選ぶ" onChange={event => { void loadFiles(Array.from(event.target.files || [])); event.target.value = '' }} />
      <input ref={attachmentInput} type="file" hidden multiple accept="application/pdf,image/*,.heic,.heif" aria-label="PDF・画像を選ぶ" onChange={event => { void loadFiles(Array.from(event.target.files || [])); event.target.value = '' }} />
      <input ref={backupInput} type="file" hidden accept="application/json,.json" aria-label="バックアップファイルを選ぶ" onChange={event => { const file = event.target.files?.[0]; if (file) void restore(file); event.target.value = '' }} />

      {dialog === 'add' && (
        <Modal title="チケットを追加" onClose={() => setDialog(null)}>
          <div className="action-list">
            <Row icon={<FileArchive size={20} />} label="Apple Walletパスを読み込む" detail=".pkpass・.pkpasses・.travelpass" onClick={() => input.current?.click()} />
            <Row icon={<Pencil size={19} />} label="チケットを手動で作成" detail="移動の記録を入力" onClick={() => { setDialog(null); setSession({ ticket: newTicket(), mode: 'manual' }) }} />
            <Row icon={<FileImage size={20} />} label="PDF・画像を追加" detail="スクリーンショットやチケットの原本" onClick={() => attachmentInput.current?.click()} />
            <Row icon={<ClipboardPaste size={20} />} label="クリップボードから追加" detail="コピーした予約情報を貼り付け" onClick={() => { setClipboardText(''); setDialog('clipboard') }} />
            <Row icon={<HardDrive size={20} />} label="バックアップから復元" onClick={() => backupInput.current?.click()} />
          </div>
          <button className="text-button full-text-button" onClick={() => unrestrictedInput.current?.click()}>すべてのファイルから選ぶ</button>
        </Modal>
      )}

      {dialog === 'clipboard' && (
        <Modal title="予約情報を貼り付け" onClose={() => setDialog(null)}>
          <div className="sheet-body">
            <textarea className="form-control paste-area" value={clipboardText} onChange={event => setClipboardText(event.target.value)} placeholder="便名、日付、区間などを含む予約情報" aria-label="予約情報" maxLength={15000} />
            <div className="sheet-footer">
              <button className="secondary-button" onClick={async () => {
                try { setClipboardText((await navigator.clipboard.readText()).slice(0, 15000)) }
                catch { notify('入力欄に直接貼り付けてください。', true) }
              }}>貼り付け</button>
              <button className="primary-button" disabled={!clipboardText.trim()} onClick={() => {
                setSession({ ticket: newTicket(), mode: 'manual', initialText: clipboardText })
                setDialog(null)
              }}>情報を確認</button>
            </div>
          </div>
        </Modal>
      )}

      {dialog === 'sort' && (
        <Modal title="コレクションの表示設定" onClose={() => setDialog(null)}>
          <div className="sheet-body sort-options">
            <label><input type="radio" name="sort" checked={sort === 'up'} onChange={() => setSort('up')} /> 日付が古い順</label>
            <label><input type="radio" name="sort" checked={sort === 'down'} onChange={() => setSort('down')} /> 日付が新しい順</label>
            <label><input type="checkbox" checked={grouped} onChange={event => setGrouped(event.target.checked)} /> 旅行ごとに表示</label>
            <button className="primary-button" onClick={() => setDialog(null)}>完了</button>
          </div>
        </Modal>
      )}

      {dialog === 'settings' && (
        <Modal title="設定" onClose={() => setDialog(null)}>
          <div className="action-list">
            <Row icon={<UserRound size={20} />} label="マイページ" onClick={() => setDialog('account')} />
            <Row icon={<ArrowDownToLine size={20} />} label="バックアップを書き出す" detail="この端末にファイルを保存" onClick={() => void makeBackup()} />
            <label className="check-row"><input type="checkbox" checked={withOriginals} onChange={event => setWithOriginals(event.target.checked)} />保存済みの原本・添付ファイルを含める</label>
            <Row icon={<HardDrive size={20} />} label="バックアップから復元" onClick={() => backupInput.current?.click()} />
            <Row icon={<FolderOpen size={20} />} label="iPhoneから読み込む" onClick={() => setDialog('shortcut')} />
            {tickets.some(ticket => ticket.isDemo) && <Row icon={<Trash2 size={19} />} label="サンプルチケットを削除" danger onClick={() => setDialog('demos')} />}
          </div>
        </Modal>
      )}

      {dialog === 'account' && (
        <Modal title="マイページ" onClose={() => setDialog(null)}>
          <AccountPanel account={account} onRestore={() => backupInput.current?.click()} />
        </Modal>
      )}

      {dialog === 'shortcut' && (
        <Modal title="iPhoneから読み込む" onClose={() => setDialog(null)}>
          <div className="sheet-body instruction-sheet">
            <ol>
              <li>メールや共有メニューで受け取ったパスを「ファイル」に保存します。</li>
              <li>ショートカットを使う場合は、ファイルを受け取る共有用ショートカットに「ファイルを保存」を設定します。</li>
              <li>Transit Walletで「ファイルを選択」を押し、保存したパスを開きます。</li>
            </ol>
            <p>発行元によって、Apple Walletの共有メニューにファイルが表示されるかどうかが異なります。</p>
            <button className="primary-button" onClick={() => input.current?.click()}>ファイルを選択</button>
          </div>
        </Modal>
      )}

      {dialog === 'context' && target && (
        <Modal title={ticketRoute(target)} onClose={() => setDialog(null)}>
          <div className="action-list">
            <Row icon={<TicketIcon size={20} />} label="詳細を表示" onClick={() => revealTicket(target.id)} />
            <Row icon={<Pencil size={19} />} label="編集" onClick={() => { setDialog(null); setSession({ ticket: target, mode: 'edit' }) }} />
            {(target.originalFileId || target.attachmentIds?.length) ? <Row icon={<FolderOpen size={20} />} label="原本を表示" onClick={() => setDialog('original')} /> : null}
            <Row icon={<Layers2 size={20} />} label="旅行に追加" onClick={() => { setTripChoice(target.tripId || ''); setTripName(''); setDialog('trip') }} />
            <Row icon={<Archive size={20} />} label="エクスポート" detail=".travelpass" onClick={() => void exportTicket(target)} />
            <Row icon={<Trash2 size={19} />} label="削除" danger onClick={() => setDialog('delete')} />
          </div>
        </Modal>
      )}

      {dialog === 'original' && target && (
        <Modal title="原本・添付ファイル" onClose={() => setDialog(null)}>
          <div className="action-list">
            {assets.filter(asset => [target.originalFileId, ...(target.attachmentIds || [])].includes(asset.id)).map(asset =>
              <Row key={asset.id} icon={<FolderOpen size={19} />} label={asset.name} detail={`${Math.ceil(asset.blob.size / 1024)} KB`} onClick={() => openAsset(asset)} />)}
          </div>
        </Modal>
      )}

      {dialog === 'trip' && target && (
        <Modal title="旅行に追加" onClose={() => setDialog(null)}>
          <form className="sheet-body trip-form" onSubmit={event => {
            event.preventDefault()
            const selected = tripChoice === 'new' ? { id: crypto.randomUUID(), name: tripName.trim() } : trips.find(trip => trip.id === tripChoice)
            if (tripChoice === 'new' && !selected?.name) return
            const changes = { tickets: [{ ...target, tripId: selected?.id, updatedAt: new Date().toISOString() }], trips: selected ? [selected] : [] }
            void perform(() => account.cloud ? account.update(changes, target) : assignTrip(target, selected),
              selected ? '旅行に追加しました' : '旅行の分類を解除しました')
          }}>
            <label>旅行<select className="form-control" value={tripChoice} onChange={event => setTripChoice(event.target.value)}>
              <option value="">未分類</option>
              {trips.map(trip => <option key={trip.id} value={trip.id}>{trip.name}</option>)}
              <option value="new">新しい旅行</option>
            </select></label>
            {tripChoice === 'new' && <label>旅行名<input className="form-control" value={tripName} onChange={event => setTripName(event.target.value)} maxLength={80} required /></label>}
            <button type="submit" className="primary-button" disabled={busy}>保存</button>
          </form>
        </Modal>
      )}

      {(dialog === 'delete' && target || dialog === 'demos') && (
        <Modal title={dialog === 'demos' ? 'サンプルチケットを削除' : 'チケットを削除'} onClose={() => setDialog(null)}>
          <div className="sheet-body">
            <p>{dialog === 'demos' ? 'サンプルチケットをすべて削除します。' : `${ticketRoute(target!)} の記録を削除します。`}</p>
            <div className="sheet-footer">
              <button className="secondary-button" onClick={() => setDialog(null)}>キャンセル</button>
              <button className="primary-button destructive-button" disabled={busy} onClick={() => {
                const ids = dialog === 'demos' ? tickets.filter(ticket => ticket.isDemo).map(ticket => ticket.id) : [target!.id]
                void perform(() => account.cloud ? account.update({ removed: ids }) : removeTickets(ids), '削除しました')
              }}>削除</button>
            </div>
          </div>
        </Modal>
      )}

      <Suspense fallback={<div className="busy-toast" role="status">プレビューを読み込み中…</div>}>
        {draft && <TicketEditor key={draft.ticket.id} ticket={draft.ticket} mode="import" position={draftPosition} original={draft.original}
          duplicate={duplicate} attachment={draft.attachments?.[0]} initialAttachments={draft.attachments}
          logo={draft.logo} trips={trips} onClose={closeEditor} onSave={saveFromEditor} />}
        {!draft && session && <TicketEditor key={session.ticket.id} {...session} trips={trips}
          savedLogoUrl={session.ticket.operatorLogoId ? logoUrls.get(session.ticket.operatorLogoId) : undefined}
          onClose={closeEditor} onSave={saveFromEditor} />}
      </Suspense>

      {!draft && !session && !dialog && importErrors.length > 0 && (
        <Modal title="一部のファイルを読み込めませんでした" onClose={() => setImportErrors([])}>
          <div className="sheet-body"><ul className="import-errors">{importErrors.map((message, index) => <li key={index}>{message}</li>)}</ul>
            <button className="primary-button" onClick={() => setImportErrors([])}>閉じる</button>
          </div>
        </Modal>
      )}

      {busy && !dialog && <div className="busy-toast" role="status">ファイルを処理しています…</div>}
      {toast && <div className={toast.error ? 'toast toast-error' : 'toast'} role={toast.error ? 'alert' : 'status'}>{toast.text}<button aria-label="通知を閉じる" onClick={() => setToast(null)}><X size={16} /></button></div>}
    </div>
  )
}
