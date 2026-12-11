import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import JSZip from 'jszip'

const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))
const card = (page: Page, operator: string) => page.getByRole('button', { name: new RegExp(`^${operator}、`) })
const editor = (page: Page) => page.getByRole('dialog')
const count = (page: Page, number: number) => expect(page.getByText(`${number} ${number === 1 ? 'PASS' : 'PASSES'}`, { exact: true })).toBeVisible()

async function choosePasses(page: Page, names: string[]) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /パスファイルをインポート/ }).click()
  await (await chooser).setFiles(names.map(fixture))
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await count(page, 4)
})

test('Wallet fits mobile and desktop widths and filters with an accessible card detail', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(page.getByRole('heading', { name: 'Wallet', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    for (const operator of ['JAPAN AIRLINES', 'JR KYUSHU', 'SUNFLOWER', 'NISHITETSU']) {
      await expect(card(page, operator)).toBeVisible()
    }
  }

  await page.getByRole('button', { name: '鉄道', exact: true }).click()
  await count(page, 1)
  await expect(card(page, 'JAPAN AIRLINES')).toHaveCount(0)
  const rail = card(page, 'JR KYUSHU')
  await rail.click()
  await expect(rail).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByText('2号車', { exact: true })).toBeVisible()
  await rail.click()
  await expect(rail).toHaveAttribute('aria-expanded', 'false')
  expect(errors).toEqual([])
})

test('manual tickets can be saved, searched, edited and deleted across reloads', async ({ page }) => {
  await page.getByRole('button', { name: 'チケットを追加', exact: true }).click()
  await editor(page).getByRole('button', { name: /チケットを手動で作成/ }).click()
  await editor(page).getByLabel('交通事業者').fill('E2E EXPRESS')
  await editor(page).getByLabel('出発地', { exact: true }).fill('東京')
  await editor(page).getByLabel('到着地', { exact: true }).fill('京都')
  await editor(page).getByLabel('交通手段').selectOption('train')
  await editor(page).getByLabel('利用日').fill('2026-12-22')
  await editor(page).getByRole('button', { name: '保存', exact: true }).click()
  await count(page, 5)

  await page.reload()
  await page.getByRole('searchbox', { name: 'チケットを検索' }).fill('E2E EXPRESS')
  await count(page, 1)
  await page.getByRole('button', { name: 'E2E EXPRESSのチケット操作' }).click()
  await editor(page).getByRole('button', { name: '編集', exact: true }).click()
  await editor(page).getByLabel('到着地', { exact: true }).fill('新大阪')
  await editor(page).getByRole('button', { name: '保存', exact: true }).click()
  await expect(card(page, 'E2E EXPRESS')).toHaveAccessibleName(/新大阪/)
  await page.reload()
  await expect(card(page, 'E2E EXPRESS')).toHaveAccessibleName(/新大阪/)

  await page.getByRole('button', { name: 'E2E EXPRESSのチケット操作' }).click()
  await editor(page).getByRole('button', { name: '削除', exact: true }).click()
  await editor(page).getByRole('button', { name: '削除', exact: true }).click()
  await count(page, 4)
  await page.reload()
  await expect(card(page, 'E2E EXPRESS')).toHaveCount(0)
})

test('a direct pkpass import previews editable fields, persists and detects duplicates', async ({ page }) => {
  await choosePasses(page, ['air.pkpass'])
  await expect(editor(page)).toHaveAccessibleName('インポートを確認')
  await expect(editor(page).getByLabel('交通事業者')).toHaveValue('SAMPLE AIR')
  await expect(editor(page).getByText('HND', { exact: true })).toBeVisible()
  await expect(editor(page).getByLabel(/原本をこの端末に保存する/)).not.toBeChecked()
  await editor(page).getByRole('button', { name: '保存', exact: true }).click()
  await count(page, 5)
  await page.reload()
  await expect(card(page, 'SAMPLE AIR')).toBeVisible()
  await expect(card(page, 'SAMPLE AIR').locator('.airline-brand__name')).toHaveText('SAMPLE AIR')
  await expect(card(page, 'SAMPLE AIR').locator('.airline-brand__image, .ticket-card__mark')).toHaveCount(0)

  await choosePasses(page, ['air.pkpass'])
  await expect(editor(page).getByText('同じパスが見つかりました')).toBeVisible()
  await editor(page).getByLabel('交通事業者').fill('SAMPLE AIR UPDATED')
  await editor(page).getByRole('button', { name: '既存を更新', exact: true }).click()
  await expect(card(page, 'SAMPLE AIR UPDATED')).toBeVisible()
  await count(page, 5)
})

