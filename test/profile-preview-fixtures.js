'use strict'

const { createProfileHandlers } = require('../lib/profile-images')

const NEW_YEAR = Date.parse('2027-01-01T00:00:00+08:00')
const PREVIEW_WINDOW = 30 * 60 * 1000
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAAAAAAALAAAAAABAAEAAAIBRAA7', 'base64')

function timeout(signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Preview network timeout')), 5000)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    }, { once: true })
  })
}

function fixtureFetch(scenario) {
  return async (url, { signal }) => {
    if (scenario === 'outage') return timeout(signal)
    if (url.hostname === 'open.iciba.com') {
      return Response.json({
        dateline: url.searchParams.get('date'),
        content: 'Preview quote & clock check',
        note: '跨日验收',
        picture4: 'https://example.test/fixture.gif',
      })
    }
    if (scenario === 'background-outage') return timeout(signal)
    return new Response(PIXEL, { headers: { 'Content-Type': 'image/gif' } })
  }
}

module.exports = (app) => {
  app.get('/profile-proof/:scenario/:epoch/:asset', (req, res) => {
    const { scenario, epoch, asset } = req.params
    const rollover = Number(epoch)
    if (!['rollover', 'outage', 'background-outage'].includes(scenario) ||
        !/^\d{13}$/.test(epoch) || Math.abs(Date.now() - rollover) > PREVIEW_WINDOW) {
      return res.sendStatus(404)
    }
    const { saying, calendar } = createProfileHandlers({
      now: scenario === 'rollover' ? () => new Date(NEW_YEAR + Date.now() - rollover) : undefined,
      fetcher: fixtureFetch(scenario),
    })
    if (asset === 'daily-saying.svg') return saying(req, res)
    if (asset === '365dots.svg') return calendar(req, res)
    return res.sendStatus(404)
  })
}
