'use strict'

const { calendarColors } = require('./profile-colors')

const beijingCalendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })

function getBeijingDate(instant = new Date()) {
  return beijingCalendar.format(instant)
}

function renderCalendar(date, query) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!parts) throw new RangeError('Expected a calendar date in YYYY-MM-DD format')

  const [year, month, day] = parts.slice(1).map(Number)
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const months = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (month < 1 || month > 12 || day < 1 || day > months[month - 1]) {
    throw new RangeError('Invalid calendar date')
  }

  const elapsed = months.slice(0, month - 1).reduce((total, count) => total + count, day)
  const totalDays = leapYear ? 366 : 365
  const percentage = Math.round(100 * elapsed / totalDays)
  const { base, colorForDay } = calendarColors(year, query)
  const background = []
  const foreground = []
  let ordinal = 0

  // Preserve the original @365dots/svg layout and its centered month rows.
  for (const [index, days] of months.entries()) {
    const offset = days === 31 ? 0 : days === 30 ? 5 : 15
    for (let date = 1; date <= days; date++) {
      ordinal++
      const position = `cx="${date * 10 - 5 + offset}" cy="${index * 10 + 5}" r="2.5"`
      const color = colorForDay(index + 1, date)
      const fill = color === base ? '' : ` fill="${color}"`
      const dot = `<circle ${position}${fill}`
      background.push(`${dot}/>`)
      if (ordinal <= elapsed) {
        const isToday = ordinal === elapsed
        const animation = isToday ? 'blink' : 'fadeIn'
        const delay = ordinal * 20 + (isToday ? 100 : 0)
        foreground.push(`${dot} class="${animation}" style="animation-delay:${delay}ms"/>`)
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="340" height="175" viewBox="0 0 340 175" data-profile-date="${date}" data-profile-mode="current">
  <rect width="340" height="175" fill="#000"/>
  <g transform="translate(0 24)" dominant-baseline="middle">
    <text class="text-year" x="15">${parts[1]}</text>
    <text class="text-percent" x="170">${percentage}%</text>
    <text class="text-progress" x="325">${elapsed}/${totalDays}</text>
  </g>
  <g transform="translate(15 40)" fill="${base}">
    <g opacity="0.3">${background.join('')}</g>
    <g>${foreground.join('')}</g>
  </g>
  <style>
    text { font-family: DIN Condensed, Arial Narrow, Helvetica Neue, Arial, sans-serif; }
    .text-year { text-anchor: start; font-size: 18px; fill: #fff; }
    .text-percent { text-anchor: middle; font-size: 24px; fill: #ff0000; }
    .text-progress { text-anchor: end; font-size: 18px; fill: #AAFF55; }
    @keyframes blink { 0%, 100% { opacity: 1; } 50% { opacity: 0; } }
    @keyframes fadeIn {
      0% { opacity: 0; r: 2.5px; }
      25%, 75% { opacity: 1; r: 3.5px; }
      100% { opacity: 1; r: 2.5px; }
    }
    .blink { opacity: 0; animation: blink 1s linear infinite; }
    .fadeIn { opacity: 0; animation: fadeIn 0.8s linear forwards; }
    @media (prefers-reduced-motion: reduce) {
      .blink, .fadeIn { animation: none; opacity: 1; }
    }
  </style>
</svg>`
}

module.exports = { getBeijingDate, renderCalendar }
