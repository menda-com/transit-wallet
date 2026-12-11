import { useState } from 'react'
import './airline-brand.css'

interface Props {
  name: string
  assetUrl?: string
  passLogoUrl?: string
}

export function AirlineBrand({ name, assetUrl, passLogoUrl }: Props) {
  const [failedImages, setFailedImages] = useState<string[]>([])
  const logo = [assetUrl, passLogoUrl].find(url => url && !failedImages.includes(url))

  return (
    <span className="airline-brand">
      {logo ? (
        <img
          key={logo}
          className="airline-brand__image"
          src={logo}
          alt={name || '航空会社のロゴ'}
          onError={() => setFailedImages(previous => [...previous, logo])}
        />
      ) : name && <span className="airline-brand__name">{name}</span>}
    </span>
  )
}
