# Transit Walletの .travelpass 形式

`.travelpass` はTransit Walletで使うUTF-8 JSONと画像のZIPアーカイブです。スキーマバージョンは1です。ルートの `pass.json` が必須です。

| パス | 内容 |
| --- | --- |
| `pass.json` | AppleのboardingPassに準じた情報。事業者、交通手段、区間、時刻など |
| `metadata.json` | ルートの `schemaVersion: 1` と、任意の `ticket` オブジェクト |
| `manifest.json` | Transit Walletが書き出す各ファイルのSHA-256値 |
| `logo.png` | 任意の事業者ロゴ |
| `attachments/` | インポート時に読み込める任意の画像・PDF |

例となる `pass.json` は以下の構造です。

```json
{
  "formatVersion": 1,
  "organizationName": "EXAMPLE AIR",
  "description": "JL625",
  "relevantDate": "2026-12-19T09:40:00+09:00",
  "boardingPass": {
    "transitType": "PKTransitTypeAir",
    "primaryFields": [
      { "key": "origin", "label": "出発地", "value": "HND" },
      { "key": "destination", "label": "到着地", "value": "KMJ" }
    ],
    "secondaryFields": [
      { "key": "flightNumber", "label": "便名", "value": "JL625" }
    ]
  }
}
```

`metadata.json` の例です。

```json
{
  "schemaVersion": 1,
  "ticket": {
    "travelDate": "2026-12-19",
    "origin": { "name": "東京・羽田", "code": "HND" },
    "destination": { "name": "熊本", "code": "KMJ" },
    "arrivalDateTime": "2026-12-19T11:40:00+09:00",
    "seatNumber": "15A",
    "distanceKm": 875,
    "distanceMethod": "geodesic"
  }
}
```

情報が不明な項目は省略できます。時刻には発行元のタイムゾーンが分かる場合にUTCオフセットを付けます。到着が翌日にまたがる場合は翌日の日付を記録します。ファイル内の識別子は他の端末のIndexedDBへの参照には使いません。

通常の `.travelpass` エクスポートは、正規化したチケット情報と任意のPNGロゴを書き出します。元の `.pkpass`、認証トークン、バーコード、添付原本は含めません。電子署名で正式発行されたApple Walletパスと区別するため、拡張子は `.travelpass` を使います。
