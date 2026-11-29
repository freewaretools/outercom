import type { ChatStorage, ListSessionsOptions, SessionPage } from "./storage"
import type { ChatTransport } from "./transport"
import type {
  AIProvider,
  ChatEvent,
  ChatMessage,
  ChatRole,
  ChatSession,
  ChatVisitor,
} from "./types"

export interface ChatEngineOptions {
  storage: ChatStorage
  /**
   * Where agents are alerted and can reply (e.g. Telegram). Omit it to answer
   * chats only through {@link ChatEngine.agentReply} (the agent API / inbox).
   */
  transport?: ChatTransport
  /**
   * Called as things happen to a chat, so a host can send its own alerts. Best
   * effort: not awaited, and a throw or rejection is logged and ignored.
   */
  onEvent?: (event: ChatEvent) => void | Promise<void>
  /** Optional first-line AI. Omit (or pass `aiEnabled: false`) for human-only chat. */
  ai?: AIProvider
  aiEnabled?: boolean
  /** Builds the forum-topic title for a new chat. Default: "Name · email". */
  topicName?: (visitor: ChatVisitor) => string
  /** Message shown to the visitor when a chat is escalated to a human. */
  escalationMessage?: string
  /**
   * How long an escalated chat may sit with no agent reply before the AI picks
   * it back up, in ms. Guards against a visitor being stranded in silence when
   * nobody is watching the transport. Default: 10 minutes. Set `0` to disable
   * (an escalation then hands off permanently, as before).
   *
   * Only ever fires when *no* agent has replied in the session, so it can't cut
   * in on a human who is simply typing slowly.
   */
  aiResumeAfterMs?: number
  /**
   * How recently a chat's visitor must have been seen (polled) for the chat to
   * count as still active when deciding whether ending one chat should mark the
   * shared topic finished. Chats are often left open in a tab, never closed, so
   * "not closed" alone would keep a topic looking active forever. Default: 10
   * minutes.
   */
  activeWithinMs?: number
  /**
   * Optional hook to email/send a transcript. Called when a chat is closed and
   * when the visitor requests a copy. Host-provided (e.g. render + Resend) so
   * chatkit stays mailer-agnostic.
   */
  sendTranscript?: (session: ChatSession, messages: ChatMessage[]) => Promise<void>
  /**
   * Optional hook to email a visitor replies they haven't seen. Called by
   * {@link flushUnseen} when they have disconnected, and straight away for a
   * reply to a closed chat (`session.status` is then `"closed"`). Throw if the
   * email wasn't sent. Host-provided.
   */
  sendReplyNotification?: (
    session: ChatSession,
    unseen: ChatMessage[]
  ) => Promise<void>
}

const DEFAULT_ESCALATION =
  "I've passed this to our team — someone will jump in here shortly. Feel free to add any extra detail in the meantime."

/** Default window before an unanswered escalation falls back to the AI. */
const DEFAULT_AI_RESUME_MS = 10 * 60_000

/** Default recency for a chat to count as active — see `activeWithinMs`. */
const DEFAULT_ACTIVE_WITHIN_MS = 10 * 60_000

/**
 * How long a staff reply waits on the transport copy or on the mailer. Kept well
 * under the inbox's 10 s source timeout (and a webhook's), so a stalled service
 * can't make a saved reply look failed and get sent twice.
 */
const SLOW_CALL_MS = 5_000

/** A visitor whose widget checked in this recently will fetch replies itself. */
const PRESENT_WITHIN_MS = 10_000

/** Cap on the per-process "topic already unlocked" memo. */
const MAX_ENSURED_THREADS = 10_000

/** Messages the client should render (everything except the visitor's own echoes). */
const CLIENT_ROLES: ChatRole[] = ["ai", "agent", "system"]

/**
 * Orchestrates a conversation across the storage, Telegram transport, and the
 * optional AI first-line. Transport-agnostic at heart — `transport` is the only
 * Telegram-specific dependency and sits behind a small surface.
 */
