const clock = {
  timeZone: 'Asia/Dhaka',
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
} as const

const shortTime = new Intl.DateTimeFormat('en-GB', clock)
const time = new Intl.DateTimeFormat('en-GB', { ...clock, second: '2-digit' })
const dateTime = new Intl.DateTimeFormat('en-GB', {
  ...clock,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  second: '2-digit',
})

function format(iso: string | null | undefined, formatter: Intl.DateTimeFormat): string {
  if (!iso) return '–'
  // Interpret offset-free ISO timestamps as UTC so the browser's time zone never supplies the offset.
  const isUnzoned = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(iso)
  const date = new Date(isUnzoned ? `${iso.replace(' ', 'T')}Z` : iso)
  return Number.isNaN(date.getTime()) ? '–' : formatter.format(date)
}

export const fmtTime = (iso?: string | null) => format(iso, time)
export const fmtShortTime = (iso?: string | null) => format(iso, shortTime)
export const fmtDateTime = (iso?: string | null) => format(iso, dateTime)
