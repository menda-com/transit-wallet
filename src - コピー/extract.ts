import type { Ticket, TransportType } from './model'

const pdfRoot = '../node_modules/pdfjs-dist/'
const pdfAssets = import.meta.glob<string>([
  '../node_modules/pdfjs-dist/cmaps/*.bcmap',
  '../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}',
  '../node_modules/pdfjs-dist/wasm/*.{wasm,js}',
], { import: 'default', query: '?url&no-inline', eager: true })
const pdfAssetFolders = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' }

class LocalPdfAssets {
  async fetch({ kind, filename }: { kind: keyof typeof pdfAssetFolders; filename: string }) {
    const url = pdfAssets[`${pdfRoot}${pdfAssetFolders[kind]}/${filename}`]
    if (!url) throw new Error('PDFの補助データを読み込めませんでした。')
    const response = await fetch(url)
    if (!response.ok) throw new Error('PDFの補助データを読み込めませんでした。')
    return new Uint8Array(await response.arrayBuffer())
  }
}

type Progress = (message: string) => void

async function recognize(input: HTMLCanvasElement | File, progress: Progress, signal: AbortSignal) {
  const [{ createWorker, OEM, PSM }, { default: workerPath }, { default: corePath }] =
    await Promise.all([
      import('tesseract.js'),
      import('tesseract.js/dist/worker.min.js?url'),
      import('tesseract.js-core/tesseract-core-lstm.wasm.js?url'),
    ])
  signal.throwIfAborted()
  const langPath = new URL(`${import.meta.env.BASE_URL}ocr/`, location.origin).href

  let reportWorkerError: (cause: unknown) => void = () => {}
  const workerError = new Promise<never>((_, reject) => { reportWorkerError = reject })
  const worker = await Promise.race([
    workerError,
    createWorker('eng+jpn', OEM.LSTM_ONLY, {
      workerPath, corePath, langPath, workerBlobURL: false,
      cacheMethod: 'none',
      errorHandler: reportWorkerError,
      logger: ({ status, progress: fraction }) => {
        if (status === 'recognizing text') progress(`文字を認識中… ${Math.round(fraction * 100)}%`)
      },
    }),
  ])

  const terminate = () => { void worker.terminate() }
  signal.addEventListener('abort', terminate, { once: true })
  try {
    signal.throwIfAborted()
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT })
    const { data } = await worker.recognize(input)
    return data.text.slice(0, 15000)
  } finally {
    signal.removeEventListener('abort', terminate)
    await worker.terminate()
  }
}

async function imageCanvas(file: File) {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('画像を読み込めませんでした。')
    context.fillStyle = 'white'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function extractFile(file: File, progress: Progress, signal: AbortSignal) {
  signal.throwIfAborted()
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
    progress('画像から文字を読み取っています…')
    return recognize(await imageCanvas(file), progress, signal)
  }
  progress('PDFから文字を読み取っています…')
  const [pdf, { default: workerPath }] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  pdf.GlobalWorkerOptions.workerSrc = workerPath
  const data = new Uint8Array(await file.arrayBuffer())
  signal.throwIfAborted()
  const task = pdf.getDocument({ data, BinaryDataFactory: LocalPdfAssets, useWorkerFetch: false })
  const abort = () => { void task.destroy().catch(() => {}) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    const documentPdf = await task.promise
    const blocks = []
    for (let pageNumber = 1; pageNumber <= Math.min(5, documentPdf.numPages); pageNumber++) {
      signal.throwIfAborted()
      const page = await documentPdf.getPage(pageNumber)
      const content = await page.getTextContent()
      blocks.push(content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join(''))
      page.cleanup()
    }
    const text = blocks.join('\n').trim().slice(0, 15000)
    if (text.replace(/\s/g, '').length >= 20) return text

    progress('スキャンPDFの1ページ目を認識しています…')
    const page = await documentPdf.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: Math.min(2.5, 2200 / Math.max(base.width, base.height)) })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const canvasContext = canvas.getContext('2d')
    if (!canvasContext) throw new Error('PDFを画像に変換できませんでした。')
    await page.render({ canvas, canvasContext, viewport }).promise
    return await recognize(canvas, progress, signal)
  } finally {
    signal.removeEventListener('abort', abort)
    if (!signal.aborted) await task.destroy()
  }
}

const pad = (value: string) => value.padStart(2, '0')
const formatTime = (value?: string) => {
  const match = value?.match(/\b([01]?\d|2[0-3])\s*[:時]\s*([0-5]\d)(?:分|\b)/)
  return match ? `${pad(match[1])}:${match[2]}` : undefined
}

const operators: { pattern: RegExp; name: string; transport: TransportType }[] = [
  { pattern: /JAPAN\s*AIRLINES|日本航空|\bJAL\b/i, name: 'JAPAN AIRLINES', transport: 'air' },
  { pattern: /ALL\s*NIPPON\s*AIRWAYS|全日空|全日本空輸|\bANA\b/i, name: 'ANA', transport: 'air' },
  { pattern: /JR\s*KYUSHU|JR九州/i, name: 'JR KYUSHU', transport: 'train' },
  { pattern: /JR\s*EAST|JR東日本|えきねっと/i, name: 'JR東日本', transport: 'train' },
  { pattern: /JR\s*CENTRAL|JR東海/i, name: 'JR東海', transport: 'train' },
  { pattern: /SUNFLOWER|さんふらわあ/i, name: 'さんふらわあ', transport: 'ferry' },
  { pattern: /NISHITETSU|西鉄バス/i, name: 'NISHITETSU', transport: 'bus' },
]