export class ChatEngine {
  private readonly storage: ChatStorage
  private readonly transport?: ChatTransport
  private readonly onEvent?: (event: ChatEvent) => void | Promise<void>
  private readonly ai?: AIProvider
  private readonly aiEnabled: boolean
  private readonly topicName: (v: ChatVisitor) => string
  private readonly escalationMessage: string
  private readonly aiResumeAfterMs: number
  private readonly activeWithinMs: number
  /**
   * When each chat's widget last polled, on screen or not. `lastSeenAt` only
   * moves while the chat is being read, so on its own it would call a visitor
   * waiting with the panel shut gone. Per process: after a restart it refills.
   */
  private readonly polledAt = new Map<string, number>()
  /** Threads already unlocked in this process — see {@link ensureThreadOpen}. */
  private readonly ensuredOpen = new Set<string>()
  /** In-flight thread revivals, keyed by session id — see {@link reviveThread}. */
  private readonly reviving = new Map<string, Promise<string | null>>()
  private readonly sendTranscript?: (
    session: ChatSession,
    messages: ChatMessage[]
  ) => Promise<void>
  private readonly sendReplyNotification?: (
    session: ChatSession,
    unseen: ChatMessage[]
  ) => Promise<void>

  constructor(opts: ChatEngineOptions) {
    this.storage = opts.storage
    this.transport = opts.transport
    this.onEvent = opts.onEvent
    this.ai = opts.ai
    this.aiEnabled = (opts.aiEnabled ?? true) && !!opts.ai
    this.topicName =
      opts.topicName ?? ((v) => `${v.name} · ${v.email}`)
    this.escalationMessage = opts.escalationMessage ?? DEFAULT_ESCALATION
    this.aiResumeAfterMs = opts.aiResumeAfterMs ?? DEFAULT_AI_RESUME_MS
    this.activeWithinMs = opts.activeWithinMs ?? DEFAULT_ACTIVE_WITHIN_MS
    this.sendTranscript = opts.sendTranscript
    this.sendReplyNotification = opts.sendReplyNotification
  }

  /** True when the engine can email visitors replies they missed (`flushUnseen`). */
  get hasReplyEmail(): boolean {
    return !!this.sendReplyNotification
  }

  /**
   * Chats for an agent inbox, most recent message first. Throws
   * {@link ChatListUnsupported} when the storage adapter has no `listSessions`.
   */
  async listSessions(opts: ListSessionsOptions): Promise<SessionPage> {
    if (!this.storage.listSessions) throw new ChatListUnsupported()
    return this.storage.listSessions(opts)
  }

  /**
   * One chat with all its messages, for an agent. Unlike {@link poll} it does
   * not mark the visitor as seen.
   */
  async getConversation(
    sessionId: string
  ): Promise<{ session: ChatSession; messages: ChatMessage[] }> {
    const session = await this.requireSession(sessionId)
    return { session, messages: await this.storage.getMessages(sessionId) }
  }

  /**
   * A reply from a person that didn't come through the transport (web inbox,
   * API). Takes the chat over from the AI and copies the reply into the
   * transport thread so that stays a complete record.
   *
   * `mirrored` is `null` when there is no thread to copy to, and `false` when
   * the copy failed or hadn't finished after 5 s (it may still arrive). Neither
   * affects delivery to the visitor.
   */
  async agentReply(
    sessionId: string,
    text: string,
    opts: { authorName?: string } = {}
  ): Promise<{ message: ChatMessage; mirrored: boolean | null }> {
    const session = await this.requireSession(sessionId)
    if (session.status === "closed") throw new ChatSessionClosed(sessionId)
    const clean = text.trim()
    if (!clean) throw new Error("agentReply needs some text")

    const message = await this.append(session, "agent", clean, opts.authorName)
    session.status = (await this.setStatusUnlessClosed(sessionId, "live")) ? "live" : "closed"
    this.emit({ type: "agent_reply", session: { ...session }, message })
    // Closed while the reply was being saved: the widget may never fetch it.
    // Runs alongside the copy below, so the two time limits don't add up.
    const email =
      session.status === "closed" ? this.emailClosedReply(session, [message]) : undefined

    let mirrored: boolean | null = null
    if (this.transport && session.threadId != null) {
      const who = esc(opts.authorName || "Support")
      const copy = this.ensureThreadOpen(session)
        .then(() => this.mirror(session, `\u{1F4BB} <b>${who} (web):</b> ${esc(clean)}`))
        .catch((err) => {
          console.error("[chatkit] could not copy agent reply to the transport:", err)
          return false
        })
      mirrored = await within(copy, SLOW_CALL_MS, false)
    }
    await email
    return { message, mirrored }
  }

