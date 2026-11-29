/**
 * The inbox's list and unread bookkeeping, kept free of React so it can be
 * tested on its own.
 */
import type { InboxChat } from "./agent"
import type { InboxSourceState } from "./inbox-handler"

/** A chat in a merged inbox list. */
export type InboxItem = InboxChat & { source: string }

export type InboxFilter = "needs-reply" | "open" | "ai" | "closed"

/** One `list` response from the inbox backend. */
export interface InboxListResponse {
  items: InboxItem[]
  sources: InboxSourceState[]
  nextCursor?: string
}

export interface InboxList {
  /** From the latest refresh of the first page. */
  head: InboxItem[]
  /** Older chats: later pages, and ones pushed off the first page since. */
  tail: InboxItem[]
  /** Cursor for the next "load more", if there is one. */
  cursor?: string
  /** Whether "load more" has been used, so refreshes must not move the cursor. */
  paged: boolean
  loaded: boolean
}

export const EMPTY_LIST: InboxList = { head: [], tail: [], paged: false, loaded: false }

export function chatKey(chat: { source: string; id: string }): string {
  return `${chat.source}:${chat.id}`
}

export function activityOf(chat: InboxChat): number {
  return chat.lastMessage?.createdAt ?? chat.createdAt
}

/** Every chat in the list once, newest activity first. */
export function listItems(list: InboxList): InboxItem[] {
  const byKey = new Map<string, InboxItem>()
  for (const chat of [...list.tail, ...list.head]) byKey.set(chatKey(chat), chat)
  return [...byKey.values()].sort((a, b) => activityOf(b) - activityOf(a))
}

/**
 * Apply a refresh of the first page. A chat that has gone from it is kept if it
 * was only pushed off the end, and dropped if it no longer matches (e.g. it was
 * closed). A source that failed keeps what it had.
 */
export function applyFirstPage(list: InboxList, page: InboxListResponse): InboxList {
  const fresh = new Set(page.items.map(chatKey))
  const failed = new Set(page.sources.filter((s) => !s.ok).map((s) => s.id))
  const more = sourcesWithMore(page.nextCursor)
  const oldest = new Map<string, number>()
  for (const chat of page.items) {
    const at = activityOf(chat)
    oldest.set(chat.source, Math.min(at, oldest.get(chat.source) ?? at))
  }
  const keep = (chat: InboxItem) =>
    failed.has(chat.source) ||
    (more.has(chat.source) && activityOf(chat) <= (oldest.get(chat.source) ?? Infinity))

  const gone = list.head.filter((c) => !fresh.has(chatKey(c)) && keep(c))
  const tail = [...list.tail, ...gone].filter((c) => !fresh.has(chatKey(c)))
  return {
    head: page.items,
    tail: [...new Map(tail.map((c) => [chatKey(c), c])).values()],
    cursor: list.paged ? list.cursor : page.nextCursor,
    paged: list.paged,
    loaded: true,
  }
}

/**
 * Add a "load more" page. If a source failed and the response offers no further
 * cursor, the old one is kept so the same page can be asked for again.
 */
export function applyNextPage(
  list: InboxList,
  page: InboxListResponse,
  asked: string
): InboxList {
  const failed = page.sources.some((s) => !s.ok)
  const added = new Map(list.tail.map((c) => [chatKey(c), c]))
  for (const chat of page.items) added.set(chatKey(chat), chat)
  return {
    ...list,
    tail: [...added.values()],
    cursor: page.nextCursor ?? (failed ? asked : undefined),
    paged: true,
  }
}

/** Replace one chat wherever it is, or remove it (`null`). */
export function patchList(
  list: InboxList,
  key: string,
  change: (chat: InboxItem) => InboxItem | null
): InboxList {
  const apply = (chats: InboxItem[]) =>
    chats.flatMap((c) => {
      if (chatKey(c) !== key) return [c]
      const next = change(c)
      return next ? [next] : []
    })
  return { ...list, head: apply(list.head), tail: apply(list.tail) }
}

/** The cursor names the sources that have more to give (see the inbox backend). */
function sourcesWithMore(cursor: string | undefined): Set<string> {
  if (!cursor) return new Set()
  try {
    return new Set(Object.keys(JSON.parse(cursor) as Record<string, unknown>))
  } catch {
    return new Set()
  }
}

export function matchesFilter(chat: InboxChat, filter: InboxFilter): boolean {
  if (filter === "closed") return chat.status === "closed"
  if (filter === "ai") return chat.status === "ai"
  if (filter === "needs-reply") return chat.needsReply
  return chat.status !== "closed"
}

// --- unread ------------------------------------------------------------------

/** What this browser has read. All times are the server's, never the browser's. */
export interface ReadState {
  /** Chats with no entry are unread only if the visitor wrote after this. */
  since: number
  /** Chat key → the visitor's latest message that has been looked at. */
  seen: Record<string, number>
}

const MAX_SEEN = 500

/** The starting point for a browser that has never opened the inbox. */
export function initialReadState(chats: InboxChat[]): ReadState {
  return { since: Math.max(0, ...chats.map((c) => c.lastVisitorAt ?? 0)), seen: {} }
}

export function isUnread(state: ReadState | null, chat: InboxItem): boolean {
  if (!state || chat.lastVisitorAt === undefined) return false
  return chat.lastVisitorAt > (state.seen[chatKey(chat)] ?? state.since)
}

/** Returns the same object when there is nothing new to record. */
export function markRead(state: ReadState, key: string, at: number): ReadState {
  if (at <= (state.seen[key] ?? state.since)) return state
  const entries = Object.entries({ ...state.seen, [key]: at })
  if (entries.length <= MAX_SEEN) return { ...state, seen: Object.fromEntries(entries) }
  // Forget the oldest, and treat anything that old as read.
  entries.sort((a, b) => b[1] - a[1])
  return {
    since: Math.max(state.since, entries[MAX_SEEN][1]),
    seen: Object.fromEntries(entries.slice(0, MAX_SEEN)),
  }
}

// --- alerts ------------------------------------------------------------------

/**
 * Chats that newly need a person: handed over, or written to again while
 * waiting. `alerted` is updated in place. The first call only records.
 */
export function newlyWaiting(
  alerted: Map<string, number>,
  chats: InboxItem[],
  first: boolean
): InboxItem[] {
  const found: InboxItem[] = []
  for (const chat of chats) {
    if (!chat.needsReply) continue
    const key = chatKey(chat)
    const at = chat.lastVisitorAt ?? chat.createdAt
    if (at <= (alerted.get(key) ?? -1)) continue
    alerted.set(key, at)
    if (!first) found.push(chat)
  }
  return found
}

/** A visitor seen within this long counts as still there. */
export const ONLINE_WITHIN_MS = 60_000

export function isOnline(lastSeenAt: number | undefined, now: number): boolean {
  return lastSeenAt !== undefined && now - lastSeenAt < ONLINE_WITHIN_MS
}
