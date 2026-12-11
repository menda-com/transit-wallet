import { copyFile, mkdir } from 'node:fs/promises'

const target = new URL('../public/ocr/', import.meta.url)
await mkdir(target, { recursive: true })

await Promise.all(['eng', 'jpn'].map(language => copyFile(
  new URL(`../node_modules/@tesseract.js-data/${language}/4.0.0_best_int/${language}.traineddata.gz`, import.meta.url),
  new URL(`${language}.traineddata.gz`, target),
)))