  /** Email the visitor a transcript on demand. Returns false if no mailer is wired. */
  async emailTranscript(sessionId: string): Promise<boolean> {
    if (!this.sendTranscript) return false
    const session = await this.storage.getSession(sessionId)
    if (!session) return false
    try {
      const messages = await this.storage.getMessages(sessionId)
      await this.sendTranscript(session, messages)
      return true
    } catch (err) {
      console.error("[chatkit] sendTranscript failed:", err)
      return false
    }
  }

  /**
   * Start a new chat: create the session, open a Telegram topic, and post the
   * captured visitor details. The pre-chat form has already collected name +
   * email (+ optional question) so a topic-per-chat is created up front.
   */
  async startSession(visitor: ChatVisitor): Promise<{ sessionId: string }> {
    const id = crypto.randomUUID()
    const now = Date.now()

    const threadId = this.transport ? await this.openThread(this.transport, visitor) : null

    const session: ChatSession = {
      id,
      visitor,
      threadId: threadId?.id ?? null,
      status: this.aiEnabled ? "ai" : "live",
      createdAt: now,
      updatedAt: now,
    }
    await this.storage.createSession(session)
    this.emit({ type: "chat_started", session: { ...session } })

    // Post the Telegram intro + handle the opening question in the BACKGROUND so
    // "Start chat" returns immediately. Awaiting these blocked the widget on two
    // Telegram round-trips plus the full AI generation. The widget shows the
    // opening message optimistically and the AI reply arrives via poll().
    void (async () => {
      try {
        if (threadId != null) {
          const header = threadId.reused
            ? "🔁 <b>Returning visitor — new chat</b>"
            : "🆕 <b>New chat</b>"
          const intro =
            `${header}\n` +
            `From: ${esc(visitor.name)} (${esc(visitor.email)})\n` +
            (visitor.topic ? `Topic: ${esc(visitor.topic)}\n` : "") +
            (this.aiEnabled
              ? `\nThe AI assistant is handling this. Reply in this topic to take over.`
              : `\nReply in this topic to respond.`)
          // Via mirror(), not the transport directly, so a thread deleted
          // between reopenTopic and here still heals — otherwise the intro is
          // the one send that can silently vanish onto a dead thread.
          await this.mirror(session, intro)
        }
        // The pre-chat question becomes the visitor's opening message.
        if (visitor.topic) {
          await this.handleVisitorMessage(id, visitor.topic)
        }
      } catch (err) {
        console.error("[chatkit] post-start tasks failed:", err)
      }
    })()

    return { sessionId: id }
  }

  /**
   * Handle a visitor message: persist + mirror to Telegram, then (if the AI is
   * handling) generate a reply. Returns any new client-facing messages produced
   * synchronously (the AI reply / escalation note) so the widget can render
   * them immediately; async agent replies arrive via {@link poll}.
   */
  async handleVisitorMessage(
    sessionId: string,
    text: string
  ): Promise<{ session: ChatSession; newMessages: ChatMessage[] }> {
    const session = await this.requireSession(sessionId)
    const clean = text.trim()
    if (!clean) return { session, newMessages: [] }

    const incoming = await this.append(session, "visitor", clean)
    this.emit({ type: "visitor_message", session: { ...session }, message: incoming })
    await this.ensureThreadOpen(session)
    await this.mirror(session, `💬 <b>${esc(session.visitor.name)}:</b> ${esc(clean)}`)

    const produced: ChatMessage[] = []

    await this.maybeResumeAi(session)

    if (session.status === "ai" && this.aiEnabled && this.ai) {
      try {
        const history = await this.storage.getMessages(sessionId)
        const ai = await this.ai.reply(history, session.visitor)

        if (await this.takenOver(sessionId)) {
          // A person has answered, or the chat has closed.
        } else if (ai.escalate) {
          produced.push(await this.escalate(session, ai.reason))
          await this.mirror(
            session,
            `🙋 <b>AI requested a human</b>${ai.reason ? ` — ${esc(ai.reason)}` : ""}`
          )
        } else {
          const reply = await this.append(session, "ai", ai.text)
          produced.push(reply)
          await this.mirror(session, `🤖 <b>AI:</b> ${esc(ai.text)}`)
        }
      } catch (err) {
        console.error("[chatkit] AI reply failed, escalating:", err)
        if (!(await this.takenOver(sessionId))) {
          produced.push(await this.escalate(session, "AI error"))
          await this.mirror(session, `⚠️ <b>AI error — needs a human.</b>`)
        }
      }
    }

    return { session: await this.requireSession(sessionId), newMessages: produced }
  }

