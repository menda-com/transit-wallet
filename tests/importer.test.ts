import { readFile } from 'node:fs/promises'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { exportTravelpass, findDuplicate, importFiles, prepareAttachment, validateBackup } from '../src/importer'
import { newTicket } from '../src/model'

async function fixture(name: string): Promise<File> {
  const data = await readFile(new URL(`../fixtures/${name}`, import.meta.url))
  return new File([new Uint8Array(data)], name)
}

async function archive(files: Record<string, string>, name = 'sample.pkpass'): Promise<File> {
  const zip = new JSZip()
  for (const [path, contents] of Object.entries(files)) zip.file(path, contents)
  const bytes = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
  return new File([bytes], name)
}

describe('Wallet import', () => {
  it('opens a bundle of all four transport types and parses local time and localization', async () => {
    const { drafts, errors } = await importFiles([await fixture('collection.pkpasses')])
    expect(errors).toEqual([])
    expect(drafts.map(({ ticket }) => ticket.transportType)).toEqual(['air', 'train', 'ferry', 'bus'])
    expect(drafts[0].ticket).toMatchObject({
      origin: { code: 'HND', name: '東京・羽田' },
      destination: { code: 'KMJ', name: '熊本' },
      travelDate: '2026-12-19', serviceNumber: 'ZZ301', airlineCode: 'ZZ', seatNumber: '15A', brandColor: '#9e2337',
      departureDateTime: '2026-12-19T09:40:00+09:00',
    })
    expect(drafts[1].ticket).toMatchObject({ origin: { name: '大分' }, destination: { name: '宮地' }, travelDate: '2026-12-20' })
    expect(drafts[2].ticket.arrivalDateTime).toBe('2026-12-22T06:55')
  })

  it('handles an invalid archive alongside valid files and matches duplicates from single file and bundle', async () => {
    const original = await fixture('bus.pkpass')
    const bundle = await fixture('collection.pkpasses')
    const { drafts, errors } = await importFiles([new File(['not ZIP'], 'broken.pkpass'), original, bundle])
    expect(errors[0]).toMatch(/broken\.pkpass/)
    expect(drafts).toHaveLength(5)
    expect(findDuplicate(drafts[0].ticket, [drafts[4].ticket])).toBe(drafts[4].ticket)
  })

  it('reports unsafe paths and invalid JSON', async () => {
    const unsafe = await archive({ '../pass.json': '{}' }, 'unsafe.pkpass')
    const malformed = await archive({ 'pass.json': '{' }, 'malformed.pkpass')
    const { drafts, errors } = await importFiles([unsafe, malformed])
    expect(drafts).toEqual([])
    expect(errors).toHaveLength(2)
  })

  it('rejects modified archive contents even when the JSON still parses', async () => {
    const zip = new JSZip()
    zip.file('pass.json', JSON.stringify({ organizationName: 'Sample', generic: {} }))
    const contents = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' })
    const offset = new TextDecoder().decode(contents).indexOf('Sample')
    contents[offset] = 'T'.charCodeAt(0)
    const result = await importFiles([new File([contents], 'corrupted.pkpass')])
    expect(result.drafts).toHaveLength(0)
    expect(result.errors).toHaveLength(1)
  })

  it('offers an editable unknown pass and treats a present signature as unverified without exposing sensitive fields', async () => {
    const original = await archive({
      signature: 'not a certificate',
      'pass.json': JSON.stringify({
        organizationName: 'Demo', authenticationToken: 'private', serialNumber: 'test-serial', passTypeIdentifier: 'pass.example.sample',
        generic: { primaryFields: [{ key: 'barcode', label: '出発地', value: 'private' }] },
        barcodes: [{ message: 'private' }],
      }),
    })
    const { drafts, errors } = await importFiles([original])
    expect(errors).toEqual([])
    expect(drafts[0].ticket).toMatchObject({ transportType: 'other', signatureStatus: 'unverified', origin: { name: '' } })
    expect(JSON.stringify(drafts[0].ticket)).not.toContain('private')
  })

  it('round trips travelpass ticket fields without Apple identity or a signature', async () => {
    const { drafts } = await importFiles([await fixture('ferry.pkpass')])
    const exportBlob = await exportTravelpass({ ...drafts[0].ticket, notes: '海沿いの旅', durationMinutes: 710 })
    const result = await importFiles([new File([exportBlob], 'ferry.travelpass')])
    expect(result.errors).toEqual([])
    expect(result.drafts[0].ticket).toMatchObject({
      source: 'travelpass', signatureStatus: 'none', notes: '海沿いの旅', durationMinutes: 710, arrivalDateTime: '2026-12-22T06:55',
    })
    expect(result.drafts[0].ticket.serialNumber).toBeUndefined()
  })

  it('accepts recognized PDF and image attachments and retains the local MIME type', async () => {
    const pdf = new File(['%PDF-1.7\n%%EOF'], 'boarding.pdf')
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Xzs8AAAAASUVORK5CYII='), character => character.charCodeAt(0))
    const image = new File([png], 'boarding.png')
    const result = await importFiles([pdf, image])
    expect(result.errors).toEqual([])
    expect(result.drafts.map(draft => draft.ticket.source)).toEqual(['pdf', 'image'])
    expect(result.drafts.map(draft => draft.attachments?.[0].type)).toEqual(['application/pdf', 'image/png'])
    await expect(prepareAttachment(new File(['<html>'], 'mislabelled.png'))).rejects.toThrow()
  })

  it('rejects malformed backups and limits restored fields to the app schema', () => {
    expect(() => validateBackup({ schemaVersion: 2, tickets: [], trips: [] })).toThrow()
    const ticket = { ...newTicket(), operatorName: 'Demo', airlineCode: ' ｎｈ ', authenticationToken: 'private', signatureStatus: 'verified' }
    const backup = validateBackup({ schemaVersion: 1, tickets: [ticket], trips: [{ id: 'one', name: '旅行' }] })
    expect(backup.tickets[0]).toMatchObject({ id: ticket.id, operatorName: 'Demo', airlineCode: 'NH', signatureStatus: 'unverified' })
    expect(JSON.stringify(backup)).not.toContain('private')
    expect(() => validateBackup({ schemaVersion: 1, tickets: [ticket, ticket], trips: [] })).toThrow()
  })
})
