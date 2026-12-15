'use strict'

const assert = require('node:assert/strict')

const CARDS = [
  { alt: 'Daily saying', file: 'daily-saying.svg', width: 840, height: 360 },
  { alt: 'Year progress', file: '365dots.svg', width: 340, height: 175 },
]
const IMAGE_HEADERS = [
  'content-type', 'content-length', 'date', 'cache-control', 'age', 'etag',
  'via', 'x-cache', 'x-cache-hits', 'x-served-by', 'x-github-request-id',
  'x-vercel-cache', 'x-vercel-error', 'x-vercel-id',
]
const MINUTE = 60_000
const BEIJING = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'long',
})

function expectedCards(date) {
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/)
  const instant = new Date(`${date}T00:00:00Z`)
  assert.equal(instant.toISOString().slice(0, 10), date, 'Invalid expected date')
  const year = date.slice(0, 4)
  const day = 24 * 60 * MINUTE
  const yearStart = Date.parse(`${year}-01-01T00:00:00Z`)
  const elapsed = (instant - yearStart) / day + 1
  const total = (Date.parse(`${year}-12-31T00:00:00Z`) - yearStart) / day + 1
  const progress = `${elapsed}/${total}`
  return {
    progress,
    cards: [
      { ...CARDS[0], labels: [date], modes: ['current', 'fallback-background', 'fallback-quote'] },
      { ...CARDS[1], labels: [year, `${Math.round(elapsed * 100 / total)}%`, progress], modes: ['current'] },
    ],
  }
}