  /**
   * Handle an inbound Telegram webhook update — a human agent replying in a
   * topic. Flips the session to `live` so the AI stays quiet, or closes it on
   * `/close`. Returns true if the update mapped to a known session.
   */
  async handleWebhookUpdate(update: unknown): Promise<boolean> {
    const parsed = this.transport?.parseUpdate(update)
    if (!parsed) return false

    const session = await this.storage.getSessionByThread(parsed.threadId)
    if (!session) return false

    if (parsed.command === "close") {
      await this.closeSession(session.id)
      return true
    }

    const message = await this.append(session, "agent", parsed.text, parsed.fromName)
    const open = await this.setStatusUnlessClosed(session.id, "live")
    this.emit({
      type: "agent_reply",
      session: { ...session, status: open ? "live" : "closed" },
      message,
    })
    if (!open) {
      // A finished chat stays finished: the widget has stopped checking for
      // replies, so email this one instead.
      const email = await this.emailClosedReply({ ...session, status: "closed" }, [message])
      const to = esc(session.visitor.email)
      const notice = {
        sent: `📧 <b>This chat is closed</b>, so that reply was emailed to ${to}.`,
        pending: `⏳ <b>This chat is closed</b>. The email to ${to} is taking a while and isn't confirmed.`,
        unsent: `🔒 <b>This chat is closed</b>, so the visitor may not see that reply. Email them at ${to}.`,
      }[email]
      await this.mirror(session, notice, { revive: false })
    }
    return true
  }

  /**
   * Poll for messages the visitor hasn't fetched yet, plus the live status. Also
   * records the visitor as "seen" now, which {@link flushUnseen} keys off.
   * Pass `seen: false` when the chat isn't on screen, so replies it fetches can
   * still be emailed. `history` includes the visitor's own messages, for a
   * widget that is showing the chat from scratch.
   */
  async poll(
    sessionId: string,
    after = 0,
    opts: { seen?: boolean; history?: boolean } = {}
  ): Promise<{ status: ChatSession["status"]; messages: ChatMessage[] }> {
    const session = await this.requireSession(sessionId)
    const messages = await this.storage.getMessages(sessionId, {
      after,
      roles: opts.history ? [...CLIENT_ROLES, "visitor"] : CLIENT_ROLES,
    })
    if (session.status !== "closed") {
      if (this.polledAt.size >= MAX_ENSURED_THREADS) this.polledAt.clear()
      this.polledAt.set(sessionId, Date.now())
    }
    if (session.status !== "closed" && opts.seen !== false) {
      await this.storage.updateSession(sessionId, { lastSeenAt: Date.now() })
    }
    return { status: session.status, messages }
  }

  /**
   * Email visitors who haven't had the chat on screen for >= thresholdMs the
   * agent/AI replies they never saw. Idempotent via `notifiedAt`. Call from a cron.
   * Returns how many sessions were emailed.
   */
  async flushUnseen(thresholdMs: number): Promise<number> {
    if (!this.sendReplyNotification || thresholdMs <= 0) return 0
    const now = Date.now()
    const idle = await this.storage.getSessionsIdleSince(now - thresholdMs)
    let sent = 0
    for (const session of idle) {
      const since = Math.max(session.lastSeenAt ?? 0, session.notifiedAt ?? 0)
      const unseen = await this.storage.getMessages(session.id, {
        after: since,
        roles: ["ai", "agent"],
      })
      if (unseen.length === 0) continue
      try {
        await this.sendReplyNotification(session, unseen)
        await this.storage.updateSession(session.id, { notifiedAt: now })
        sent++
      } catch (err) {
        console.error("[chatkit] reply notification failed:", err)
      }
    }
    return sent
  }

