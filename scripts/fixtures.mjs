import JSZip from 'jszip'
import { mkdir, writeFile } from 'node:fs/promises'

const fixturesDirectory = new URL('../fixtures/', import.meta.url)
await mkdir(fixturesDirectory, { recursive: true })

const date = new Date('2026-12-01T00:00:00Z')
const field = (key, label, value) => ({ key, label, value })
const fixture = (name, serialNumber, transitType, backgroundColor, boarding, semantics) => ({
  formatVersion: 1,
  organizationName: name,
  description: 'Transit Wallet 合成テストデータ',
  teamIdentifier: 'DEMOONLY00',
  passTypeIdentifier: 'pass.example.transitwallet.fixture',
  serialNumber,
  backgroundColor,
  semantics,
  boardingPass: { transitType, ...boarding },
})

const fixtures = [
  ['air', fixture('SAMPLE AIR', 'fixture-air', 'PKTransitTypeAir', 'rgb(158, 35, 55)', {}, {
    airlineCode: 'ZZ', flightNumber: 301, departureAirportCode: 'HND', arrivalAirportCode: 'KMJ',
    departureAirportName: '東京・羽田', arrivalAirportName: '熊本',
    originalDepartureDate: '2026-12-19T09:40:00+09:00', originalArrivalDate: '2026-12-19T11:40:00+09:00',
    seats: [{ seatNumber: 'A', seatRow: '15' }],
  })],
  ['train', fixture('SAMPLE RAIL', 'fixture-train', 'PKTransitTypeTrain', '#225d48', {
    headerFields: [field('date', '乗車日', '2026年12月20日')],
    primaryFields: [field('start_localized', 'LOCAL_ORIGIN', '大分'), field('end_localized', 'LOCAL_DESTINATION', '宮地')],
    secondaryFields: [field('trainName', '列車名', '特急サンプル 4号'), field('seat', '座席', '8A')],
    auxiliaryFields: [field('carNumber', '号車', '2号車')],
  })],
  ['ferry', fixture('SAMPLE FERRY', 'fixture-ferry', 'PKTransitTypeBoat', '#B56824', {
    headerFields: [field('date', '日付', '2026/12/21')],
    primaryFields: [field('origin', '出港地', '大阪'), field('destination', '入港地', '別府')],
    secondaryFields: [field('departureTime', '出港時刻', '19:05'), field('arrivalTime', '入港時刻', '翌日06:55')],
    auxiliaryFields: [field('cabin', '客室', '個室')],
  })],
  ['bus', fixture('SAMPLE BUS', 'fixture-bus', 'PKTransitTypeBus', '#24558D', {
    primaryFields: [field('origin', '乗車停留所', '博多'), field('destination', '降車停留所', '天神')],
    secondaryFields: [field('serviceName', 'サービス名', 'サンプル路線バス')],
  })],
]

const bundle = new JSZip()
for (const [kind, pass] of fixtures) {
  const zip = new JSZip()
  zip.file('pass.json', JSON.stringify(pass, null, 2), { date })
  if (kind === 'train') zip.file('ja.lproj/pass.strings', '"LOCAL_ORIGIN" = "乗車駅";\n"LOCAL_DESTINATION" = "降車駅";\n', { date, createFolders: false })
  const contents = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  bundle.file(`${kind}.pkpass`, contents, { date })
  await writeFile(new URL(`${kind}.pkpass`, fixturesDirectory), contents)
}
await writeFile(new URL('collection.pkpasses', fixturesDirectory), await bundle.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
