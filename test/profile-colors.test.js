'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { calendarColors } = require('../lib/profile-colors')
const { renderCalendar } = require('../lib/profile-calendar')
const { createProfileHandlers } = require('../lib/profile-images')

const jade = { dotColor: '6FF2E9', weekendColor: '4AA6A8', holidayColor: 'FF6459' }
const base = '#6FF2E9'
const weekend = '#4AA6A8'
const holiday = '#FF6459'

test('year totals include full breaks, with weekend workdays restored', () => {
  for (const [year, weekends, holidays] of [[2026, 84, 33], [2027, 88, 29]]) {
    const { colorForDay } = calendarColors(year, jade)
    const colors = Array.from({ length: 365 }, (_, i) => {
      const date = new Date(Date.UTC(year, 0, i + 1))
      return colorForDay(date.getUTCMonth() + 1, date.getUTCDate())
    })
    assert.deepEqual([base, weekend, holiday].map(c => colors.filter(x => x === c).length),
      [248, weekends, holidays])
  }
  const { colorForDay } = calendarColors(2026, jade)
  assert.equal(colorForDay(1, 3), holiday)
  assert.equal(colorForDay(1, 4), base)
  assert.equal(colorForDay(1, 10), weekend)
  assert.equal(colorForDay(2, 14), base)
  assert.equal(colorForDay(2, 15), holiday)
  assert.equal(colorForDay(2, 23), holiday)
  assert.equal(colorForDay(2, 24), base)
  assert.equal(calendarColors(2027, jade).colorForDay(2, 14), base)
})

test('colors opt in independently and explicit switches take precedence', () => {
  const ordinary = renderCalendar('2026-01-12')
  assert.doesNotMatch(ordinary, /<circle [^>]+fill=/)
  assert.equal(renderCalendar('2026-01-12', { ...jade, weekend: 'false', holiday: 'off' }), ordinary)
  const weekends = calendarColors(2026, { weekendColor: '#4aa6a8' })
  assert.equal(weekends.colorForDay(1, 1), base)
  assert.equal(weekends.colorForDay(1, 4), weekend)
  const holidays = calendarColors(2026, { holidayColor: 'ff6459' })
  assert.equal(holidays.colorForDay(1, 3), holiday)
  assert.equal(holidays.colorForDay(1, 10), base)
  const custom = calendarColors(2026, { theme: 'jade', weekend: 'true', holiday: 'CN', holidayColor: 'abcDEF' })
  assert.equal(custom.colorForDay(1, 1), '#ABCDEF')
  assert.equal(custom.colorForDay(1, 10), weekend)
})

test('invalid or repeated parameters never enter the SVG', () => {
  const query = { dotColor: 'invalid', weekendColor: ['123456'], holidayColor: '1234567', theme: 'unknown' }
  assert.equal(renderCalendar('2026-03-01', query), renderCalendar('2026-03-01'))
})

test('December 31 and January 1 use the same URL, new schedule and matching layers', () => {
  const render = (instant) => {
    const { calendar } = createProfileHandlers({ now: () => new Date(instant) })
    const res = {
      set(headers) { this.headers = headers },
      type() { return this },
      send(body) { this.svg = body },
    }
    calendar({ query: { ...jade, weekend: 'true', holiday: 'CN' } }, res)
    return res
  }
  const before = render('2026-12-31T15:59:59Z')
  assert.equal(before.headers['Vercel-CDN-Cache-Control'], 'public, s-maxage=1')
  assert.match(before.svg, />365\/365</)
  const after = render('2026-12-31T16:00:00Z')
  assert.match(after.svg, /data-profile-date="2027-01-01"/)
  assert.match(after.svg, />1\/365</)
  assert.match(after.svg, /fill="#FF6459" class="blink"/)
  assert.equal(after.svg.match(/fill="#FF6459"/g).length, 29 + 1)
  assert.equal(after.svg.match(/fill="#4AA6A8"/g).length, 88)
})

test('unknown years preserve leap days and weekends without reusing old holidays', () => {
  const svg = renderCalendar('2028-02-29', jade)
  assert.match(svg, />60\/366</)
  assert.doesNotMatch(svg, /#FF6459/)
  assert.match(svg, /#4AA6A8/)
})
