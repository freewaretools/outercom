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
  items: InboxItem[]
  /** Present while there are older chats to load. */
  cursor?: string
  loaded: boolean
}

export const EMPTY_LIST: InboxList = { items: [], loaded: false }

export function chatKey(chat: { source: string; id: string }): string {
  return `${chat.source}:${chat.id}`
}

export function activityOf(chat: InboxChat): number {
  return chat.lastMessage?.createdAt ?? chat.createdAt
}

/** Every chat in the list, newest activity first. */
export function listItems(list: InboxList): InboxItem[] {
  return [...list.items].sort((a, b) => activityOf(b) - activityOf(a))
}

/**
 * Replace the list with a fresh read of every page loaded so far, so a chat that
 * no longer matches (e.g. closed elsewhere) goes, however old it is. A source
 * that failed keeps what it had.
 */
export function mergePages(
  list: InboxList,
  pages: InboxListResponse[]
): { list: InboxList; sources: InboxSourceState[] } {
  const sources = new Map<string, InboxSourceState>()
  const items = new Map<string, InboxItem>()
  for (const page of pages) {
    // Later pages only name the sources that had more; a failure there counts.
    for (const s of page.sources) if (!s.ok || !sources.has(s.id)) sources.set(s.id, s)
    for (const chat of page.items) {
      if (!items.has(chatKey(chat))) items.set(chatKey(chat), chat)
    }
  }
  for (const chat of list.items) {
    if (sources.get(chat.source)?.ok === false && !items.has(chatKey(chat))) {
      items.set(chatKey(chat), chat)
    }
  }
  return {
    list: { items: [...items.values()], cursor: pages[pages.length - 1]?.nextCursor, loaded: true },
    sources: [...sources.values()],
  }
}

/** Replace one chat, or remove it (`null`). */
export function patchList(
  list: InboxList,
  key: string,
  change: (chat: InboxItem) => InboxItem | null
): InboxList {
  const items = list.items.flatMap((c) => {
    if (chatKey(c) !== key) return [c]
    const next = change(c)
    return next ? [next] : []
  })
  return { ...list, items }
}

export function matchesFilter(chat: InboxChat, filter: InboxFilter): boolean {
  if (filter === "closed") return chat.status === "closed"
  if (filter === "ai") return chat.status === "ai"
  if (filter === "needs-reply") return chat.needsReply
  return chat.status !== "closed"
}

/**
 * Local list search: name, email, topic and the last-message preview. Empty
 * query matches everything. Matching is case-insensitive and ignores stray
 * surrounding spaces.
 */
export function matchesSearch(chat: InboxChat, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const hay = [
    chat.visitor.name,
    chat.visitor.email,
    chat.visitor.topic ?? "",
    chat.lastMessage?.text ?? "",
  ]
    .join("\n")
    .toLowerCase()
  return hay.includes(q)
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

/**
 * The starting point for a browser that has never opened the inbox: everything
 * up to now is read, including chats that aren't in the list (closed ones).
 */
export function initialReadState(chats: InboxChat[], serverNow = 0): ReadState {
  const latest = chats.map((c) => c.lastVisitorAt ?? 0)
  return { since: Math.max(serverNow, ...latest), seen: {} }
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

const MAX_SOUNDED = 200

/**
 * `stored` is what has been sounded so far (JSON, or null). `fresh` says whether
 * any of `chats` has news since then; `record` is what to store afterwards.
 */
export function recordSounded(
  stored: string | null,
  chats: InboxItem[]
): { fresh: boolean; record: string } {
  let sounded: Record<string, number> = {}
  try {
    const parsed: unknown = JSON.parse(stored ?? "{}")
    if (parsed && typeof parsed === "object") sounded = parsed as Record<string, number>
  } catch {
    /* unreadable: start again */
  }
  let fresh = false
  for (const chat of chats) {
    const key = chatKey(chat)
    const at = chat.lastVisitorAt ?? chat.createdAt
    if (at <= (sounded[key] ?? -1)) continue
    sounded[key] = at
    fresh = true
  }
  const newest = Object.entries(sounded)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_SOUNDED)
  return { fresh, record: JSON.stringify(Object.fromEntries(newest)) }
}

/**
 * Chats that newly need a person: handed over, or written to again while
 * waiting. `alerted` is updated in place, so each is returned once.
 */
export function newlyWaiting(alerted: Map<string, number>, chats: InboxItem[]): InboxItem[] {
  const found: InboxItem[] = []
  for (const chat of chats) {
    if (!chat.needsReply) continue
    const key = chatKey(chat)
    const at = chat.lastVisitorAt ?? chat.createdAt
    if (at <= (alerted.get(key) ?? -1)) continue
    alerted.set(key, at)
    found.push(chat)
  }
  return found
}

/**
 * Did the server clearly turn a request down? Anything else that failed (no
 * answer, a server error, a success we couldn't read) may still have been done.
 */
export function wasRefused(status: number | undefined): boolean {
  return status !== undefined && status >= 400 && status < 500
}

/** A visitor seen within this long counts as still there. */
export const ONLINE_WITHIN_MS = 60_000

export function isOnline(lastSeenAt: number | undefined, now: number): boolean {
  return lastSeenAt !== undefined && now - lastSeenAt < ONLINE_WITHIN_MS
}