  /**
   * The visitor ended/reset the chat from their side. Post a notice into the
   * topic so agents know replies won't reach them, then close it. No transcript
   * email (the visitor chose to start over, not to wrap up).
   */
  async abandonSession(sessionId: string): Promise<void> {
    const session = await this.storage.getSession(sessionId)
    if (!session || session.status === "closed") return
    await this.mirror(
      session,
      "🚪 <b>The visitor left / reset the chat.</b> " +
        (this.sendReplyNotification
          ? "Replies here won't appear in their chat, but <b>will be emailed to them</b>."
          : "Replies here won't reach them."),
      // The chat is over; if the topic is already gone there is nothing to save.
      { revive: false }
    )
    await this.storage.updateSession(sessionId, { status: "closed" })
    this.emit({ type: "closed", session: { ...session, status: "closed" } })
    await this.finishThread(session)
  }

  /**
   * End a chat. Emails the transcript unless `sendTranscript: false` (e.g. when
   * an agent is tidying away a stale chat).
   *
   * When no transcript goes, staff replies a departed visitor never received are
   * emailed through `sendReplyNotification`, since {@link flushUnseen} skips
   * closed chats. `emailUnseen: false` stops that (a host with reply emails
   * switched off).
   */
  async closeSession(
    sessionId: string,
    opts: { sendTranscript?: boolean; emailUnseen?: boolean } = {}
  ): Promise<void> {
    const session = await this.storage.getSession(sessionId)
    if (!session) return
    const alreadyClosed = session.status === "closed"
    if (!alreadyClosed) {
      await this.append(session, "system", "This chat has been closed. Thanks for getting in touch!")
    }
    await this.storage.updateSession(sessionId, { status: "closed" })

    // Email the transcript once, on the transition to closed.
    let transcriptSent = false
    if (!alreadyClosed && this.sendTranscript && opts.sendTranscript !== false) {
      try {
        const messages = await this.storage.getMessages(sessionId)
        await this.sendTranscript(session, messages)
        transcriptSent = true
      } catch (err) {
        console.error("[chatkit] transcript on close failed:", err)
      }
    }
    if (!alreadyClosed && !transcriptSent && opts.emailUnseen !== false) {
      // Never at the cost of finishing the close.
      await this.emailUndelivered(session).catch((err) =>
        console.error("[chatkit] could not email unreceived replies:", err)
      )
    }

    // Only on the transition to closed — re-closing an already-closed chat has
    // nothing new to mark (and would otherwise re-mark a topic a newer chat has
    // since reopened).
    if (!alreadyClosed) {
      this.emit({ type: "closed", session: { ...session, status: "closed" } })
      await this.finishThread(session)
    }
  }

  // --- internals -----------------------------------------------------------

  /** Find or create the transport thread for a new chat. Null if that failed. */
  private async openThread(
    transport: ChatTransport,
    visitor: ChatVisitor
  ): Promise<{ id: string; reused: boolean } | null> {
    // Reuse one topic per customer email; reopen it if a prior chat closed it.
    const existing = await this.storage.getThreadByEmail(visitor.email)
    // Only an explicit `false` means the topic is gone. A transport that predates
    // the boolean return (or can't tell) yields undefined and is treated as
    // alive — assuming otherwise would recreate a topic on every return visit.
    if (
      existing !== null &&
      (await transport.reopenTopic(
        existing,
        (await this.threadTitle(existing)) ?? this.topicName(visitor)
      )) !== false
    ) {
      this.markEnsuredOpen(existing)
      return { id: existing, reused: true }
    }
    // No thread yet, or the remembered one has been deleted — mint a new one
    // rather than stranding this chat on a dead thread.
    try {
      const id = await transport.createTopic(this.topicName(visitor))
      this.markEnsuredOpen(id) // brand new — can't be locked
      return { id, reused: false }
    } catch (err) {
      // If topic creation fails (misconfigured group/perms), the chat still
      // works AI-only; agent relay just won't be available until fixed.
      console.error("[chatkit] could not create transport thread:", err)
      return null
    }
  }

