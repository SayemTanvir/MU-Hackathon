export const CONSOLE_HREF = '?view=console'
export const WORKFLOW_ID = 'workflow'

/** Preserve bookmarked incident hashes and keep the console open when it clears one. */
export function consoleEntry(href: string): URL | null {
  const url = new URL(href)
  if (url.searchParams.get('view') === 'console') return url
  if (!url.hash || url.hash === '#' + WORKFLOW_ID) return null

  url.searchParams.set('view', 'console')
  return url
}
