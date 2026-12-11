import type { Ticket } from './model'

const common = {
  schemaVersion: 1,
  source: 'manual',
  travelStatus: 'planned',
  isDemo: true,
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
} satisfies Partial<Ticket>

export const demoTickets: Ticket[] = [
  {
    ...common, id: 'demo-air', transportType: 'air', operatorName: 'JAPAN AIRLINES',
    serviceNumber: 'JL625', travelDate: '2026-12-19',
    origin: { name: '東京・羽田', code: 'HND', latitude: 35.5494, longitude: 139.7798, timezone: 'Asia/Tokyo' },
    destination: { name: '熊本', code: 'KMJ', latitude: 32.8373, longitude: 130.855, timezone: 'Asia/Tokyo' },
    departureDateTime: '2026-12-19T09:40:00+09:00', arrivalDateTime: '2026-12-19T11:40:00+09:00',
    seatNumber: '15A', travelClass: '普通席', brandColor: '#95293F', durationMinutes: 120,
  },
  {
    ...common, id: 'demo-train', transportType: 'train', operatorName: 'JR KYUSHU',
    serviceName: '九州横断特急 4号', travelDate: '2026-12-20',
    origin: { name: '大分', subtitle: 'ŌITA', latitude: 33.2327, longitude: 131.6066 },
    destination: { name: '宮地', subtitle: 'MIYAJI', latitude: 32.9364, longitude: 131.1185 },
    departureDateTime: '2026-12-20T12:09:00+09:00', arrivalDateTime: '2026-12-20T13:50:00+09:00',
    carNumber: '2号車', seatNumber: '8A', travelClass: '普通車指定席', routeName: '豊肥本線',
    vehicleModel: 'キハ185系', brandColor: '#245B4A', durationMinutes: 101,
  },
  {
    ...common, id: 'demo-ferry', transportType: 'ferry', operatorName: 'SUNFLOWER',
    serviceName: 'さんふらわあ', travelDate: '2026-12-21',
    origin: { name: '大阪', subtitle: 'OSAKA', latitude: 34.6321, longitude: 135.4128 },
    destination: { name: '別府', subtitle: 'BEPPU', latitude: 33.3045, longitude: 131.5088 },
    departureDateTime: '2026-12-21T19:05:00+09:00', arrivalDateTime: '2026-12-22T06:55:00+09:00',
    cabin: 'デラックス', travelClass: '個室', brandColor: '#A5592A', durationMinutes: 710,
  },
  {
    ...common, id: 'demo-bus', transportType: 'bus', operatorName: 'NISHITETSU',
    serviceName: '路線バス', travelDate: '2026-12-23',
    origin: { name: '博多', subtitle: 'HAKATA', latitude: 33.5914, longitude: 130.4149 },
    destination: { name: '天神', subtitle: 'TENJIN', latitude: 33.5912, longitude: 130.3993 },
    departureDateTime: '2026-12-23T10:00:00+09:00', arrivalDateTime: '2026-12-23T10:20:00+09:00',
    seatNumber: '自由席', travelClass: '一般車', brandColor: '#2A558B', durationMinutes: 20,
  },
]