  /** All sessions on a thread (empty when the storage adapter can't say). */
  private async threadSessions(threadId: string): Promise<ChatSession[]> {
    try {
      return (await this.storage.getThreadSessions?.(threadId)) ?? []
    } catch (err) {
      console.error("[chatkit] getThreadSessions failed:", err)
      return []
    }
  }

  /**
   * The topic's canonical title: that of the session that CREATED the thread.
   * Titles are only ever set from this — never from whatever the current visitor
   * typed — so returning under a different name (or someone else typing a known
   * email) can't retitle a shared topic. `null` when the adapter can't say.
   */
  private titleFrom(sessions: ChatSession[]): string | null {
    if (sessions.length === 0) return null
    const owner = sessions.reduce((a, b) => (b.createdAt < a.createdAt ? b : a))
    return this.topicName(owner.visitor)
  }

  private async threadTitle(threadId: string): Promise<string | null> {
    return this.titleFrom(await this.threadSessions(threadId))
  }

  /** Is this (other) chat still in use? Recently seen, and not closed. */
  private isActive(s: ChatSession): boolean {
    return (
      s.status !== "closed" &&
      Date.now() - Math.max(s.lastSeenAt ?? s.createdAt, this.polledAt.get(s.id) ?? 0) <
        this.activeWithinMs
    )
  }

  /**
   * A chat ended: mark its thread finished — unless another chat on the same
   * (shared) thread is still active, in which case the thread stays open and
   * unmarked so agents don't skip a live conversation.
   */
  private async finishThread(session: ChatSession): Promise<void> {
    if (!this.transport || session.threadId == null) return
    const sessions = await this.threadSessions(session.threadId)
    if (sessions.some((s) => s.id !== session.id && this.isActive(s))) return
    await this.transport.closeTopic(
      session.threadId,
      this.titleFrom(sessions) ?? this.topicName(session.visitor)
    )
  }

  private markEnsuredOpen(threadId: string): void {
    if (this.ensuredOpen.size >= MAX_ENSURED_THREADS) this.ensuredOpen.clear()
    this.ensuredOpen.add(threadId)
  }

  /**
   * Unlock a thread once per process before relaying into it. A resumed chat
   * never goes through {@link startSession}, so a topic locked by an older
   * version (or by hand) would otherwise stay read-only to non-admin agents.
   * No name is passed: this only unlocks, it never retitles.
   */
  private async ensureThreadOpen(session: ChatSession): Promise<void> {
    const threadId = session.threadId
    if (!this.transport || threadId == null || this.ensuredOpen.has(threadId)) return
    this.markEnsuredOpen(threadId)
    try {
      // `false` (deleted) is left to mirror(), which revives the thread.
      await this.transport.reopenTopic(threadId)
    } catch (err) {
      console.error("[chatkit] could not unlock topic:", err)
    }
  }

  private async requireSession(id: string): Promise<ChatSession> {
    const s = await this.storage.getSession(id)
    if (!s) throw new ChatSessionNotFound(id)
    return s
  }

  /**
   * Hand an escalated chat back to the AI when no human ever picked it up.
   * Escalation is otherwise a one-way door: if the transport is misconfigured or
   * nobody is watching, the visitor sits in silence indefinitely.
   *
   * Mutates `session` in place so the caller's AI branch sees the new status.
   */
  private async maybeResumeAi(session: ChatSession): Promise<void> {
    if (session.status !== "live") return
    if (!this.aiEnabled || !this.ai || this.aiResumeAfterMs <= 0) return

    // One thread can serve several sessions (topics are reused per email), but
    // an inbound agent reply is recorded against only the session that
    // currently owns the thread. A non-owner therefore can't see that a human
    // is already in the topic — so it must never resume, or the AI would talk
    // over that human. Only the owner may speak for the thread.
    if (session.threadId != null) {
      const owner = await this.storage.getSessionByThread(session.threadId)
      if (owner != null && owner.id !== session.id) return
    }

    const history = await this.storage.getMessages(session.id)
    // If an agent has ever spoken, this chat belongs to them — never talk over
    // a human, however long they take to reply.
    if (history.some((m) => m.role === "agent")) return

    // The escalation notice is the only `system` message a live session can
    // have (close writes one too, but that sets status to `closed`), so its
    // timestamp is when the handoff started.
    const systems = history.filter((m) => m.role === "system")
    if (systems.length === 0) return
    const escalatedAt = systems[systems.length - 1].createdAt
    if (Date.now() - escalatedAt < this.aiResumeAfterMs) return

    if (await this.takenOver(session.id)) return
    await this.storage.updateSession(session.id, { status: "ai" })
    session.status = "ai"
    await this.mirror(
      session,
      "🤖 <b>No agent replied — the AI has picked this back up.</b>"
    )
  }

