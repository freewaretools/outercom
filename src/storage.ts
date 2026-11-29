import type { ChatMessage, ChatSession, ChatRole, ChatStatus } from "./types"

export interface ListSessionsOptions {
  /** Only these statuses. Omit for all. */
  status?: ChatStatus[]
  /** Maximum items to return (at least 1). */
  limit: number
  /** `nextCursor` from the previous page. Opaque to callers. */
  cursor?: string
}

/** A session plus what an inbox needs to show it in a list. */
export interface SessionSummary {
  session: ChatSession
  lastMessage: ChatMessage | null
  /** When the visitor last wrote. */
  lastVisitorAt?: number
  /** When a person last replied. */
  lastAgentAt?: number
}

export interface SessionPage {
  items: SessionSummary[]
  /** Present only when there are more items. */
  nextCursor?: string
}

/**
 * Persistence seam. The host app supplies a concrete implementation
 * (e.g. Postgres/Prisma) so chatkit itself stays storage-agnostic.
 *
 * Sessions and the agent↔visitor relay are inherently async and survive
 * across requests/cold-starts, so a real adapter must be durable — the
 * in-memory adapter below is for local dev and the OSS demo only.
 */
export interface ChatStorage {
  createSession(session: ChatSession): Promise<void>
  getSession(id: string): Promise<ChatSession | null>
  /** Map an inbound transport thread back to its session. */
  getSessionByThread(threadId: string): Promise<ChatSession | null>
  /**
   * Most recent thread id for a visitor email (case-insensitive), or null.
   * Lets the engine reuse one topic per customer instead of spawning a new one
   * each time they start a chat.
   */
  getThreadByEmail(email: string): Promise<string | null>
  /**
   * Every session that has used a transport thread, any status, any order.
   *
   * Optional, and no schema change is needed (a plain `WHERE thread_id = ?`).
   * Threads are shared across a visitor's chats, so with this the engine can
   * (a) keep the topic title stable — it is always the title of the session that
   * CREATED the thread, never whatever a later visitor typed — and (b) leave a
   * thread unmarked while another chat on it is still active. Without it the
   * engine falls back to the current session's title and marks the thread as soon
   * as any one chat ends.
   */
  getThreadSessions?(threadId: string): Promise<ChatSession[]>
  updateSession(id: string, patch: Partial<ChatSession>): Promise<void>

  /**
   * Non-closed sessions whose visitor hasn't been seen since `beforeTs`
   * (using lastSeenAt, falling back to createdAt). Used to find disconnected
   * visitors who may have unseen replies to email.
   */
  getSessionsIdleSince(beforeTs: number): Promise<ChatSession[]>

  /**
   * Sessions for an agent inbox, ordered by latest activity, newest first.
   * Activity is the last message's time, or the session's creation time when it
   * has none. Do NOT order by `updatedAt`: every widget poll changes it.
   *
   * Optional, and needs no schema change. Without it the inbox can't list chats.
   */
  listSessions?(opts: ListSessionsOptions): Promise<SessionPage>

  appendMessage(message: ChatMessage): Promise<void>
  getMessages(
    sessionId: string,
    opts?: { after?: number; roles?: ChatRole[] }
  ): Promise<ChatMessage[]>
}

/**
 * Reference adapter — keeps everything in process memory. Fine for `next dev`
 * on a single instance and for trying the OSS demo; do NOT use in production
 * (state is lost on restart and not shared across instances).
 */
export class InMemoryStorage implements ChatStorage {
  private sessions = new Map<string, ChatSession>()
  private threadIndex = new Map<string, string>()
  private messages = new Map<string, ChatMessage[]>()

  async createSession(session: ChatSession): Promise<void> {
    this.sessions.set(session.id, { ...session })
    if (session.threadId != null) {
      this.threadIndex.set(session.threadId, session.id)
    }
    if (!this.messages.has(session.id)) this.messages.set(session.id, [])
  }

  async getSession(id: string): Promise<ChatSession | null> {
    const s = this.sessions.get(id)
    return s ? { ...s } : null
  }

  async getSessionByThread(threadId: string): Promise<ChatSession | null> {
    const id = this.threadIndex.get(threadId)
    return id ? this.getSession(id) : null
  }

  async getThreadByEmail(email: string): Promise<string | null> {
    const target = email.trim().toLowerCase()
    let latest: ChatSession | null = null
    for (const s of this.sessions.values()) {
      if (s.threadId && s.visitor.email.trim().toLowerCase() === target) {
        if (!latest || s.createdAt > latest.createdAt) latest = s
      }
    }
    return latest?.threadId ?? null
  }

  async getThreadSessions(threadId: string): Promise<ChatSession[]> {
    const out: ChatSession[] = []
    for (const s of this.sessions.values()) {
      if (s.threadId === threadId) out.push({ ...s })
    }
    return out
  }

  async updateSession(id: string, patch: Partial<ChatSession>): Promise<void> {
    const existing = this.sessions.get(id)
    if (!existing) return
    const next = { ...existing, ...patch, updatedAt: Date.now() }
    this.sessions.set(id, next)
    if (patch.threadId != null) {
      this.threadIndex.set(patch.threadId, id)
    }
  }

  async getSessionsIdleSince(beforeTs: number): Promise<ChatSession[]> {
    const out: ChatSession[] = []
    for (const s of this.sessions.values()) {
      if (s.status === "closed") continue
      if ((s.lastSeenAt ?? s.createdAt) < beforeTs) out.push({ ...s })
    }
    return out
  }

  async listSessions(opts: ListSessionsOptions): Promise<SessionPage> {
    const rows = [...this.sessions.values()]
      .filter((s) => !opts.status || opts.status.includes(s.status))
      .map((session) => {
        const messages = this.messages.get(session.id) ?? []
        const latest = (role?: ChatRole) =>
          messages.reduce<ChatMessage | null>(
            (best, m) =>
              (!role || m.role === role) && (!best || m.createdAt >= best.createdAt) ? m : best,
            null
          )
        const lastMessage = latest()
        const summary: SessionSummary = {
          session: { ...session },
          lastMessage: lastMessage ? { ...lastMessage } : null,
          lastVisitorAt: latest("visitor")?.createdAt,
          lastAgentAt: latest("agent")?.createdAt,
        }
        return { summary, at: lastMessage?.createdAt ?? session.createdAt, id: session.id }
      })
      .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))

    // Cursor "<activity>:<id>" of the last item served, so chats that move to
    // the top between pages don't shift the ones that haven't been served.
    let from = rows
    if (opts.cursor) {
      const split = opts.cursor.indexOf(":")
      const at = Number(opts.cursor.slice(0, split))
      const id = opts.cursor.slice(split + 1)
      from = rows.filter((r) => r.at < at || (r.at === at && r.id < id))
    }
    const page = from.slice(0, opts.limit)
    const last = page[page.length - 1]
    return {
      items: page.map((r) => r.summary),
      ...(from.length > page.length && last ? { nextCursor: `${last.at}:${last.id}` } : {}),
    }
  }

  async appendMessage(message: ChatMessage): Promise<void> {
    const list = this.messages.get(message.sessionId) ?? []
    list.push({ ...message })
    this.messages.set(message.sessionId, list)
  }

  async getMessages(
    sessionId: string,
    opts?: { after?: number; roles?: ChatRole[] }
  ): Promise<ChatMessage[]> {
    let list = this.messages.get(sessionId) ?? []
    if (opts?.after != null) list = list.filter((m) => m.createdAt > opts.after!)
    if (opts?.roles) list = list.filter((m) => opts.roles!.includes(m.role))
    return list.map((m) => ({ ...m }))
  }
}