function bounded(promise, timeout, description) {
  let timer
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${description} timed out`)), timeout)
  })
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}

function networkUrl(url) {
  if (!url) return ''
  const parsed = new URL(url)
  parsed.hash = ''
  return parsed.href
}

function imageTraffic(page) {
  const responses = new Map()
  const failures = new Map()
  page.on('response', response => {
    if (response.request().resourceType() === 'image') {
      responses.set(networkUrl(response.url()), response)
    }
  })
  page.on('requestfailed', request => {
    if (request.resourceType() === 'image') {
      failures.set(networkUrl(request.url()), request.failure()?.errorText)
    }
  })
  return { responses, failures }
}

async function inspectImageElement(locator, timeout) {
  const cutoff = Date.now() + timeout
  do {
    const remaining = Math.max(1, cutoff - Date.now())
    try {
      const result = await inspectConnectedImage(locator, remaining)
      if (result.connected) return result
    } catch (error) {
      if (!error.message.includes('Element is not attached')) throw error
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  } while (Date.now() < cutoff)
  throw Error('The rendered image element was repeatedly replaced')
}

function inspectConnectedImage(locator, timeout) {
  return locator.evaluate(async (image, timeout) => {
    image.scrollIntoView({ block: 'nearest' })
    let decoded = false
    let decodeError
    let timer
    try {
      await Promise.race([
        image.decode(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Image decode timed out')), timeout)
        }),
      ])
      decoded = true
    } catch (error) {
      decodeError = error.message
    } finally {
      clearTimeout(timer)
    }

    return {
      connected: image.isConnected,
      currentSrc: image.currentSrc,
      requestedSrc: image.src,
      canonicalSrc: image.getAttribute('data-canonical-src'),
      width: image.naturalWidth,
      height: image.naturalHeight,
      decoded,
      decodeError,
    }
  }, timeout, { timeout })
}

async function readSvg(page, response, timeout) {
  const body = await bounded(response.text(), timeout, 'Reading SVG body')
  return bounded(page.evaluate(body => {
    const xml = new DOMParser().parseFromString(body, 'image/svg+xml')
    const root = xml.documentElement
    const validSvg = root.localName === 'svg' &&
      root.namespaceURI === 'http://www.w3.org/2000/svg' && !xml.querySelector('parsererror')
    const nonDrawing = ['clipPath', 'defs', 'desc', 'mask', 'metadata', 'pattern', 'symbol', 'title']
    const labels = Array.from(root.querySelectorAll('text')).filter(text => {
      for (let node = text; node; node = node.parentElement) {
        if (nonDrawing.includes(node.localName)) return false
        const property = (key) => node.style?.getPropertyValue(key) || node.getAttribute(key)
        if (property('display') === 'none' || ['hidden', 'collapse'].includes(property('visibility')) ||
            /^(?:0+(?:\.0*)?|\.0+)%?$/.test(property('opacity') || '')) return false
      }
      return true
    }).map(text => text.textContent.trim())
    return {
      validSvg,
      profileDate: root.getAttribute('data-profile-date'),
      mode: root.getAttribute('data-profile-mode'),
      labels,
    }
  }, body), timeout, 'Parsing SVG body')
}

function verifyImage(image, card, expectedDate, expectedSource, direct) {
  assert.ok(image.currentSrc, 'No selected browser image URL')
  assert.ok(image.decoded, image.decodeError || 'Image did not decode')
  assert.equal(image.width, card.width)
  assert.equal(image.height, card.height)
  if (expectedSource) {
    const expected = Array.isArray(expectedSource) ? expectedSource : [expectedSource]
    assert.ok(expected.includes(networkUrl(image.source)), 'The homepage uses an unexpected image URL')
  }
  if (direct) {
    assert.equal(networkUrl(image.currentSrc), networkUrl(expectedSource))
  } else {
    assert.equal(new URL(image.currentSrc).hostname, 'camo.githubusercontent.com')
  }
  assert.equal(image.status, 200, image.networkError || 'No successful response for the selected image')
  assert.match(image.headers['content-type'] || '', /^image\/svg\+xml(?:\s*;|$)/i)
  assert.ok(image.validSvg, 'Invalid SVG XML')
  assert.equal(image.profileDate, expectedDate)
  assert.ok(card.modes.includes(image.mode), `Unexpected image mode: ${image.mode}`)
  for (const label of card.labels) assert.ok(image.labels.includes(label), `Missing SVG text: ${label}`)
  if (image.mode === 'fallback-quote') assert.ok(image.labels.includes('备用语录'), 'Missing fallback quote label')
}

async function examine(page, traffic, card, expectedDate, expectedSource, direct, timeout) {
  const image = { alt: card.alt, file: card.file, ok: false }
  try {
    const locator = page.getByRole('img', { name: card.alt, exact: true })
    Object.assign(image, await bounded(inspectImageElement(locator, timeout), timeout * 2, 'Inspecting image element'))
    image.source = image.canonicalSrc || image.currentSrc || image.requestedSrc
    const url = networkUrl(image.currentSrc || image.requestedSrc)
    const response = traffic.responses.get(url)
    image.networkError = traffic.failures.get(url)
    if (response) {
      image.status = response.status()
      const headers = response.headers()
      image.headers = Object.fromEntries(IMAGE_HEADERS.filter(name => name in headers).map(name => [name, headers[name]]))
      if (/^image\/svg\+xml(?:\s*;|$)/i.test(headers['content-type'] || '')) {
        Object.assign(image, await readSvg(page, response, timeout))
      }
    }
    verifyImage(image, card, expectedDate, expectedSource, direct)
    image.ok = true
  } catch (error) {
    image.error = error.message
  }
  return image
}

async function sample(browser, { pageUrl, expectedDate, expectedSources, timeoutMs = 15_000 }) {
  const { cards, progress } = expectedCards(expectedDate)
  assert.ok(Number.isFinite(timeoutMs) && timeoutMs > 0, 'Invalid browser timeout')
  const direct = !pageUrl
  const started = new Date()
  const capture = {
    ok: false, pageUrl: pageUrl || null, expectedDate, expectedProgress: progress,
    startedAt: started.toISOString(), startedAtBeijing: BEIJING.format(started), images: [],
  }
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const traffic = imageTraffic(page)
    if (direct) {
      const entries = cards.map(card => {
        const url = new URL(expectedSources?.[card.file])
        assert.equal(url.protocol, 'https:', 'Direct image sources must use HTTPS')
        return { alt: card.alt, url: url.href }
      })
      await page.evaluate(entries => {
        for (const { alt, url } of entries) {
          const image = new Image()
          image.alt = alt
          image.src = url
          document.body.append(image)
        }
      }, entries)
    } else {
      const navigation = await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs })
      capture.pageStatus = navigation?.status()
      capture.finalPageUrl = page.url()
      assert.equal(capture.pageStatus, 200, 'GitHub page did not return HTTP 200')
    }
    capture.images = await Promise.all(cards.map(card => examine(
      page, traffic, card, expectedDate, expectedSources?.[card.file], direct, timeoutMs,
    )))
    capture.ok = capture.images.every(image => image.ok)
  } catch (error) {
    capture.error = error.message
  } finally {
    await context.close()
  }
  return capture
}

async function sampleProfile(browser, options) {
  return sample(browser, { ...options, pageUrl: options.pageUrl || 'https://github.com/bubkoo' })
}

async function sampleOrigins(browser, { expectedDate, sources, timeoutMs }) {
  return sample(browser, { expectedDate, expectedSources: sources, timeoutMs })
}

module.exports = { sampleProfile, sampleOrigins }
