import { describe, expect, it } from 'vitest'
import { ticketFromText } from '../src/extract'
import { newTicket } from '../src/model'

describe('ticket text extraction', () => {
  it('recovers common OCR substitutions for a flight route and times', () => {
    const text = 'JAPAN AIRLINES\nHND = ITM\nJL121 Seat 15A\n2026/12/19\n14:30 - 15:40'
    const ticket = ticketFromText(text, newTicket('image'))
    expect(ticket).toMatchObject({
      operatorName: 'JAPAN AIRLINES',
      transportType: 'air',
      origin: { name: 'HND' },
      destination: { name: 'ITM' },
      serviceNumber: 'JL121',
      departureDateTime: '2026-12-19T14:30',
      arrivalDateTime: '2026-12-19T15:40',
      seatNumber: '15A',
    })
  })

  it('reads Japanese routes and preserves an explicitly stated next day', () => {
    const text = 'さんふらわあ\n大阪 → 別府\n2026年12月31日\n19:05 → 翌日06:55'
    const ticket = ticketFromText(text, newTicket('pdf'))
    expect(ticket).toMatchObject({
      transportType: 'ferry',
      origin: { name: '大阪' },
      destination: { name: '別府' },
      departureDateTime: '2026-12-31T19:05',
      arrivalDateTime: '2027-01-01T06:55',
    })
  })

  it('ignores impossible dates and never carries unrecognized sensitive text into the ticket', () => {
    const text = '2026/02/30\nauthenticationToken: SAMPLE-SECRET\n予約番号: SAMPLE-BOOKING'
    const empty = newTicket()
    const ticket = ticketFromText(text, empty)
    expect(ticket.travelDate).toBeUndefined()
    expect(ticket).not.toHaveProperty('authenticationToken')
    expect(JSON.stringify(ticket)).not.toContain('SAMPLE')
    expect(ticket.origin).toEqual(empty.origin)
  })
})
