import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AlertCircle, ArrowRight, BusFront, ChevronDown, ClipboardPaste, FileText, ImagePlus, Plane, Ship, Ticket as TicketIcon, TrainFront, X } from 'lucide-react'
import { ticketPlace, transport, transportTypes } from './model'
import type { LocationInfo, Ticket, Trip } from './model'
import { AirlineBrand } from './AirlineBrand'
import { resolveAirlineBrand } from './airline-logos'
import { airportPlace } from './airports'
import { ticketColors } from './ticket-colors'
import './editor.css'

type SaveAction = 'save' | 'update' | 'copy'

interface Props {
  ticket: Ticket
  mode: 'manual' | 'edit' | 'import'
  onClose: () => void
  onSave: (ticket: Ticket, assets: { original?: File; attachments: File[] }, action: SaveAction) => Promise<void> | void
  position?: { index: number; total: number }
  original?: File
  duplicate?: Ticket
  attachment?: File
  initialAttachments?: File[]
  initialText?: string
  trips?: Trip[]
  logo?: Blob
  savedLogoUrl?: string
}

const icons = { air: Plane, train: TrainFront, ferry: Ship, bus: BusFront, other: TicketIcon }
const statusLabels = { unknown: '未設定', planned: '予定', completed: '利用済み', cancelled: 'キャンセル済み' }
const attachmentTypes = 'application/pdf,image/*,.pdf,.heic,.heif,.avif'

const detailFields: { key: 'carNumber' | 'seatNumber' | 'travelClass' | 'cabin' | 'gate' | 'platform' | 'terminal' | 'routeName' | 'vehicleModel' | 'vehicleIdentifier'; label: string; placeholder?: string }[] = [
  { key: 'seatNumber', label: '座席', placeholder: '例　15A' },
  { key: 'travelClass', label: 'クラス', placeholder: '例　普通席' },
  { key: 'carNumber', label: '号車' },
  { key: 'cabin', label: '客室' },
  { key: 'gate', label: '搭乗口' },
  { key: 'platform', label: '乗り場' },
  { key: 'terminal', label: 'ターミナル' },
  { key: 'routeName', label: '路線名' },
  { key: 'vehicleModel', label: '車両形式・機材' },
  { key: 'vehicleIdentifier', label: '編成・機体番号' },
]

function convertDateTime(value: string, previous?: string) {
  if (!value) return undefined
  if (value === previous?.slice(0, 16)) return previous
  return value + (previous?.match(/(?:Z|[+-]\d{2}:?\d{2})$/)?.[0] || '')
}

function cleanPlace(location: LocationInfo) {
  const name = location.name.trim()
  const code = location.code?.trim()
  return { ...location, name, code: code || undefined, subtitle: location.subtitle?.trim() || undefined }
}

function PreviewPlace({ location, placeholder, showAirportName }: { location: LocationInfo; placeholder: string; showAirportName: boolean }) {
  const place = location.name || location.code ? ticketPlace(location) : placeholder
  const airportName = location.subtitle || (location.name !== place ? location.name : '')
  return (
    <span className="editor-preview-place" data-code={showAirportName && location.code ? '' : undefined}>
      <b>{place}</b>
      {showAirportName && location.code && airportName && <small>{airportName}</small>}
    </span>
  )
}