function validDate(year: string, month: string, day: string) {
  const value = `${year}-${pad(month)}-${pad(day)}`
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : undefined
}

function locationName(name?: string) {
  return name?.replace(/\s*[（(][^）)]*[）)]\s*$/, '').trim().slice(0, 60)
}

export function ticketFromText(source: string, ticket: Ticket): Ticket {
  const text = source.slice(0, 15000).normalize('NFKC').replace(/\r\n?/g, '\n')
  const operator = operators.find(({ pattern }) => pattern.test(text))
  const flight = text.match(/\b(JL|NH|MM|GK|BC|HD|NU|HA|UA|AA|DL|SQ|CX|KE|OZ)\s*(\d{1,4}[A-Z]?)\b/i)
  const train = text.match(/(のぞみ|ひかり|こだま|はやぶさ|やまびこ|こまち|つばさ|みずほ|さくら|つばめ|かがやき|はくたか|あずさ|成田エクスプレス|九州横断特急)\s*([0-9]+)\s*号/)
  const mode = operator?.transport || (flight ? 'air' : train || /新幹線|乗車駅|号車|スマート\s*EX/.test(text) ? 'train' : /乗船|フェリー/.test(text) ? 'ferry' : /高速バス|路線バス/.test(text) ? 'bus' : undefined)
  const labelledOrigin = text.match(/(?:出発地|出発駅|乗車駅|出発空港|FROM|ORIGIN)[\s:：]+([^\n\t→]{1,60})/i)
  const labelledDestination = text.match(/(?:到着地|到着駅|降車駅|到着空港|DESTINATION|^TO)[\s:：]+([^\n\t→]{1,60})/im)
  const arrow = text.match(/(?:^|[^\p{L}\p{N}])([A-Z]{3}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ヶー]{1,16})\s*(?:→|⟶|⇒|->|>)\s*([A-Z]{3}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ヶー]{1,16})(?![\p{L}\p{N}])/mu)
    || (mode === 'air' ? text.match(/^\s*([A-Z]{3})\s*[-=–—]\s*([A-Z]{3})\s*$/m) : null)
  const origin = locationName(arrow?.[1] || labelledOrigin?.[1])
  const destination = locationName(arrow?.[2] || labelledDestination?.[1])
  const writtenDate = text.match(/(?:\b(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?:日|\b))/)
  const travelDate = (writtenDate && validDate(writtenDate[1], writtenDate[2], writtenDate[3])) || ticket.travelDate
  const timedRoute = text.match(/([0-2]?\d\s*[:時]\s*[0-5]\d(?:分)?)\s*(?:→|⟶|⇒|->|[-–—~〜>])\s*(翌日\s*)?([0-2]?\d\s*[:時]\s*[0-5]\d(?:分)?)/)
  const dep = formatTime(timedRoute?.[1] || text.match(/(?:出発時刻|発車時刻|出発|発車|DEPARTURE|DEPARTS?)[\s:：]+([^\n]{1,30})/i)?.[1])
  const arr = formatTime(timedRoute?.[3] || text.match(/(?:到着時刻|到着|ARRIVAL|ARRIVES?)[\s:：]+([^\n]{1,30})/i)?.[1])
  let arrivalDate = travelDate
  if (arrivalDate && timedRoute?.[2]) {
    const next = new Date(`${arrivalDate}T00:00:00Z`)
    next.setUTCDate(next.getUTCDate() + 1)
    arrivalDate = next.toISOString().slice(0, 10)
  }
  const seat = text.match(/(?:座席(?:番号)?|SEAT)\s*[:：]?\s*(\d{1,3}\s*[A-K]\b|自由席)/i)?.[1]
  const car = text.match(/(\d{1,2})\s*号車/)?.[1]
  const serviceNumber = flight && `${flight[1].toUpperCase()}${flight[2].toUpperCase()}`
  const serviceName = train && `${train[1]} ${train[2]}号`
  return {
    ...ticket,
    transportType: mode || ticket.transportType,
    operatorName: operator?.name || ticket.operatorName,
    origin: origin ? { name: origin } : ticket.origin,
    destination: destination ? { name: destination } : ticket.destination,
    serviceNumber: serviceNumber || ticket.serviceNumber,
    serviceName: serviceName || ticket.serviceName,
    travelDate,
    departureDateTime: dep && travelDate ? `${travelDate}T${dep}` : ticket.departureDateTime,
    arrivalDateTime: arr && arrivalDate ? `${arrivalDate}T${arr}` : ticket.arrivalDateTime,
    seatNumber: seat?.replace(/\s+/g, '').toUpperCase() || ticket.seatNumber,
    carNumber: car ? `${car}号車` : ticket.carNumber,
  }
}