test('airline airport codes resolve to a large code and a smaller airport name', async ({ page }) => {
  await page.getByRole('button', { name: 'チケットを追加', exact: true }).click()
  await editor(page).getByRole('button', { name: /チケットを手動で作成/ }).click()
  await editor(page).getByLabel('交通事業者').fill('CODE TEST AIR')
  await editor(page).getByLabel('出発地', { exact: true }).fill('ｉｗｊ')
  await editor(page).getByLabel('到着地', { exact: true }).fill('hnd')

  const origin = editor(page).locator('.editor-preview-place').first()
  await expect(origin.locator('b')).toHaveText('IWJ')
  await expect(origin.locator('small')).toHaveText('萩石見')
  await expect(editor(page).locator('.editor-preview-place').last().locator('small')).toHaveText('東京（羽田）')
  await editor(page).getByRole('button', { name: '保存', exact: true }).click()
  await count(page, 5)
  await page.reload()

  const boardingOrigin = card(page, 'CODE TEST AIR').locator('.ticket-card__place').first()
  await expect(boardingOrigin.locator('strong')).toHaveText('IWJ')
  await expect(boardingOrigin.locator('small')).toHaveText('萩石見')
  const [codeSize, nameSize] = await boardingOrigin.locator('strong, small')
    .evaluateAll(elements => elements.map(element => parseFloat(getComputedStyle(element).fontSize)))
  expect(codeSize).toBeGreaterThan(nameSize)
  await page.getByRole('searchbox', { name: 'チケットを検索' }).fill('萩石見')
  await count(page, 1)
})

test('JAL variants share their display name and palette while preserving imported artwork and colors', async ({ page }) => {
  const themes = [
    { issuer: 'JAL', code: 'JL', name: 'JAPAN AIRLINES', color: 'rgb(255, 255, 255)', logo: 'icon-192.png' },
    { issuer: 'JAPAN AIRLINES', code: 'JAL', name: 'JAPAN AIRLINES', color: 'rgb(255, 255, 255)', logo: 'icon-512.png' },
    { issuer: 'TEST BOARDING PASS', code: 'NH', name: 'ANA', color: 'rgb(214, 229, 238)' },
  ]
  const originalColor = '#922337'
  const black = 'rgb(0, 0, 0)'
  await expect(card(page, 'JAPAN AIRLINES').locator('..')).toHaveCSS('background-color', themes[0].color)
  await expect(card(page, 'JAPAN AIRLINES')).toHaveCSS('color', black)

  const fixtureBytes = await readFile(fixture('air.pkpass'))
  const files = await Promise.all(themes.map(async ({ issuer, code, logo }) => {
    const zip = await JSZip.loadAsync(fixtureBytes)
    const pass = JSON.parse(await zip.file('pass.json')!.async('text'))
    zip.file('pass.json', JSON.stringify({
      ...pass, serialNumber: 'palette-' + code, organizationName: issuer,
      backgroundColor: originalColor, foregroundColor: '#ffffff',
      semantics: { ...pass.semantics, airlineCode: code, flightNumber: 915 },
    }))
    if (logo) zip.file('logo.png', await readFile(new URL('../public/' + logo, import.meta.url)))
    return { name: code + '.pkpass', mimeType: 'application/vnd.apple.pkpass', buffer: await zip.generateAsync({ type: 'nodebuffer' }) }
  }))
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /パスファイルをインポート/ }).click()
  await (await chooser).setFiles(files)
  for (const { name, color } of themes) {
    await expect(editor(page).locator('.editor-preview')).toHaveCSS('background-color', color)
    await expect(editor(page).locator('.editor-preview')).toHaveCSS('color', black)
    if (name === 'JAPAN AIRLINES') {
      const brand = editor(page).locator('.airline-brand')
      await expect(brand.getByText(name, { exact: true }).or(brand.getByRole('img', { name }))).toBeVisible()
      await expect(brand.locator('img[src^="blob:"]')).toHaveCount(0)
    }
    await editor(page).getByRole('button', { name: '保存', exact: true }).click()
  }
  await count(page, 7)
  await page.reload()
  await page.emulateMedia({ colorScheme: 'dark' })
  for (const { code, name, color } of themes) {
    const boardingPass = card(page, name).filter({ hasText: code + '915' })
    await expect(boardingPass.locator('..')).toHaveCSS('background-color', color)
    await expect(boardingPass).toHaveCSS('color', black)
    if (name === 'JAPAN AIRLINES') {
      const brand = boardingPass.locator('.airline-brand')
      await expect(brand.getByText(name, { exact: true }).or(brand.getByRole('img', { name }))).toBeVisible()
      await expect(brand.locator('img[src^="blob:"]')).toHaveCount(0)
    }
    await boardingPass.click()
    const details = boardingPass.locator('../..').locator('.ticket-card__details')
    await expect(details).toHaveCSS('background-color', color)
    await expect(details).toHaveCSS('color', black)
  }

  const jal = card(page, 'JAPAN AIRLINES').filter({ hasText: 'JL915' })
  await jal.locator('..').getByRole('button', { name: 'JAPAN AIRLINESのチケット操作' }).click()
  const download = page.waitForEvent('download')
  await editor(page).getByRole('button', { name: /エクスポート/ }).click()
  const exported = await JSZip.loadAsync(await readFile((await (await download).path())!))
  const metadata = JSON.parse(await exported.file('metadata.json')!.async('text'))
  expect(metadata.ticket.brandColor).toBe(originalColor)
  expect(metadata.ticket.operatorName).toBe('JAL')
  expect(await exported.file('logo.png')!.async('nodebuffer')).toEqual(await readFile(new URL('../public/icon-192.png', import.meta.url)))
})

