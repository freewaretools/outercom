"use client"

/** Everything the inbox screen does, without the markup. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { InboxChatDetail } from "./agent"
import {
  chatKey,
  EMPTY_LIST,
  initialReadState,
  isUnread,
  listItems,
  markRead,
  matchesFilter,
  mergePages,
  newlyWaiting,
  patchList,
  type InboxFilter,
  type InboxItem,
  type InboxList,
  type InboxListResponse,
  type ReadState,
} from "./inbox-state.js"
import type { InboxSourceState } from "./inbox-handler"
import { playBoop } from "./sound.js"
import type { ChatMessage, ChatStatus } from "./types"

export interface UseInboxOptions {
  /** The inbox backend's URL. Default "/api/inbox". */
  apiBase?: string
  /** How often to refresh while the tab is visible. Default 5 s. */
  pollIntervalMs?: number
  /** How often to refresh while it is hidden. Default 30 s. */
  hiddenPollIntervalMs?: number
  /** Prefix for what is kept in localStorage (read state, mute). */
  storageKey?: string
}

export interface InboxConversation {
  chat: InboxChatDetail & { source: string }
  messages: ChatMessage[]
  /** Whether a visitor who has left gets replies by email. */
  replyEmail: boolean
}

export type NotificationState = "unsupported" | "default" | "granted" | "denied"

const OPEN: ChatStatus[] = ["ai", "live"]
const CLOSED: ChatStatus[] = ["closed"]
type ListKind = "open" | "closed"
/** Longer than the inbox backend waits for a source (10 s). */
const REQUEST_TIMEOUT_MS = 20_000

class InboxRequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

