'use strict'

const palettes = new Map([
  ['mint', ['#6FF2E9', '#A59BFF', '#FFAE63']],
  ['ocean', ['#89C9FF', '#52E3AC', '#FF809C']],
  ['jade', ['#6FF2E9', '#4AA6A8', '#FF6459']],
])

// State Council annual notices. Inclusive MMDD ranges include adjusted days off.
// Without a published schedule, use normal weekdays and weekends for that year.
const china = {
  // https://www.beijing.gov.cn/fuwu/bmfw/sy/jrts/202511/t20251104_4258838.html
  2026: {
    breaks: [[101, 103], [215, 223], [404, 406], [501, 505], [619, 621], [925, 927], [1001, 1007]],
    workdays: [104, 214, 228, 509, 920, 1010],
  },
  // https://www.forestry.gov.cn/lyj/1/szxx/20261105/695102.html
  2027: {
    breaks: [[101, 103], [205, 213], [403, 405], [501, 505], [609, 609], [915, 915], [1001, 1007]],
    workdays: [131, 214, 508, 926, 1009],
  },
}

function hex(value) {
  if (typeof value === 'string' && /^#?[0-9a-f]{6}$/i.test(value)) {
    return '#' + value.slice(-6).toUpperCase()
  }
}

function calendarColors(year, query = {}) {
  const palette = palettes.get(query.theme) || palettes.get('mint')
  const base = hex(query.dotColor) || palette[0]
  const weekend = hex(query.weekendColor)
  const holiday = hex(query.holidayColor)
  // A valid color opts in unless the caller explicitly controls that category.
  const weekends = query.weekend === undefined
    ? !!weekend
    : typeof query.weekend === 'string' && /^(true|1)$/i.test(query.weekend)
  const holidays = query.holiday === undefined
    ? !!holiday
    : typeof query.holiday === 'string' && /^cn$/i.test(query.holiday)
  const schedule = holidays && china[year]

  function colorForDay(month, day) {
    if (schedule) {
      const mmdd = month * 100 + day
      if (schedule.workdays.includes(mmdd)) return base
      if (schedule.breaks.some(([start, end]) => start <= mmdd && mmdd <= end)) {
        return holiday || palette[2]
      }
    }
    if (weekends) {
      const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
      if (weekday === 0 || weekday === 6) return weekend || palette[1]
    }
    return base
  }
  return { base, colorForDay }
}

module.exports = { calendarColors }