export default function TicketEditor({
  ticket, mode, onClose, onSave, position, original, duplicate, attachment, initialAttachments, initialText, trips = [], logo, savedLogoUrl,
}: Props) {
  const [draft, setDraft] = useState(ticket)
  const [files, setFiles] = useState<File[]>(initialAttachments ?? (attachment ? [attachment] : []))
  const [retain, setRetain] = useState(false)
  const [logoUrl, setLogoUrl] = useState('')
  const [clipboard, setClipboard] = useState(initialText || '')
  const [showClipboard, setShowClipboard] = useState(initialText !== undefined)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')
  const [saving, setSaving] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const currentExtraction = useRef<AbortController | null>(null)
  const label = useId()
  const formId = useId()
  const Icon = icons[draft.transportType]
  const isAir = draft.transportType === 'air'
  const origin = isAir ? airportPlace(draft.origin) : draft.origin
  const destination = isAir ? airportPlace(draft.destination) : draft.destination

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  useEffect(() => {
    if (!logo) return
    const url = URL.createObjectURL(logo)
    setLogoUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [logo])

  async function applyText(text: string) {
    if (!text.trim()) {
      setError('予約情報のテキストを貼り付けてください。')
      return
    }
    const { ticketFromText } = await import('./extract')
    setError('')
    setDraft(previous => ticketFromText(text, previous))
    setNotice('予約情報を反映しました。保存する前に内容をご確認ください。')
  }

  async function readFile(file: File) {
    currentExtraction.current?.abort()
    const controller = new AbortController()
    currentExtraction.current = controller
    setError('')
    setNotice('')
    setProgress('読み込みを準備しています…')
    try {
      const { extractFile, ticketFromText } = await import('./extract')
      const text = await extractFile(file, setProgress, controller.signal)
      if (controller.signal.aborted) return
      if (!text.trim()) {
        setNotice('読み取れる文字が見つかりませんでした。チケット情報を入力できます。')
        return
      }
      setDraft(previous => ticketFromText(text, previous))
      setNotice('読み取った内容を反映しました。保存する前に内容をご確認ください。')
    } catch {
      if (!controller.signal.aborted) {
        setError('文字を読み取れませんでした。添付したまま情報を手入力できます。')
      }
    } finally {
      if (!controller.signal.aborted) setProgress('')
    }
  }

  useEffect(() => {
    if (attachment && (ticket.source === 'pdf' || ticket.source === 'image')) void readFile(attachment)
    else if (initialText?.trim()) void applyText(initialText)
    return () => currentExtraction.current?.abort()
  }, [attachment, initialText])

  function update<K extends keyof Ticket>(key: K, value: Ticket[K]) {
    setDraft(previous => ({ ...previous, [key]: value }))
  }

  function updateLocation(key: 'origin' | 'destination', name: string) {
    setDraft(previous => ({
      ...previous,
      [key]: name === (previous[key].name || previous[key].code) ? previous[key]
        : { name },
    }))
  }

  async function addAttachments(selected: File[]) {
    if (!selected.length) return
    const { prepareAttachment } = await import('./importer')
    const accepted: File[] = []
    let invalid = 0
    for (const file of selected) {
      try {
        accepted.push(await prepareAttachment(file))
      } catch {
        invalid++
      }
    }
    setFiles(previous => [...previous, ...accepted].slice(0, 10))
    setError(invalid ? '読み込めない添付ファイルがありました。PDFまたは画像を12 MB以下で選んでください。' : '')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || progress) return
    setError('')
    if (!draft.operatorName.trim() && !draft.origin.name.trim() && !draft.origin.code && !draft.destination.name.trim() && !draft.destination.code) {
      setError('交通事業者、出発地、到着地のいずれかを入力してください。')
      return
    }

    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    const action: SaveAction = submitter?.value === 'update' ? 'update' : duplicate ? 'copy' : 'save'
    setSaving(true)
    try {
      await onSave({
        ...draft,
        operatorName: draft.operatorName.trim(),
        origin: cleanPlace(origin),
        destination: cleanPlace(destination),
        distanceMethod: draft.distanceKm === undefined ? undefined
          : draft.distanceKm === ticket.distanceKm ? ticket.distanceMethod : 'manual',
        updatedAt: new Date().toISOString(),
      }, { original: retain ? original : undefined, attachments: files }, action)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'チケットを保存できませんでした。')
    } finally {
      setSaving(false)
    }
  }

  const previewLogoUrl = logoUrl || savedLogoUrl
  const airline = isAir ? resolveAirlineBrand(draft, previewLogoUrl) : undefined
  const { color, ink } = ticketColors(draft, airline?.appearance)
  const title = mode === 'edit' ? 'チケットを編集' : mode === 'import' ? 'インポートを確認' : 'チケットを追加'

  return (
    <dialog
      ref={dialog}
      className="editor-dialog"
      aria-labelledby={label}
      onClick={event => { if (event.target === event.currentTarget && !saving) onClose() }}
      onCancel={event => { event.preventDefault(); if (!saving) onClose() }}
    >
      <div className="editor-sheet">
        <header className="editor-head">
          <div>
            {position && position.total > 1 && <p className="editor-position">{position.index} / {position.total} 件目</p>}
            <h2 id={label}>{title}</h2>
          </div>
          <button type="button" className="editor-close" onClick={onClose} disabled={saving} aria-label="閉じる"><X size={20} /></button>
        </header>

        <form id={formId} className="editor-form" onSubmit={save}>
          <div className="editor-preview" style={{ backgroundColor: color, color: ink }}>
            <div className="editor-preview-line">
              {airline ? <AirlineBrand name={airline.name} assetUrl={airline.assetUrl} passLogoUrl={airline.passLogoUrl} /> : (
                <>
                  {previewLogoUrl ? <img src={previewLogoUrl} alt="" /> : <Icon size={17} aria-hidden="true" />}
                  <span>{draft.operatorName || transport[draft.transportType].label}</span>
                </>
              )}
              {draft.travelDate && <time dateTime={draft.travelDate}>{draft.travelDate.replaceAll('-', '.')}</time>}
            </div>
            <div className={isAir ? 'editor-preview-line editor-preview-route editor-preview-air-route' : 'editor-preview-line editor-preview-route'}>
              <PreviewPlace location={origin} placeholder="出発地" showAirportName={isAir} />
              <ArrowRight size={20} aria-hidden="true" />
              <PreviewPlace location={destination} placeholder="到着地" showAirportName={isAir} />
              {draft.serviceNumber || draft.serviceName ? <small>{draft.serviceNumber || draft.serviceName}</small> : null}
            </div>
          </div>

          {duplicate && <div className="editor-warning"><AlertCircle size={17} /><div><strong>同じパスが見つかりました</strong><p>既存の記録を更新するか、別のチケットとして保存できます。</p></div></div>}
          {draft.signatureStatus === 'unverified' && mode === 'import' && <small className="editor-signature">署名未検証</small>}
          {progress && <p className="editor-progress" role="status"><span />{progress}</p>}
          {notice && <p className="editor-notice" role="status">{notice}</p>}
          {error && <p className="editor-error" role="alert"><AlertCircle size={16} />{error}</p>}

          <div className="editor-grid">
            <label>交通手段
              <select value={draft.transportType} onChange={event => update('transportType', event.currentTarget.value as Ticket['transportType'])}>
                {transportTypes.map(type => <option key={type} value={type}>{transport[type].label}</option>)}
              </select>
            </label>
            <label>交通事業者<input value={draft.operatorName} onChange={event => update('operatorName', event.currentTarget.value)} maxLength={120} placeholder="例　JAPAN AIRLINES" /></label>
            <label>出発地<input value={draft.origin.name || draft.origin.code || ''} onChange={event => updateLocation('origin', event.currentTarget.value)} maxLength={80} placeholder={isAir ? '例　IWJ' : '出発地の名前'} /></label>
            <label>到着地<input value={draft.destination.name || draft.destination.code || ''} onChange={event => updateLocation('destination', event.currentTarget.value)} maxLength={80} placeholder={isAir ? '例　HND' : '到着地の名前'} /></label>
            <label>利用日<input type="date" value={draft.travelDate || ''} onChange={event => update('travelDate', event.currentTarget.value || undefined)} /></label>
            <label>利用状況<select value={draft.travelStatus} onChange={event => update('travelStatus', event.currentTarget.value as Ticket['travelStatus'])}>
              {Object.entries(statusLabels).map(([status, name]) => <option key={status} value={status}>{name}</option>)}
            </select></label>
            <label>便・列車番号<input value={draft.serviceNumber || ''} onChange={event => update('serviceNumber', event.currentTarget.value || undefined)} maxLength={60} placeholder="例　JL121" /></label>
            <label>列車名・サービス名<input value={draft.serviceName || ''} onChange={event => update('serviceName', event.currentTarget.value || undefined)} maxLength={100} placeholder="例　のぞみ" /></label>
            <label className="editor-date-time">出発日時<input type="datetime-local" value={draft.departureDateTime?.slice(0, 16) || ''} onChange={event => update('departureDateTime', convertDateTime(event.currentTarget.value, draft.departureDateTime))} /></label>
            <label className="editor-date-time">到着日時<input type="datetime-local" value={draft.arrivalDateTime?.slice(0, 16) || ''} onChange={event => update('arrivalDateTime', convertDateTime(event.currentTarget.value, draft.arrivalDateTime))} /></label>
            {detailFields.slice(0, 2).map(({ key, label: fieldLabel, placeholder }) =>
              <label key={key}>{fieldLabel}<input value={draft[key] || ''} onChange={event => update(key, event.currentTarget.value || undefined)} maxLength={70} placeholder={placeholder} /></label>
            )}
          </div>

          <details className="editor-disclosure" open={detailFields.slice(2).some(({ key }) => !!ticket[key]) || !!ticket.notes || undefined}>
            <summary>詳細情報<ChevronDown size={17} /></summary>
            <div className="editor-grid">
              {detailFields.slice(2).map(({ key, label: fieldLabel }) =>
                <label key={key}>{fieldLabel}<input value={draft[key] || ''} onChange={event => update(key, event.currentTarget.value || undefined)} maxLength={100} /></label>
              )}
              {(['origin', 'destination'] as const).map(key =>
                <label key={key}>{key === 'origin' ? '出発地コード' : '到着地コード'}<input value={draft[key].code || ''} onChange={event => update(key, { ...draft[key], code: event.currentTarget.value || undefined })} maxLength={16} /></label>
              )}
              <label>移動距離 (km)<input type="number" min="0" step="any" value={draft.distanceKm ?? ''} onChange={event => update('distanceKm', event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber)} /></label>
              <label>移動時間 (分)<input type="number" min="0" step="1" value={draft.durationMinutes ?? ''} onChange={event => update('durationMinutes', event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber)} /></label>
              <label>運賃<input type="number" min="0" step="any" value={draft.price ?? ''} onChange={event => update('price', event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber)} /></label>
              <label>通貨コード<input value={draft.currency || ''} onChange={event => update('currency', event.currentTarget.value.toUpperCase() || undefined)} maxLength={3} placeholder="JPY" /></label>
              {trips.length > 0 && <label className="editor-wide">旅行グループ<select value={draft.tripId || ''} onChange={event => update('tripId', event.currentTarget.value || undefined)}>
                <option value="">指定しない</option>
                {trips.map(trip => <option key={trip.id} value={trip.id}>{trip.name}</option>)}
              </select></label>}
              <label className="editor-wide">メモ<textarea value={draft.notes || ''} onChange={event => update('notes', event.currentTarget.value || undefined)} maxLength={2000} rows={3} /></label>
            </div>
          </details>

          <details className="editor-disclosure">
            <summary>位置情報・タイムゾーン<ChevronDown size={17} /></summary>
            <div className="editor-grid">
              {(['origin', 'destination'] as const).map(key => {
                const place = key === 'origin' ? '出発地' : '到着地'
                return <div className="editor-coordinate" key={key}>
                  <label>{place}の緯度<input type="number" min="-90" max="90" step="any" value={draft[key].latitude ?? ''} onChange={event => update(key, { ...draft[key], latitude: event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber })} /></label>
                  <label>{place}の経度<input type="number" min="-180" max="180" step="any" value={draft[key].longitude ?? ''} onChange={event => update(key, { ...draft[key], longitude: event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber })} /></label>
                  <label>{place}のタイムゾーン<input value={draft[key].timezone || ''} onChange={event => update(key, { ...draft[key], timezone: event.currentTarget.value || undefined })} maxLength={64} placeholder="Asia/Tokyo" /></label>
                </div>
              })}
            </div>
          </details>

          {original && <label className="editor-retain"><input type="checkbox" checked={retain} onChange={event => setRetain(event.currentTarget.checked)} /><span>原本をこの端末に保存する<small>{original.name}</small></span></label>}

          {files.length > 0 && <ul className="editor-attachments">
            {files.map((file, index) => <li key={`${file.name}-${index}`}>
              <FileText size={16} aria-hidden="true" /><span title={file.name}>{file.name}</span>
              <button type="button" className="editor-link" disabled={!!progress} onClick={() => void readFile(file)}>読み取る</button>
              <button type="button" className="editor-clear" aria-label={`${file.name}を外す`} onClick={() => setFiles(previous => previous.filter((_, n) => n !== index))}><X size={16} /></button>
            </li>)}
          </ul>}

          <div className="editor-additions">
            <label className="editor-file"><ImagePlus size={16} />PDF・画像を添付<input tabIndex={0} type="file" accept={attachmentTypes} multiple onChange={event => {
              void addAttachments(Array.from(event.currentTarget.files || []))
              event.currentTarget.value = ''
            }} /></label>
            <button type="button" className="editor-link" onClick={() => setShowClipboard(show => !show)} aria-expanded={showClipboard}><ClipboardPaste size={16} />予約情報を貼り付け</button>
          </div>
          {showClipboard && <div className="editor-clipboard">
            <label>予約情報<textarea value={clipboard} maxLength={15000} rows={4} placeholder="予約メールなどのテキストを貼り付け" onChange={event => setClipboard(event.currentTarget.value)} /></label>
            <button type="button" className="editor-secondary" onClick={() => void applyText(clipboard)} disabled={!!progress}>テキストを解析</button>
          </div>}
        </form>

        <footer className="editor-foot">
          <button type="button" className="editor-secondary" onClick={onClose} disabled={saving}>{position && position.total > 1 ? 'スキップ' : 'キャンセル'}</button>
          <div>
            {duplicate && <button type="submit" form={formId} value="copy" className="editor-secondary" disabled={saving || !!progress}>別記録として保存</button>}
            <button type="submit" form={formId} value={duplicate ? 'update' : 'save'} className="editor-primary" disabled={saving || !!progress}>
              {saving ? '保存中…' : duplicate ? '既存を更新' : '保存'}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  )
}
