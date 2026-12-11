import type { Asset, Ticket, Trip } from './model'

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 15000)
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('添付ファイルを読み込めませんでした。'))
    reader.readAsDataURL(blob)
  })
}

export async function createBackup(tickets: Ticket[], trips: Trip[], assets: Asset[], includeOriginals: boolean) {
  const references = new Set(tickets.flatMap(ticket => [
    ticket.operatorLogoId,
    ...(includeOriginals ? [ticket.originalFileId, ...(ticket.attachmentIds ?? [])] : []),
  ]))
  const included = assets.filter(asset => references.has(asset.id))
  if (included.reduce((sum, asset) => sum + asset.blob.size, 0) > 65 * 1024 * 1024) {
    throw new Error('バックアップするファイルの合計は65MBまでです。')
  }
  const embedded = await Promise.all(included.map(async asset => ({
    id: asset.id, name: asset.name, mime: asset.mime, data: await dataUrl(asset.blob),
  })))
  return new Blob([JSON.stringify({
    schemaVersion: 1, trips,
    tickets: tickets.map(ticket => includeOriginals ? ticket : { ...ticket, originalFileId: undefined, attachmentIds: undefined }),
    assets: embedded,
  })], { type: 'application/json' })
}

const safeLogoTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])

export function readBackupAssets(input: unknown, tickets: Ticket[]): Asset[] {
  if (!input || typeof input !== 'object' || !('assets' in input) || input.assets === undefined) return []
  if (!Array.isArray(input.assets) || input.assets.length > 1200) throw new Error('バックアップの添付データを確認してください。')
  const logos = new Set(tickets.map(ticket => ticket.operatorLogoId))
  const originals = new Set(tickets.flatMap(ticket => [ticket.originalFileId, ...(ticket.attachmentIds || [])]))
  const seen = new Set<string>()
  let encodedSize = 0
  return input.assets.flatMap(item => {
    if (!item || typeof item.id !== 'string' || seen.has(item.id) || typeof item.data !== 'string' || typeof item.name !== 'string' || typeof item.mime !== 'string') {
      throw new Error('バックアップの添付ファイルが破損しています。')
    }
    if (!logos.has(item.id) && !originals.has(item.id)) return []
    seen.add(item.id)
    const match = /^data:[a-zA-Z0-9+./-]*;base64,([A-Za-z0-9+/]*={0,2})$/.exec(item.data)
    if (!match || (encodedSize += match[1].length) > 90 * 1024 * 1024) throw new Error('バックアップの添付データが大きすぎるか破損しています。')
    const mime = /^[\w.+-]+\/[\w.+-]+$/.test(item.mime) ? item.mime : 'application/octet-stream'
    if (logos.has(item.id) && !safeLogoTypes.has(mime)) throw new Error('バックアップに未対応のロゴ画像が含まれています。')
    const bytes = Uint8Array.from(atob(match[1]), char => char.charCodeAt(0))
    return [{ id: item.id, name: item.name.slice(0, 255), mime, blob: new Blob([bytes], { type: mime }) }]
  })
}