test('a light-blue airline pass keeps its colors and logo after saving and reopening', async ({ page }) => {
  const zip = await JSZip.loadAsync(await readFile(fixture('air.pkpass')))
  const pass = JSON.parse(await zip.file('pass.json')!.async('text'))
  const background = 'rgb(211, 235, 248)'
  const foreground = 'rgb(17, 49, 87)'
  zip.file('pass.json', JSON.stringify({
    ...pass, organizationName: 'SAMPLE BLUE AIR', backgroundColor: background, foregroundColor: foreground,
    semantics: { ...pass.semantics, departureAirportCode: 'IWJ', departureAirportName: undefined },
  }))
  zip.file('logo@2x.png', await readFile(new URL('../public/icon-192.png', import.meta.url)))
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /パスファイルをインポート/ }).click()
  await (await chooser).setFiles({
    name: 'light-blue-airline.pkpass',
    mimeType: 'application/vnd.apple.pkpass',
    buffer: await zip.generateAsync({ type: 'nodebuffer' }),
  })
  await expect(editor(page).locator('.editor-preview')).toHaveCSS('background-color', background)
  await expect(editor(page).locator('.airline-brand__image')).toHaveAttribute('src', /^blob:/)
  await expect(editor(page).locator('.airline-brand__name')).toHaveCount(0)
  await expect(editor(page).getByText('萩石見', { exact: true })).toBeVisible()
  await editor(page).getByRole('button', { name: '保存', exact: true }).click()
  await count(page, 5)
  await page.reload()

  const boardingPass = card(page, 'SAMPLE BLUE AIR')
  const header = boardingPass.locator('..')
  await expect(header).toHaveCSS('background-color', background)
  await expect(boardingPass).toHaveCSS('color', foreground)
  await expect(boardingPass.getByRole('img', { name: 'SAMPLE BLUE AIR' })).toHaveAttribute('src', /^blob:/)
  await expect(boardingPass.locator('.airline-brand__name, .ticket-card__mark')).toHaveCount(0)
  expect(await header.evaluate(element => getComputedStyle(element, '::before').backgroundImage)).toBe('none')
  await boardingPass.click()
  await expect(boardingPass).toHaveAttribute('aria-expanded', 'true')
  await expect(header).toHaveCSS('background-color', background)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(header).toHaveCSS('background-color', background)
})