export function useInbox(options: UseInboxOptions = {}) {
  const {
    apiBase = "/api/inbox",
    pollIntervalMs = 5_000,
    hiddenPollIntervalMs = 30_000,
    storageKey = "outercom:inbox",
  } = options

  const [openList, setOpenList] = useState<InboxList>(EMPTY_LIST)
  const [closedList, setClosedList] = useState<InboxList>(EMPTY_LIST)
  const [sources, setSources] = useState<InboxSourceState[]>([])
  const [filter, setFilter] = useState<InboxFilter>("open")
  const [sourceFilter, setSourceFilter] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [conversation, setConversation] = useState<InboxConversation | null>(null)
  const [conversationError, setConversationError] = useState<string | null>(null)
  const [sending, setSending] = useState<Record<string, boolean>>({})
  const [loadingMore, setLoadingMore] = useState(false)
  const [read, setRead] = useState<ReadState | null>(null)
  const [muted, setMuted] = useState(false)
  const [notifications, setNotifications] = useState<NotificationState>("unsupported")
  const [visible, setVisible] = useState(true)
  /** Server time minus browser time, from the `Date` response header. */
  const [clockOffset, setClockOffset] = useState(0)

  const selectedRef = useRef<string | null>(null)
  const mutedRef = useRef(muted)
  const audioRef = useRef<AudioContext | null>(null)
  const alertedRef = useRef(new Map<string, number>())
  /** Sources that have answered once: their chats can be news from then on. */
  const knownSourcesRef = useRef(new Set<string>())
  /** Bumped by every change we make, so an older refresh can't undo it. */
  const versionRef = useRef(0)
  /** The same per chat, for reads of one conversation. */
  const chatVersionsRef = useRef(new Map<string, number>())
  /** How many pages of each list to keep loaded. */
  const pagesRef = useRef<Record<ListKind, number>>({ open: 1, closed: 1 })
  /** The latest load of each list, so an earlier one finishing late is ignored. */
  const loadsRef = useRef<Record<ListKind, number>>({ open: 0, closed: 0 })
  const serverTimeRef = useRef(0)
  mutedRef.current = muted

  const request = useCallback(
    async <T>(body: Record<string, unknown>): Promise<T> => {
      const res = await fetch(apiBase, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        // Without this, one request that never answers would stop the refreshes.
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      const date = Date.parse(res.headers.get("date") ?? "")
      if (date) serverTimeRef.current = date
      // The header has whole seconds, so ignore differences smaller than that.
      if (date) setClockOffset(Math.abs(date - Date.now()) > 2_000 ? date - Date.now() : 0)
      const data = (await res.json().catch((err: Error) => {
        if (err.name === "TimeoutError") throw err
        return null
      })) as (T & { error?: string }) | null
      if (res.ok && data) return data
      throw new InboxRequestError(
        res.status === 401
          ? "You're signed out. Sign in again, then reload."
          : (data?.error ?? `Request failed (${res.status})`),
        res.status
      )
    },
    [apiBase]
  )

  // --- stored preferences ----------------------------------------------------

  useEffect(() => {
    setMuted(readStorage(`${storageKey}:muted`) === "1")
    setRead(parseReadState(readStorage(`${storageKey}:read`)))
    if (typeof Notification !== "undefined") setNotifications(Notification.permission)
  }, [storageKey])

  useEffect(() => {
    if (read) writeStorage(`${storageKey}:read`, JSON.stringify(read))
  }, [read, storageKey])

  const toggleMute = useCallback(() => {
    setMuted((m) => {
      writeStorage(`${storageKey}:muted`, m ? "0" : "1")
      return !m
    })
  }, [storageKey])

  const enableNotifications = useCallback(async () => {
    if (typeof Notification === "undefined") return
    setNotifications(await Notification.requestPermission())
  }, [])

  // Browsers only allow sound after the page has been interacted with.
  useEffect(() => {
    const arm = () => {
      try {
        audioRef.current ??= new AudioContext()
        if (audioRef.current.state === "suspended") void audioRef.current.resume()
      } catch {
        /* no audio */
      }
    }
    window.addEventListener("pointerdown", arm)
    window.addEventListener("keydown", arm)
    return () => {
      window.removeEventListener("pointerdown", arm)
      window.removeEventListener("keydown", arm)
    }
  }, [])

  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    update()
    document.addEventListener("visibilitychange", update)
    return () => document.removeEventListener("visibilitychange", update)
  }, [])

  const select = useCallback((key: string | null) => {
    // Choosing the open chat again must not blank it: nothing would reload it.
    if (key === selectedRef.current) return
    selectedRef.current = key
    setSelectedKey(key)
    setConversation(null)
    setConversationError(null)
  }, [])

  const alertFor = useCallback((chats: InboxItem[]) => {
    if (chats.length === 0) return
    const ctx = audioRef.current
    if (!mutedRef.current && ctx?.state === "running") playBoop(ctx)
    if (!document.hidden || typeof Notification === "undefined") return
    if (Notification.permission !== "granted") return
    for (const chat of chats) {
      try {
        const note = new Notification(chat.visitor.name, {
          body: chat.lastMessage?.text.slice(0, 140),
          // One per chat, replaced as it grows.
          tag: chatKey(chat),
        })
        note.onclick = () => {
          window.focus()
          select(chatKey(chat))
          note.close()
        }
      } catch {
        /* some browsers only allow notifications from a service worker */
      }
    }
  }, [select])

  // --- loading ---------------------------------------------------------------

  const loadList = useCallback(
    async (kind: ListKind) => {
      const version = versionRef.current
      const load = ++loadsRef.current[kind]
      const status = kind === "open" ? OPEN : CLOSED
      const pages: InboxListResponse[] = []
      let cursor: string | undefined
      do {
        const page: InboxListResponse = await request<InboxListResponse>({
          action: "list",
          status,
          ...(cursor ? { cursor } : {}),
        })
        pages.push(page)
        cursor = page.nextCursor
      } while (cursor && pages.length < pagesRef.current[kind])
      if (version !== versionRef.current || load !== loadsRef.current[kind]) return

      const setList = kind === "open" ? setOpenList : setClosedList
      setList((list) => mergePages(list, pages).list)
      const answered = mergePages(EMPTY_LIST, pages).sources
      setSources(answered)
      if (kind !== "open") return

      // Only the first page holds news: later ones are older chats. A source
      // answering for the first time is recorded without an alert.
      const [first, ...older] = pages
      const known = knownSourcesRef.current
      const waiting = newlyWaiting(alertedRef.current, first.items)
      newlyWaiting(alertedRef.current, older.flatMap((p) => p.items))
      alertFor(waiting.filter((c) => known.has(c.source)))
      for (const s of first.sources) if (s.ok) known.add(s.id)
      if (first.sources.some((s) => s.ok)) {
        setRead((state) => state ?? initialReadState(first.items, serverTimeRef.current))
      }
    },
    [request, alertFor]
  )

  const loadConversation = useCallback(
    async (key: string) => {
      const version = chatVersionsRef.current.get(key)
      const { source, id } = splitKey(key)
      try {
        const data = await request<InboxConversation>({ action: "read", source, sessionId: id })
        if (selectedRef.current !== key) return
        if (version !== chatVersionsRef.current.get(key)) return
        setConversation({ ...data, chat: { ...data.chat, source } })
        setConversationError(null)
        // An older chat in the list may have been closed since it was loaded.
        if (data.chat.status === "closed") setOpenList((l) => patchList(l, key, () => null))
      } catch (err) {
        if (selectedRef.current !== key) return
        setConversationError(messageOf(err))
      }
    },
    [request]
  )

  const refresh = useCallback(async () => {
    const key = selectedRef.current
    const lists = Promise.all([
      loadList("open"),
      filter === "closed" ? loadList("closed") : undefined,
    ])
      .then(() => setError(null))
      .catch((err) => setError(messageOf(err)))
    await Promise.all([lists, key ? loadConversation(key) : undefined])
  }, [filter, loadList, loadConversation])

  // One refresh at a time: the next is timed from when the last one finished.
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      await refresh()
      if (!stopped) timer = setTimeout(tick, visible ? pollIntervalMs : hiddenPollIntervalMs)
    }
    void tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [refresh, visible, pollIntervalMs, hiddenPollIntervalMs])

  useEffect(() => {
    if (selectedKey) void loadConversation(selectedKey)
  }, [selectedKey, loadConversation])

  // --- derived ---------------------------------------------------------------

  const openChats = useMemo(() => listItems(openList), [openList])
  const closedChats = useMemo(() => listItems(closedList), [closedList])
  const list = filter === "closed" ? closedList : openList
  const chats = useMemo(
    () =>
      (filter === "closed" ? closedChats : openChats).filter(
        (c) => matchesFilter(c, filter) && (!sourceFilter || c.source === sourceFilter)
      ),
    [filter, sourceFilter, openChats, closedChats]
  )
  const needsReplyCount = useMemo(
    () => openChats.filter((c) => c.needsReply).length,
    [openChats]
  )

  // Looking at a chat reads it.
  useEffect(() => {
    if (!selectedKey || !visible || conversation === null) return
    const latest = conversation.messages.reduce(
      (at, m) => (m.role === "visitor" ? Math.max(at, m.createdAt) : at),
      0
    )
    setRead((state) => (state ? markRead(state, selectedKey, latest) : state))
  }, [selectedKey, visible, conversation, read === null])

  // --- actions ---------------------------------------------------------------

  /** Record that we changed a chat, so reads already in flight are dropped. */
  const changed = useCallback((key: string) => {
    versionRef.current++
    const versions = chatVersionsRef.current
    versions.set(key, (versions.get(key) ?? 0) + 1)
  }, [])

  const loadMore = useCallback(async () => {
    if (!list.cursor || loadingMore) return
    const kind: ListKind = filter === "closed" ? "closed" : "open"
    pagesRef.current[kind]++
    setLoadingMore(true)
    try {
      await loadList(kind)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setLoadingMore(false)
    }
  }, [list.cursor, loadingMore, filter, loadList])

  /**
   * Send a reply to a chat. Resolves with a warning to show (or null) once the
   * reply is saved, and rejects with a message saying what happened otherwise.
   */
  const reply = useCallback(
    async (key: string, text: string): Promise<string | null> => {
      const { source, id } = splitKey(key)
      setSending((s) => ({ ...s, [key]: true }))
      try {
        const result = await request<{ message: ChatMessage; mirrored: boolean | null }>({
          action: "reply",
          source,
          sessionId: id,
          text,
        })
        changed(key)
        setConversation((c) =>
          c && chatKey(c.chat) === key && !c.messages.some((m) => m.id === result.message.id)
            ? {
                ...c,
                chat: { ...c.chat, status: "live" },
                messages: [...c.messages, result.message],
              }
            : c
        )
        setOpenList((l) =>
          patchList(l, key, (chat) => ({
            ...chat,
            status: "live",
            needsReply: false,
            lastMessage: result.message,
            lastAgentAt: result.message.createdAt,
          }))
        )
        return result.mirrored === false
          ? "Sent. The copy to your team's chat app wasn't confirmed."
          : null
      } catch (err) {
        const refused = err instanceof InboxRequestError && err.status < 500
        // 409: closed since we looked. No clear refusal: it may have been saved.
        // Either way, show what the chat holds now.
        if (!refused || (err as InboxRequestError).status === 409) void loadConversation(key)
        throw new Error(
          refused
            ? `Not sent. ${messageOf(err)}`
            : `Couldn't confirm that was sent. Check the chat before sending again. ${messageOf(err)}`
        )
      } finally {
        setSending((s) => ({ ...s, [key]: false }))
      }
    },
    [request, loadConversation, changed]
  )

  const closeChat = useCallback(
    async (key: string, sendTranscript: boolean): Promise<void> => {
      const { source, id } = splitKey(key)
      try {
        await request({ action: "close", source, sessionId: id, sendTranscript })
      } catch (err) {
        void loadConversation(key)
        throw new Error(messageOf(err))
      }
      changed(key)
      setOpenList((l) => patchList(l, key, () => null))
      if (selectedRef.current === key) void loadConversation(key)
      if (filter === "closed") void loadList("closed").catch(() => {})
    },
    [request, filter, loadConversation, loadList, changed]
  )

  return {
    chats,
    loaded: list.loaded,
    filter,
    setFilter,
    sources,
    sourceFilter,
    setSourceFilter,
    needsReplyCount,
    /** Set when the inbox backend itself can't be reached. */
    error,
    hasMore: list.cursor !== undefined,
    loadingMore,
    loadMore,
    refresh,
    selectedKey,
    select,
    conversation: conversation && chatKey(conversation.chat) === selectedKey ? conversation : null,
    conversationError,
    sending,
    reply,
    closeChat,
    isUnread: (chat: InboxItem) => isUnread(read, chat),
    muted,
    toggleMute,
    notifications,
    enableNotifications,
    /** The server's idea of now, for "is the visitor still there?". */
    now: () => Date.now() + clockOffset,
  }
}

export type InboxController = ReturnType<typeof useInbox>

/** Source ids can't be assumed free of colons; session ids can. */
function splitKey(key: string): { source: string; id: string } {
  const at = key.lastIndexOf(":")
  return { source: key.slice(0, at), id: key.slice(at + 1) }
}

function mergeSources(a: InboxSourceState[], b: InboxSourceState[]): InboxSourceState[] {
  const byId = new Map(a.map((s) => [s.id, s]))
  for (const s of b) byId.set(s.id, s)
  return [...byId.values()]
}

function messageOf(err: unknown): string {
  if (err instanceof InboxRequestError) return err.message
  if ((err as Error)?.name === "TimeoutError") return "The server didn't answer in time."
  // fetch rejects with a TypeError when the network is the problem.
  return "Couldn't reach the server."
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* private mode or full */
  }
}

function parseReadState(raw: string | null): ReadState | null {
  try {
    const parsed = JSON.parse(raw ?? "") as ReadState
    return typeof parsed?.since === "number" && parsed.seen ? parsed : null
  } catch {
    return null
  }
}