  /**
   * A chat is closing: email the staff replies its visitor left without getting.
   * `session` is as it was before closing.
   */
  private async emailUndelivered(session: ChatSession): Promise<void> {
    if (!this.sendReplyNotification) return
    const seenAt = session.lastSeenAt ?? 0
    if (Date.now() - seenAt < PRESENT_WITHIN_MS) return
    const replies = await this.storage.getMessages(session.id, {
      after: Math.max(seenAt, session.notifiedAt ?? 0),
      roles: ["agent"],
    })
    if (replies.length === 0) return
    const email = await this.emailClosedReply({ ...session, status: "closed" }, replies)
    if (email === "sent") return
    await this.mirror(
      session,
      `⚠️ <b>Closed with replies the visitor hasn't received.</b> ` +
        (email === "pending" ? "The email to " : "Email them at ") +
        esc(session.visitor.email) +
        (email === "pending" ? " is taking a while and isn't confirmed." : "."),
      { revive: false }
    )
  }

  /**
   * Email a reply to a closed chat, waiting no longer than the transport copy
   * does. `"pending"`: the mailer is still working on it.
   */
  private async emailClosedReply(
    session: ChatSession,
    replies: ChatMessage[]
  ): Promise<"sent" | "pending" | "unsent"> {
    const notify = this.sendReplyNotification
    if (!notify) return "unsent"
    const send = (async () => {
      try {
        await notify(session, replies)
      } catch (err) {
        console.error("[chatkit] reply to a closed chat was not emailed:", err)
        return "unsent" as const
      }
      try {
        await this.storage.updateSession(session.id, { notifiedAt: Date.now() })
      } catch (err) {
        console.error("[chatkit] could not record the emailed reply:", err)
      }
      return "sent" as const
    })()
    return within<"sent" | "pending" | "unsent">(send, SLOW_CALL_MS, "pending")
  }

  /**
   * Is the AI out of this chat: has a person ever replied, or has it closed?
   * Call it immediately before writing on the AI's behalf.
   */
  private async takenOver(sessionId: string): Promise<boolean> {
    const replies = await this.storage.getMessages(sessionId, { roles: ["agent"] })
    if (replies.length > 0) return true
    // Read the status last: it is the one that can change under us.
    const session = await this.storage.getSession(sessionId)
    return !session || session.status === "closed"
  }

  /** Change a chat's status, re-reading it first so a closed chat stays closed. */
  private async setStatusUnlessClosed(
    sessionId: string,
    status: "ai" | "live"
  ): Promise<boolean> {
    const session = await this.storage.getSession(sessionId)
    if (!session || session.status === "closed") return false
    await this.storage.updateSession(sessionId, { status })
    return true
  }

  /** Tell the visitor a person is coming and hand the chat to the agents. */
  private async escalate(session: ChatSession, reason?: string): Promise<ChatMessage> {
    const note = await this.append(session, "system", this.escalationMessage)
    if (await this.setStatusUnlessClosed(session.id, "live")) {
      this.emit({
        type: "escalated",
        session: { ...session, status: "live" },
        ...(reason ? { reason } : {}),
      })
    }
    return note
  }

  private emit(event: ChatEvent): void {
    const hook = this.onEvent
    if (!hook) return
    void Promise.resolve()
      .then(() => hook(event))
      .catch((err) => console.error(`[chatkit] onEvent(${event.type}) failed:`, err))
  }

