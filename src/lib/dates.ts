import type { ChatSummary } from './api'

/** Groups chats, newest first, under headings like "Today". Goes by calendar days, not hours. */
export function groupByDate(chats: ChatSummary[], now = new Date()): { label: string; chats: ChatSummary[] }[] {
  const daysAgo = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n).getTime()
  const starts: [string, number][] = [
    ['Today', daysAgo(0)],
    ['Yesterday', daysAgo(1)],
    ['Last 7 days', daysAgo(7)],
    ['Last 30 days', daysAgo(30)],
    ['Older', -Infinity],
  ]
  const groups = starts.map(([label]) => ({ label, chats: [] as ChatSummary[] }))
  for (const chat of chats) groups[starts.findIndex(([, start]) => chat.updated >= start)].chats.push(chat)
  return groups.filter((g) => g.chats.length)
}
