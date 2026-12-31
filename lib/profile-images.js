'use strict'

const imageSize = require('image-size')
const { getBeijingDate, renderCalendar } = require('./profile-calendar')

const MILLISECONDS_PER_DAY = 86_400_000
const BEIJING_OFFSET = 8 * 60 * 60 * 1000
const UPSTREAM_DEADLINE = 1800
const BACKUP_CACHE_SECONDS = 30
const MAX_BACKGROUND_SIZE = 1024 * 1024
const BACKGROUND_TYPES = { jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' }
const FALLBACK_SAYINGS = [
  ['Small steps still move the day forward.', '脚步虽小，也在向前。'],
  ['Leave room for an unhurried thought.', '给从容的念头留一点空间。'],
  ['A quiet beginning still counts.', '安静的开始，也算开始。'],
  ['A clear next step is enough for now.', '眼下想清楚下一步，就足够了。'],
  ['A pause can make the next step clearer.', '停一停，下一步会更清楚。'],
  ['Give the good work time to take shape.', '让值得的事慢慢成形。'],
  ['The day can begin again with one small decision.', '一个小决定，就能让今天重新开始。'],
]

function escapeXml(value) {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '\uFFFD')
    .replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char])
}

function backupSaying(date) {
  const day = Date.parse(`${date}T00:00:00Z`) / MILLISECONDS_PER_DAY
  const index = ((day % FALLBACK_SAYINGS.length) + FALLBACK_SAYINGS.length) % FALLBACK_SAYINGS.length
  const [content, note] = FALLBACK_SAYINGS[index]
  return { content, note, source: 'fallback' }
}

async function fetchOk(fetcher, url, signal) {
  const response = await fetcher(url, { signal })
  if (!response.ok) throw new Error(`Upstream request returned HTTP ${response.status}`)
  return response
}

async function fetchBackground(fetcher, picture, signal) {
  if (!picture) return undefined
  const source = new URL(picture)
  if (source.protocol !== 'https:' && source.protocol !== 'http:') return undefined

  const url = new URL('https://images.weserv.nl/')
  url.search = new URLSearchParams({ w: '840', blur: '2', mod: '0.5', url: source.href })
  const response = await fetchOk(fetcher, url, signal)
  const type = response.headers.get('content-type')?.split(';')[0].toLowerCase()
  const format = type?.match(/^image\/(jpeg|png|webp|gif)$/)?.[1]
  if (!format || Number(response.headers.get('content-length')) > MAX_BACKGROUND_SIZE) return undefined

  const reader = response.body.getReader()
  const chunks = []
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > MAX_BACKGROUND_SIZE) {
      await reader.cancel()
      return undefined
    }
    chunks.push(value)
  }

  const bytes = Buffer.concat(chunks, length)
  const dimensions = imageSize(bytes)
  if (dimensions.type !== BACKGROUND_TYPES[format] || !dimensions.width || !dimensions.height) return undefined
  return `data:${type};base64,${bytes.toString('base64')}`
}

async function getSaying(date, fetcher) {
  const signal = AbortSignal.timeout(UPSTREAM_DEADLINE)
  const url = new URL('https://open.iciba.com/dsapi/')
  url.searchParams.set('date', date)

  let data
  try {
    data = await (await fetchOk(fetcher, url, signal)).json()
  } catch {
    return backupSaying(date)
  }
  if (data?.dateline !== date || typeof data.content !== 'string' || typeof data.note !== 'string') {
    return backupSaying(date)
  }
  const content = data.content.trim().slice(0, 500)
  const note = data.note.trim().slice(0, 200)
  if (!content || !note) return backupSaying(date)

  const picture = [data.picture4, data.picture3, data.picture2, data.picture]
    .find((value) => typeof value === 'string' && value.length > 0)
  const background = await fetchBackground(fetcher, picture, signal).catch(() => undefined)
  return { content, note, source: 'current', background }
}

function sayingMode({ source, background }) {
  if (source === 'fallback') return 'fallback-quote'
  return background ? 'current' : 'fallback-background'
}

function renderSaying(date, saying) {
  const { content, note, source, background } = saying
  const photo = background ? `<image href="${background}" width="840" height="360" preserveAspectRatio="xMidYMid slice"/>` : ''
  const label = source === 'fallback' ? '<text x="812" y="330" text-anchor="end" font-size="14" fill="#e1eaed">备用语录</text>' : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="360" viewBox="0 0 840 360" data-profile-date="${date}" data-profile-mode="${sayingMode(saying)}">
  <defs>
    <linearGradient id="sky" x2="1" y2="1" gradientUnits="objectBoundingBox">
      <stop stop-color="#10202f"/><stop offset="1" stop-color="#247984"/>
    </linearGradient>
    <radialGradient id="shade">
      <stop stop-color="#10202f" stop-opacity="0.68"/><stop offset="1" stop-color="#10202f" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="840" height="360" fill="url(#sky)"/>
  ${photo}
  <rect width="840" height="360" fill="url(#shade)"/>
  <g transform="translate(420,180)" fill="#f0f0f0" text-anchor="middle" dominant-baseline="middle" font-family="Helvetica, Arial, sans-serif">
    <text y="-40" font-size="64">${date}</text>
    <text y="40" font-size="${24 * Math.min(1, 72 / content.length)}">${escapeXml(content)}</text>
    <text y="88" font-size="${24 * Math.min(1, 32 / note.length)}">${escapeXml(note)}</text>
  </g>
  ${label}
</svg>`
}

function expiresAt(date) {
  return Date.parse(`${date}T00:00:00Z`) - BEIJING_OFFSET + MILLISECONDS_PER_DAY
}

function sendSvg(res, svg, date, instant, mode) {
  const secondsLeft = Math.floor((expiresAt(date) - instant) / 1000)
  const ttl = mode === 'current' ? secondsLeft : Math.min(secondsLeft, BACKUP_CACHE_SECONDS)
  res.set({
    'Cache-Control': 'no-cache, max-age=0, must-revalidate',
    'Vercel-CDN-Cache-Control': ttl > 0 ? `public, s-maxage=${ttl}` : 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.type('image/svg+xml').send(svg)
}

function createProfileHandlers({ now = () => new Date(), fetcher = globalThis.fetch } = {}) {
  return {
    async saying(_req, res) {
      const requestDate = getBeijingDate(now())
      let saying = await getSaying(requestDate, fetcher)
      const instant = now()
      const date = getBeijingDate(instant)
      if (date !== requestDate) {
        // If the request crosses midnight, reply with today's graphic even before the new quote loads.
        saying = backupSaying(date)
      }
      sendSvg(res, renderSaying(date, saying), date, instant, sayingMode(saying))
    },
    calendar(req, res) {
      const instant = now()
      const date = getBeijingDate(instant)
      sendSvg(res, renderCalendar(date, req.query), date, instant, 'current')
    },
  }
}

function mountProfileImages(app) {
  const { saying, calendar } = createProfileHandlers()
  app.get('/profile/daily-saying.svg', saying)
  app.get('/profile/365dots.svg', calendar)
}

module.exports = { createProfileHandlers, mountProfileImages }