  private async append(
    session: ChatSession,
    role: ChatRole,
    text: string,
    authorName?: string
  ): Promise<ChatMessage> {
    const message: ChatMessage = {
      id: crypto.randomUUID(),
      sessionId: session.id,
      role,
      text,
      createdAt: Date.now(),
      ...(authorName ? { authorName } : {}),
    }
    await this.storage.appendMessage(message)
    return message
  }

  /**
   * Relay text into the session's transport thread, healing the thread if it has
   * been deleted upstream. Best-effort throughout: a transport that is down must
   * never break the visitor's conversation.
   *
   * Pass `revive: false` for terminal notices (the chat is ending) — resurrecting
   * a deleted topic just to announce a chat nobody saw is noise, not recovery.
   */
  private async mirror(
    session: ChatSession,
    html: string,
    opts?: { revive?: boolean }
  ): Promise<boolean> {
    const transport = this.transport
    if (!transport || session.threadId == null) return false
    // `res?` guards transports that predate SendResult and still return void.
    const res = await transport.sendMessage(session.threadId, html)
    if (!res?.threadGone) return res?.ok ?? true
    if (opts?.revive === false) return false

    // The topic was deleted out from under us. Without this the session is
    // pinned to a dead thread forever and every relay silently vanishes.
    const revived = await this.reviveThread(transport, session)
    if (revived == null) return false
    const retried = await transport.sendMessage(revived, html)
    return retried?.ok ?? true
  }

  /**
   * Replace a deleted transport thread with a fresh one and persist it, so the
   * session (and, via `getThreadByEmail`, the visitor's next session) stops
   * pointing at the dead id.
   *
   * Concurrent messages share one in-flight revival — otherwise a visitor firing
   * off three messages at once would mint three topics.
   */
  private reviveThread(
    transport: ChatTransport,
    session: ChatSession
  ): Promise<string | null> {
    const existing = this.reviving.get(session.id)
    if (existing) return existing

    // Deferred via a microtask so the map entry below is installed BEFORE the
    // body runs. Invoking an async IIFE directly runs it synchronously up to
    // its first await — a storage adapter that throws synchronously would then
    // hit `finally` before `set`, leaving a resolved-null promise cached
    // forever and permanently disabling revival for this session.
    const task = Promise.resolve().then(async (): Promise<string | null> => {
      try {
        // A concurrent request may have already healed this session and cleared
        // the in-flight entry; adopt its thread instead of minting another.
        const fresh = await this.storage.getSession(session.id)
        if (fresh?.threadId != null && fresh.threadId !== session.threadId) {
          session.threadId = fresh.threadId
          return fresh.threadId
        }

        const threadId = await transport.createTopic(
          this.topicName(session.visitor)
        )
        await this.storage.updateSession(session.id, { threadId })
        session.threadId = threadId
        console.warn(
          "[chatkit] transport thread was gone — recreated as:",
          threadId
        )
        await transport.sendMessage(
          threadId,
          "🔁 <b>Topic recreated</b> — the previous one was deleted, so this chat continues here.\n" +
            `From: ${esc(session.visitor.name)} (${esc(session.visitor.email)})`
        )
        return threadId
      } catch (err) {
        console.error("[chatkit] could not recreate transport thread:", err)
        return null
      } finally {
        this.reviving.delete(session.id)
      }
    })

    this.reviving.set(session.id, task)
    return task
  }
}

export class ChatSessionClosed extends Error {
  constructor(public readonly sessionId: string) {
    super(`chat session is closed: ${sessionId}`)
    this.name = "ChatSessionClosed"
  }
}

export class ChatListUnsupported extends Error {
  constructor() {
    super("this storage adapter does not implement listSessions")
    this.name = "ChatListUnsupported"
  }
}

export class ChatSessionNotFound extends Error {
  constructor(public readonly sessionId: string) {
    super(`chat session not found: ${sessionId}`)
    this.name = "ChatSessionNotFound"
  }
}

/** `work`'s result, or `fallback` if it takes longer than `ms`. */
async function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

/** Escape text for Telegram HTML parse mode. */
function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}
