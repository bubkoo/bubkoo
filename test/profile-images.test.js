'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { createProfileHandlers } = require('../lib/profile-images')

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAAAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
const DECEMBER_15 = '2026-12-15T14:00:00+08:00'
const BEFORE_MIDNIGHT = '2026-12-15T23:59:59+08:00'
const AFTER_MIDNIGHT = '2026-12-16T00:00:01+08:00'

function response() {
  return {
    set(headers) { this.headers = headers; return this },
    type(type) { this.contentType = type; return this },
    send(body) { this.body = body; return this },
  }
}

function upstream(background = () => new Response(GIF, { headers: { 'Content-Type': 'image/gif' } })) {
  return async (url) => {
    if (url.hostname === 'open.iciba.com') {
      return Response.json({
        dateline: url.searchParams.get('date'),
        content: 'A & B < C',
        note: '当天短句',
        picture4: 'https://example.test/photo.gif',
      })
    }
    assert.equal(url.hostname, 'images.weserv.nl')
    return background()
  }
}

function handlers(instant, fetcher) {
  return createProfileHandlers({ now: () => new Date(instant), fetcher })
}

test('a cold request returns both current cards and escapes the quote', async () => {
  const endpoint = handlers(DECEMBER_15, upstream())
  const saying = response()
  const calendar = response()
  await endpoint.saying({}, saying)
  endpoint.calendar({}, calendar)

  assert.equal(saying.contentType, 'image/svg+xml')
  assert.equal(calendar.contentType, 'image/svg+xml')
  assert.match(saying.body, /data-profile-mode="current"/)
  assert.match(saying.body, /data-profile-date="2026-12-15"/)
  assert.match(saying.body, /A &amp; B &lt; C/)
  assert.match(saying.body, /data:image\/gif;base64,/)
  assert.match(calendar.body, />349\/365<\/text>/)
  assert.match(saying.headers['Cache-Control'], /\bno-cache\b/)
  assert.equal(saying.headers['Vercel-CDN-Cache-Control'], 'public, s-maxage=36000')
})

test('a failed or invalid background still returns the original current quote on a built-in background', async () => {
  for (const background of [
    () => { throw new Error('Image upstream timeout') },
    () => new Response('Not an image', { headers: { 'Content-Type': 'image/jpeg' } }),
  ]) {
    const result = response()
    await handlers(DECEMBER_15, upstream(background)).saying({}, result)
    assert.match(result.body, /data-profile-mode="fallback-background"/)
    assert.match(result.body, /A &amp; B &lt; C/)
    assert.match(result.body, /fill="url\(#sky\)"/)
    assert.equal(result.headers['Vercel-CDN-Cache-Control'], 'public, s-maxage=30')
  }
})

test('an unavailable or stale quote returns the proven date with a labelled built-in quote', async () => {
  for (const upstream of [
    async () => { throw new Error('Quote upstream timeout') },
    async () => Response.json({ dateline: '2026-12-14', content: 'Old quote', note: '旧句' }),
  ]) {
    const result = response()
    await handlers(DECEMBER_15, upstream).saying({}, result)
    assert.match(result.body, /data-profile-date="2026-12-15"/)
    assert.match(result.body, /data-profile-mode="fallback-quote"/)
    assert.match(result.body, /备用语录/)
    assert.doesNotMatch(result.body, /Old quote/)
    assert.equal(result.headers['Vercel-CDN-Cache-Control'], 'public, s-maxage=30')
  }
})

test('same routes change date at Beijing midnight and the old cache cannot span it', async () => {
  const before = response()
  const after = response()
  await handlers(BEFORE_MIDNIGHT, upstream()).saying({}, before)
  await handlers(AFTER_MIDNIGHT, upstream()).saying({}, after)
  assert.match(before.body, /data-profile-date="2026-12-15"/)
  assert.equal(before.headers['Vercel-CDN-Cache-Control'], 'public, s-maxage=1')
  assert.match(after.body, /data-profile-date="2026-12-16"/)
  const calendar = response()
  handlers(AFTER_MIDNIGHT, upstream()).calendar({}, calendar)
  assert.match(calendar.body, />350\/365<\/text>/)
})

test('a request that straddles midnight never returns a quote with the wrong date', async () => {
  const times = [BEFORE_MIDNIGHT, AFTER_MIDNIGHT]
  const endpoint = createProfileHandlers({ now: () => new Date(times.shift()), fetcher: upstream() })
  const result = response()
  await endpoint.saying({}, result)
  assert.match(result.body, /data-profile-date="2026-12-16"/)
  assert.match(result.body, /data-profile-mode="fallback-quote"/)
  assert.doesNotMatch(result.body, /当天短句/)
})