test('multiple files and a pkpasses bundle can be reviewed one at a time', async ({ page }) => {
  await choosePasses(page, ['air.pkpass', 'train.pkpass'])
  await expect(editor(page).getByText('1 / 2 件目')).toBeVisible()
  await editor(page).getByRole('button', { name: 'スキップ', exact: true }).click()
  await expect(editor(page).getByText('2 / 2 件目')).toBeVisible()
  await expect(editor(page).getByLabel('交通事業者')).toHaveValue('SAMPLE RAIL')
  await editor(page).getByRole('button', { name: '保存', exact: true }).click()
  await count(page, 5)

  await choosePasses(page, ['collection.pkpasses'])
  for (const [index, operator] of ['SAMPLE AIR', 'SAMPLE RAIL', 'SAMPLE FERRY', 'SAMPLE BUS'].entries()) {
    await expect(editor(page).getByText(`${index + 1} / 4 件目`)).toBeVisible()
    await expect(editor(page).getByLabel('交通事業者')).toHaveValue(operator)
    await editor(page).getByRole('button', { name: index === 1 ? 'スキップ' : '保存', exact: true }).click()
  }
  await count(page, 8)
  await page.reload()
  await count(page, 8)
})

test('clipboard entry creates a reviewable ticket and Statistics excludes demo tickets', async ({ page }) => {
  await page.getByRole('button', { name: 'Statistics', exact: true }).click()
  await expect(page.getByText('0件の予定', { exact: true })).toBeVisible()
  await expect(page.locator('.insights-metric strong')).toHaveText(['0', '0', '0', '0'])
  await page.getByRole('button', { name: 'Wallet', exact: true }).click()
  await page.getByRole('button', { name: 'チケットを追加', exact: true }).click()
  await editor(page).getByRole('button', { name: /クリップボードから追加/ }).click()
  await editor(page).getByLabel('予約情報', { exact: true }).fill('JAPAN AIRLINES\nHND → ITM\nJL121\n2026/12/23\nSEAT 15A')
  await editor(page).getByRole('button', { name: '情報を確認', exact: true }).click()
  await expect(editor(page).getByLabel('便・列車番号')).toHaveValue('JL121')
  await expect(editor(page).getByText('ITM', { exact: true })).toBeVisible()
  await editor(page).getByRole('button', { name: '保存', exact: true }).click()
  await count(page, 5)
})

test('drag and drop can retain an original and restore a backup', async ({ page }) => {
  const bytes = Array.from(await readFile(fixture('ferry.pkpass')))
  const dataTransfer = await page.evaluateHandle(data => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(data)], 'ferry.pkpass', { type: 'application/vnd.apple.pkpass' }))
    return transfer
  }, bytes)
  await page.getByRole('button', { name: /パスファイルをインポート/ }).dispatchEvent('drop', { dataTransfer })
  await expect(editor(page).getByLabel('交通事業者')).toHaveValue('SAMPLE FERRY')
  await editor(page).getByLabel(/原本をこの端末に保存する/).check()
  await editor(page).getByRole('button', { name: '保存', exact: true }).click()
  await count(page, 5)

  await page.getByRole('button', { name: '設定', exact: true }).click()
  await editor(page).getByRole('checkbox', { name: /保存済みの原本・添付ファイルを含める/ }).check()
  const download = page.waitForEvent('download')
  await editor(page).getByRole('button', { name: /バックアップを書き出す/ }).click()
  const path = await (await download).path()
  expect(path).toBeTruthy()

  await page.getByRole('button', { name: 'SAMPLE FERRYのチケット操作' }).click()
  await editor(page).getByRole('button', { name: '削除', exact: true }).click()
  await editor(page).getByRole('button', { name: '削除', exact: true }).click()
  await count(page, 4)
  await page.getByRole('button', { name: '設定', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await editor(page).getByRole('button', { name: 'バックアップから復元', exact: true }).click()
  await (await chooser).setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: await readFile(path!) })
  await count(page, 5)
  await page.getByRole('button', { name: 'SAMPLE FERRYのチケット操作' }).click()
  await editor(page).getByRole('button', { name: '原本を表示', exact: true }).click()
  await expect(editor(page).getByRole('button', { name: /ferry\.pkpass/ })).toBeVisible()
})
