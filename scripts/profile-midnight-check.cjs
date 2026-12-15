'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const { chromium } = require('playwright')

const homepage = 'https://github.com/bubkoo'
const origin = 'https://bubkoo-server.vercel.app/profile/'
const expectedDate = process.env.PROFILE_EXPECTED_DATE || '2026-12-16'
const startAt = Date.parse(process.env.PROFILE_CHECK_AFTER || '2026-12-16T00:00:10+08:00')
const [year] = expectedDate.split('-')
const january = Date.UTC(Number(year), 0, 1)
const followingJanuary = Date.UTC(Number(year) + 1, 0, 1)
const day = 86_400_000
const progress = `${1 + (Date.parse(`${expectedDate}T00:00:00Z`) - january) / day}/${(followingJanuary - january) / day}`
const images = [
  { alt: 'Daily saying', file: 'daily-saying.svg', width: 840, height: 360, labels: [expectedDate] },
  { alt: 'Year progress', file: '365dots.svg', width: 340, height: 175, labels: [year, progress] },
]
const localClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'long',
})

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function examine(page, responses, spec, evidence) {
  const locator = page.getByRole('img', { name: spec.alt, exact: true })
  await locator.scrollIntoViewIfNeeded({ timeout: 10000 })
  const url = await locator.evaluate(image => image.currentSrc || image.src)
  evidence.url = url
  const response = responses.get(url) || await page.waitForResponse(url, { timeout: 10000 })
  const headers = response.headers()
  Object.assign(evidence, {
    status: response.status(), cache: headers['x-cache'], age: headers.age,
    cacheControl: headers['cache-control'], type: headers['content-type'],
    servedBy: headers['x-served-by'], httpDate: headers.date,
  })
  assert.equal(new URL(url).hostname, 'camo.githubusercontent.com')
  assert.equal(evidence.status, 200)
  assert.match(evidence.type || '', /^image\/svg\+xml(?:;|$)/i)

  const loaded = await locator.evaluate(async (image) => {
    await Promise.race([image.decode(), new Promise((_, reject) => {
      setTimeout(() => reject(Error('Image decode timed out')), 10000)
    })])
    return {
      url: image.currentSrc, source: image.getAttribute('data-canonical-src'),
      width: image.naturalWidth, height: image.naturalHeight,
    }
  })
  Object.assign(evidence, loaded)
  assert.equal(loaded.url, url)
  assert.equal(loaded.source, origin + spec.file)
  assert.equal(loaded.width, spec.width)
  assert.equal(loaded.height, spec.height)

  const body = await response.text()
  const payload = await page.evaluate((body) => {
    const document = new DOMParser().parseFromString(body, 'image/svg+xml')
    const root = document.documentElement
    return {
      valid: root.localName === 'svg' && root.namespaceURI === 'http://www.w3.org/2000/svg' && !document.querySelector('parsererror'),
      date: root.getAttribute('data-profile-date'), mode: root.getAttribute('data-profile-mode'),
      labels: Array.from(root.querySelectorAll('text'), node => node.textContent.trim()),
    }
  }, body)
  Object.assign(evidence, { profileDate: payload.date, mode: payload.mode, labels: payload.labels })
  assert.ok(payload.valid, 'Invalid SVG')
  assert.equal(payload.date, expectedDate, `Unexpected image date at ${loaded.url}`)
  for (const label of spec.labels) assert.ok(payload.labels.includes(label), `Missing rendered text ${label}`)
  if (spec.file === '365dots.svg') assert.equal(payload.mode, 'current')
  else assert.ok(['current', 'fallback-background', 'fallback-quote'].includes(payload.mode))
}

async function sample(browser) {
  const startedAt = localClock.format(new Date())
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const responses = new Map()
    page.on('response', response => responses.set(response.url(), response))
    await page.goto(homepage, { waitUntil: 'domcontentloaded', timeout: 23000 })
    const results = await Promise.all(images.map(async (spec) => {
      const evidence = { alt: spec.alt }
      try {
        await examine(page, responses, spec, evidence)
      } catch (error) {
        evidence.error = error.message
      }
      return evidence
    }))
    return { startedAt, ok: results.every(image => !image.error), images: results }
  } catch (error) {
    return { startedAt, ok: false, error: error.message }
  } finally {
    await context.close()
  }
}

async function origins() {
  return Promise.all(images.map(async ({ file }) => {
    try {
      const response = await fetch(origin + file, { signal: AbortSignal.timeout(8000) })
      const body = await response.text()
      return { file, status: response.status, type: response.headers.get('content-type'),
        date: body.match(/data-profile-date="([^"]+)"/)?.[1], mode: body.match(/data-profile-mode="([^"]+)"/)?.[1],
        cache: response.headers.get('x-vercel-cache') }
    } catch (error) { return { file, error: error.message } }
  }))
}

async function main() {
  assert.ok(Number.isFinite(startAt), 'Invalid verification time')
  assert.ok(startAt - Date.now() < 12 * 60 * 1000, 'Runner released before its expected time window')
  const browser = await chromium.launch(process.env.PROFILE_CHROMIUM_EXECUTABLE ?
    { executablePath: process.env.PROFILE_CHROMIUM_EXECUTABLE } : {})
  const report = { home: homepage, expectedDate, expectedProgress: progress, attempts: [] }
  const save = () => fs.writeFileSync('profile-midnight-report.json', JSON.stringify(report, null, 2) + '\n')
  try {
    const remaining = startAt - Date.now()
    if (remaining > 0) await sleep(remaining)
    report.startDelayMs = Date.now() - startAt
    report.startedNearMidnight = report.startDelayMs < 3 * 60 * 1000
    const windowMs = Number(process.env.PROFILE_MONITOR_WINDOW_MS || 12 * 60 * 1000)
    const deadline = Math.max(Date.now() + 60_000, startAt + windowMs)
    let consecutive = 0
    do {
      const attempt = await sample(browser)
      report.attempts.push(attempt)
      save()
      console.log(JSON.stringify(attempt))
      const healthy = attempt.ok && attempt.images.every(image => image.mode === 'current')
      consecutive = healthy ? consecutive + 1 : 0
      if (consecutive >= 2) break
      await sleep(Math.max(0, Math.min(deadline - Date.now(), Number(process.env.PROFILE_RETRY_MS || 30000))))
    } while (Date.now() < deadline)
    const final = report.attempts.at(-1)
    report.firstVisitPassed = report.attempts[0]?.ok === true
    report.verifiedComplete = final?.ok === true
    report.verifiedPrimaryContent = report.verifiedComplete && final.images.every(image => image.mode === 'current')
    if (!report.firstVisitPassed || !report.verifiedPrimaryContent) report.diagnosticOrigin = await origins()
    console.log(JSON.stringify(report))
    save()
    if (!report.startedNearMidnight || !report.firstVisitPassed || !report.verifiedComplete) process.exitCode = 1
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
