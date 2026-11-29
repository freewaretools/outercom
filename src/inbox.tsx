"use client"

/**
 * A ready-made inbox for answering chats. Point `apiBase` at a backend made with
 * `createInboxHandler`. No CSS framework: it brings its own small stylesheet,
 * themed with `--oc-*` variables.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import { useTitleCount } from "./browser.js"
import {
  activityOf,
  chatKey,
  isOnline,
  matchesSearch,
  type InboxFilter,
  type InboxItem,
} from "./inbox-state.js"
import {
  useInbox,
  type InboxController,
  type InboxConversation,
  type UseInboxOptions,
} from "./use-inbox.js"
import type { ChatMessage } from "./types"

export { useInbox }
export { useInboxAlerts, type UseInboxAlertsOptions } from "./use-inbox-alerts.js"
export type { InboxController, InboxConversation, UseInboxOptions, InboxItem, InboxFilter }
export type { NotificationState } from "./use-inbox.js"

export interface InboxProps extends UseInboxOptions {
  /** "auto" follows the operating system. Default "auto". */
  theme?: "auto" | "light" | "dark"
  accentColor?: string
  /** Label on the AI's messages. Default "Assistant". */
  aiLabel?: string
  /** Prefix the page title with the number of chats waiting. Default true. */
  titleCount?: boolean
  /** Your own details about the visitor, shown beside the conversation. */
  renderContext?: (chat: InboxConversation["chat"]) => ReactNode
  /** The inbox fills its parent, which should have a height. */
  className?: string
  style?: CSSProperties
}

const FILTERS: Array<[InboxFilter, string]> = [
  ["needs-reply", "Needs reply"],
  ["open", "Open"],
  ["ai", "AI handling"],
  ["closed", "Closed"],
]

export function Inbox({
  theme = "auto",
  accentColor,
  aiLabel = "Assistant",
  titleCount = true,
  renderContext,
  className,
  style,
  ...options
}: InboxProps) {
  const inbox = useInbox(options)
  // Kept per chat here, so switching chats loses neither.
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [notices, setNotices] = useState<Record<string, Notice | null>>({})
  const [query, setQuery] = useState("")
  const [checked, setChecked] = useState<Set<string>>(() => new Set())
  const [bulk, setBulk] = useState<"no" | "asking" | "working">("no")
  const [bulkTranscript, setBulkTranscript] = useState(false)
  const [bulkNotice, setBulkNotice] = useState<Notice | null>(null)
  useTitleCount(titleCount ? inbox.needsReplyCount : 0)

  const labels = new Map(inbox.sources.map((s) => [s.id, s.label]))
  const several = inbox.sources.length > 1
  const broken = inbox.sources.filter((s) => !s.ok)
  const chats = useMemo(
    () => inbox.chats.filter((c) => matchesSearch(c, query)),
    [inbox.chats, query]
  )
  const closableKeys = useMemo(
    () => chats.filter((c) => c.status !== "closed").map(chatKey),
    [chats]
  )

  // Drop ticks that left the list (filter, search, or a close).
  useEffect(() => {
    setChecked((prev) => {
      const keep = new Set(closableKeys)
      let changed = false
      const next = new Set<string>()
      for (const key of prev) {
        if (keep.has(key)) next.add(key)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [closableKeys])

  // A new filter or source: clear the selection so Close doesn't hit hidden chats.
  useEffect(() => {
    setChecked(new Set())
    setBulk("no")
    setBulkNotice(null)
  }, [inbox.filter, inbox.sourceFilter])

  function toggleCheck(key: string, on: boolean) {
    setChecked((prev) => {
      const next = new Set(prev)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })
  }

  function toggleAll(on: boolean) {
    setChecked(on ? new Set(closableKeys) : new Set())
  }

  async function closeSelected() {
    const keys = [...checked]
    if (keys.length === 0) return
    setBulk("working")
    setBulkNotice(null)
    let failed = 0
    for (const key of keys) {
      try {
        await inbox.closeChat(key, bulkTranscript)
        setChecked((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      } catch {
        failed++
      }
    }
    setBulk("no")
    setBulkTranscript(false)
    if (failed > 0) {
      setBulkNotice({
        text:
          failed === keys.length
            ? `Couldn't close ${failed === 1 ? "that chat" : `any of the ${failed} chats`}.`
            : `Closed ${keys.length - failed}; ${failed} failed.`,
        failed: true,
      })
    }
  }

  const selectedCount = checked.size
  const allChecked = closableKeys.length > 0 && selectedCount === closableKeys.length

  return (
    <div
      className={className ? `oc-inbox ${className}` : "oc-inbox"}
      data-theme={theme}
      style={{ ...(accentColor ? ({ "--oc-accent": accentColor } as CSSProperties) : {}), ...style }}
    >
      <style>{STYLES}</style>
      <div className="oc-layout" data-selected={inbox.selectedKey ? "true" : "false"}>
        <section className="oc-list" aria-label="Chats">
          <header className="oc-toolbar">
            <div className="oc-filters" role="group" aria-label="Filter chats">
              {FILTERS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className="oc-chip"
                  aria-pressed={inbox.filter === id}
                  onClick={() => inbox.setFilter(id)}
                >
                  {label}
                  {id === "needs-reply" && inbox.needsReplyCount > 0 && (
                    <span className="oc-count">{inbox.needsReplyCount}</span>
                  )}
                </button>
              ))}
            </div>
            <label className="oc-search-wrap">
              <span className="oc-sr">Search chats</span>
              <input
                type="search"
                className="oc-search"
                placeholder="Search name, email or message"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div className="oc-tools">
              {several && (
                <select
                  className="oc-select"
                  aria-label="Source"
                  value={inbox.sourceFilter ?? ""}
                  onChange={(e) => inbox.setSourceFilter(e.target.value || null)}
                >
                  <option value="">All sources</option>
                  {inbox.sources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              )}
              <button type="button" className="oc-link" onClick={inbox.toggleMute}>
                {inbox.muted ? "Sound off" : "Sound on"}
              </button>
              {inbox.notifications === "default" && (
                <button type="button" className="oc-link" onClick={inbox.enableNotifications}>
                  Turn on notifications
                </button>
              )}
            </div>
          </header>
          {closableKeys.length > 0 && (
            <div className="oc-bulkbar">
              <label className="oc-bulk-all">
                <input
                  type="checkbox"
                  checked={allChecked}
                  disabled={bulk === "working"}
                  onChange={(e) => toggleAll(e.target.checked)}
                />{" "}
                {selectedCount > 0 ? `${selectedCount} selected` : "Select"}
              </label>
              {selectedCount > 0 && bulk === "no" && (
                <button
                  type="button"
                  className="oc-button oc-danger"
                  onClick={() => setBulk("asking")}
                >
                  Close selected
                </button>
              )}
              {selectedCount > 0 && bulk === "no" && (
                <button type="button" className="oc-link" onClick={() => toggleAll(false)}>
                  Clear
                </button>
              )}
            </div>
          )}
          {bulk !== "no" && selectedCount > 0 && (
            <div className="oc-confirm">
              <label>
                <input
                  type="checkbox"
                  checked={bulkTranscript}
                  disabled={bulk === "working"}
                  onChange={(e) => setBulkTranscript(e.target.checked)}
                />{" "}
                Email each visitor a transcript
              </label>
              <span className="oc-confirm-actions">
                <button
                  type="button"
                  className="oc-link"
                  disabled={bulk === "working"}
                  onClick={() => {
                    setBulk("no")
                    setBulkTranscript(false)
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="oc-button oc-danger"
                  disabled={bulk === "working"}
                  onClick={() => void closeSelected()}
                >
                  {bulk === "working"
                    ? "Closing…"
                    : `Close ${selectedCount} chat${selectedCount === 1 ? "" : "s"}`}
                </button>
              </span>
            </div>
          )}
          {inbox.error && (
            <div className="oc-banner" role="alert">
              {inbox.error}
            </div>
          )}
          {bulkNotice && (
            <div className="oc-banner" role="alert">
              {bulkNotice.text}
            </div>
          )}
          {broken.map((s) => (
            <div key={s.id} className="oc-banner" role="alert">
              {s.label}: {s.error ?? "unavailable"}
            </div>
          ))}
          <ul className="oc-rows">
            {chats.map((chat) => {
              const key = chatKey(chat)
              return (
                <Row
                  key={key}
                  chat={chat}
                  selected={key === inbox.selectedKey}
                  unread={inbox.isUnread(chat)}
                  sourceLabel={several ? (labels.get(chat.source) ?? chat.source) : undefined}
                  now={inbox.now()}
                  checked={checked.has(key)}
                  checkDisabled={bulk === "working"}
                  onToggleCheck={(on) => toggleCheck(key, on)}
                  onSelect={() => inbox.select(key)}
                />
              )
            })}
          </ul>
          {chats.length === 0 && !inbox.error && (
            <p className="oc-empty">
              {!inbox.loaded
                ? "Loading…"
                : query.trim()
                  ? "No chats match."
                  : "No chats here."}
            </p>
          )}
          {inbox.hasMore && (
            <button
              type="button"
              className="oc-more"
              disabled={inbox.loadingMore}
              onClick={inbox.loadMore}
            >
              {inbox.loadingMore ? "Loading…" : "Load more"}
            </button>
          )}
        </section>

        {inbox.selectedKey ? (
          <Thread
            // A fresh thread per chat, so nothing carries over from the last one.
            key={inbox.selectedKey}
            chatId={inbox.selectedKey}
            inbox={inbox}
            aiLabel={aiLabel}
            draft={drafts[inbox.selectedKey] ?? ""}
            setDraft={(key, text) => setDrafts((d) => ({ ...d, [key]: text }))}
            notice={notices[inbox.selectedKey] ?? null}
            setNotice={(key, notice) => setNotices((n) => ({ ...n, [key]: notice }))}
            renderContext={renderContext}
          />
        ) : (
          <section className="oc-thread oc-placeholder">
            <p className="oc-empty">Choose a chat to read and reply.</p>
          </section>
        )}
      </div>
    </div>
  )
}

interface Notice {
  text: string
  failed: boolean
}

function Row({
  chat,
  selected,
  unread,
  sourceLabel,
  now,
  checked,
  checkDisabled,
  onToggleCheck,
  onSelect,
}: {
  chat: InboxItem
  selected: boolean
  unread: boolean
  sourceLabel?: string
  now: number
  checked: boolean
  checkDisabled: boolean
  onToggleCheck: (on: boolean) => void
  onSelect: () => void
}) {
  const last = chat.lastMessage
  const prefix = last?.role === "agent" ? "Team: " : last?.role === "ai" ? "AI: " : ""
  const closable = chat.status !== "closed"
  return (
    <li className="oc-item">
      {closable ? (
        <label className="oc-check">
          <span className="oc-sr">Select {chat.visitor.name}</span>
          <input
            type="checkbox"
            checked={checked}
            disabled={checkDisabled}
            onChange={(e) => onToggleCheck(e.target.checked)}
            onClick={(e) => e.stopPropagation()}
          />
        </label>
      ) : (
        <span className="oc-check oc-check-spacer" aria-hidden="true" />
      )}
      <button
        type="button"
        className="oc-row"
        aria-current={selected ? "true" : undefined}
        data-unread={unread}
        onClick={onSelect}
      >
        <span className="oc-row-top">
          {closable && isOnline(chat.lastSeenAt, now) && (
            <span className="oc-online" role="img" aria-label="Reading now" />
          )}
          <span className="oc-name">{chat.visitor.name}</span>
          <time className="oc-time">{ago(activityOf(chat), now)}</time>
        </span>
        <span className="oc-preview">
          {last ? prefix + last.text : (chat.visitor.topic ?? "No messages yet")}
        </span>
        <span className="oc-tags">
          {unread && <span className="oc-tag oc-tag-new">New</span>}
          {chat.needsReply && <span className="oc-tag oc-tag-wait">Needs reply</span>}
          {chat.status === "ai" && <span className="oc-tag">AI</span>}
          {sourceLabel && <span className="oc-tag">{sourceLabel}</span>}
        </span>
      </button>
    </li>
  )
}

function Thread({
  chatId,
  inbox,
  aiLabel,
  draft,
  setDraft,
  notice,
  setNotice,
  renderContext,
}: {
  chatId: string
  inbox: InboxController
  aiLabel: string
  draft: string
  setDraft: (key: string, text: string) => void
  notice: Notice | null
  setNotice: (key: string, notice: Notice | null) => void
  renderContext?: InboxProps["renderContext"]
}) {
  const [closing, setClosing] = useState<"no" | "asking" | "working">("no")
  const [transcript, setTranscript] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const touch = useTouchScreen()
  /** Follow new messages unless the reader has scrolled up. */
  const followRef = useRef(true)
  const conversation = inbox.conversation
  const count = conversation?.messages.length ?? 0
  const sending = !!inbox.sending[chatId]

  useEffect(() => {
    const el = scrollRef.current
    if (el && followRef.current) el.scrollTop = el.scrollHeight
  }, [count])

  const back = (
    <button type="button" className="oc-link oc-back" onClick={() => inbox.select(null)}>
      ← Chats
    </button>
  )

  if (!conversation) {
    return (
      <section className="oc-thread">
        <header className="oc-head">{back}</header>
        {inbox.conversationError ? (
          <div className="oc-banner" role="alert">
            {inbox.conversationError}
          </div>
        ) : (
          <p className="oc-empty">Loading…</p>
        )}
      </section>
    )
  }

  const { chat, messages, replyEmail } = conversation
  const closed = chat.status === "closed"
  const online = isOnline(chat.lastSeenAt, inbox.now())

  async function send() {
    const text = draft.trim()
    if (!text || sending) return
    setNotice(chatId, null)
    followRef.current = true
    try {
      const warning = await inbox.reply(chatId, text)
      setDraft(chatId, "")
      if (warning) setNotice(chatId, { text: warning, failed: false })
    } catch (err) {
      // The draft is kept, to try again.
      setNotice(chatId, { text: (err as Error).message, failed: true })
    }
  }

  async function close() {
    setClosing("working")
    setNotice(chatId, null)
    try {
      await inbox.closeChat(chatId, transcript)
      setClosing("no")
    } catch (err) {
      setClosing("asking")
      setNotice(chatId, { text: `Couldn't close it. ${(err as Error).message}`, failed: true })
    }
  }

  return (
    <section className="oc-thread" aria-label={`Chat with ${chat.visitor.name}`}>
      <header className="oc-head">
        {back}
        <div className="oc-who">
          <strong className="oc-name">{chat.visitor.name}</strong>
          <a className="oc-email" href={mailto(chat.visitor.email)}>
            {chat.visitor.email}
          </a>
          <span className="oc-presence">
            {closed ? "Closed" : online ? "Reading now" : "Away"}
            {chat.visitor.topic ? ` · ${chat.visitor.topic}` : ""}
          </span>
        </div>
        {!closed && closing === "no" && (
          <button
            type="button"
            className="oc-button oc-danger"
            onClick={() => setClosing("asking")}
          >
            Close chat
          </button>
        )}
      </header>

      {!closed && closing !== "no" && (
        <div className="oc-confirm">
          <label>
            <input
              type="checkbox"
              checked={transcript}
              onChange={(e) => setTranscript(e.target.checked)}
            />{" "}
            Email the visitor a transcript
          </label>
          <span className="oc-confirm-actions">
            <button
              type="button"
              className="oc-link"
              // Too late to cancel once the request has gone.
              disabled={closing === "working"}
              onClick={() => setClosing("no")}
            >
              Cancel
            </button>
            <button
              type="button"
              className="oc-button oc-danger"
              disabled={closing === "working"}
              onClick={close}
            >
              {closing === "working" ? "Closing…" : "Close chat"}
            </button>
          </span>
        </div>
      )}

      <div className="oc-body">
        <div className="oc-conversation">
          <div
            ref={scrollRef}
            className="oc-messages"
            role="log"
            onScroll={(e) => {
              const el = e.currentTarget
              followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
            }}
          >
            {messages.map((m) => (
              <Message key={m.id} message={m} visitor={chat.visitor.name} aiLabel={aiLabel} />
            ))}
          </div>

          {inbox.conversationError && (
            <div className="oc-banner" role="alert">
              Not up to date. {inbox.conversationError}
            </div>
          )}
          {notice && (
            <div className="oc-banner" role={notice.failed ? "alert" : "status"}>
              {notice.text}
            </div>
          )}

          {closed ? (
            <div className="oc-closed">
              This chat is closed. <a href={mailto(chat.visitor.email)}>Email the visitor</a>
              {draft.trim() && <p className="oc-unsent">Not sent: {draft}</p>}
            </div>
          ) : (
            <form
              className="oc-composer"
              onSubmit={(e) => {
                e.preventDefault()
                void send()
              }}
            >
              {!online && (
                <p className="oc-hint">
                  {replyEmail
                    ? "The visitor isn't looking at the chat. If they don't open it, your reply will be emailed to them."
                    : "The visitor isn't looking at the chat. They'll see your reply if they open it."}
                </p>
              )}
              <div className="oc-compose-row">
                <textarea
                  className="oc-input"
                  aria-label="Reply"
                  placeholder={
                    touch ? "Write a reply" : "Write a reply. Enter sends, Shift+Enter for a new line."
                  }
                  rows={2}
                  value={draft}
                  readOnly={sending}
                  onChange={(e) => setDraft(chatId, e.target.value)}
                  onKeyDown={(e) => {
                    // On-screen keyboards have no Shift+Enter, so there Enter
                    // adds a line. Nor while a character is being composed.
                    if (touch || e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) {
                      return
                    }
                    e.preventDefault()
                    void send()
                  }}
                />
                <button
                  type="submit"
                  className="oc-button oc-primary"
                  disabled={sending || !draft.trim()}
                >
                  {sending ? "Sending…" : "Send"}
                </button>
              </div>
            </form>
          )}
        </div>
        {renderContext && <aside className="oc-context">{renderContext(chat)}</aside>}
      </div>
    </section>
  )
}

function Message({
  message,
  visitor,
  aiLabel,
}: {
  message: ChatMessage
  visitor: string
  aiLabel: string
}) {
  const { role, text, createdAt, authorName } = message
  if (role === "system") return <p className="oc-system">{text}</p>
  const who = role === "visitor" ? visitor : role === "ai" ? aiLabel : authorName || "Support"
  return (
    <div className="oc-message" data-role={role}>
      <span className="oc-meta">
        {who} · {clock(createdAt)}
      </span>
      {/* Plain text: whatever a visitor types is never treated as HTML. */}
      <div className="oc-bubble">{text}</div>
    </div>
  )
}

/** Whether the main pointer is a finger. */
function useTouchScreen(): boolean {
  const [touch, setTouch] = useState(false)
  useEffect(() => {
    const query = window.matchMedia("(pointer: coarse)")
    const update = () => setTouch(query.matches)
    update()
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  return touch
}

function mailto(email: string): string {
  // Encoded so an address can't add headers or a body to the link.
  return `mailto:${encodeURIComponent(email).replace(/%40/g, "@")}`
}

function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`
  return `${Math.floor(minutes / (24 * 60))}d`
}

function clock(at: number): string {
  const date = new Date(at)
  const today = date.toDateString() === new Date().toDateString()
  return date.toLocaleString(undefined, {
    ...(today ? {} : { day: "numeric", month: "short" }),
    hour: "numeric",
    minute: "2-digit",
  })
}

const DARK = `--oc-bg:#0f172a;--oc-panel:#111c33;--oc-text:#e2e8f0;--oc-muted:#94a3b8;--oc-border:#26344f;--oc-hover:#1b2945;--oc-bubble:#1e2b47;--oc-warn-bg:#42300c;--oc-warn-text:#fcd77f;color-scheme:dark;`

const STYLES = `
.oc-inbox{--oc-accent:#2563eb;--oc-accent-text:#fff;--oc-bg:#fff;--oc-panel:#f8fafc;--oc-text:#0f172a;--oc-muted:#64748b;--oc-border:#e2e8f0;--oc-hover:#eef2f7;--oc-bubble:#fff;--oc-warn-bg:#fef3c7;--oc-warn-text:#7c4a03;--oc-danger:#dc2626;--oc-danger-text:#fff;color-scheme:light;
  container-type:inline-size;flex:1 1 0%;width:100%;min-width:0;height:100%;min-height:360px;background:var(--oc-bg);color:var(--oc-text);font:14px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;text-align:left;}
.oc-inbox[data-theme="dark"]{${DARK}}
@media (prefers-color-scheme:dark){.oc-inbox[data-theme="auto"]{${DARK}}}
.oc-inbox *{box-sizing:border-box;}
.oc-layout{display:grid;grid-template-columns:minmax(300px,400px) minmax(0,1fr);grid-template-rows:minmax(0,1fr);height:100%;overflow:hidden;}
.oc-list,.oc-thread{display:flex;flex-direction:column;min-height:0;min-width:0;}
.oc-list{border-right:1px solid var(--oc-border);}
.oc-toolbar{padding:10px;border-bottom:1px solid var(--oc-border);display:flex;flex-direction:column;gap:8px;}
.oc-filters{display:flex;flex-wrap:wrap;gap:6px;}
.oc-tools{display:flex;flex-wrap:wrap;gap:12px;align-items:center;}
.oc-inbox button,.oc-inbox select,.oc-inbox textarea,.oc-inbox input{font:inherit;color:inherit;}
.oc-inbox button{cursor:pointer;}
.oc-inbox button:disabled{cursor:default;opacity:.55;}
.oc-inbox button:focus-visible,.oc-inbox a:focus-visible,.oc-inbox select:focus-visible,.oc-inbox textarea:focus-visible,.oc-inbox input:focus-visible{outline:2px solid var(--oc-accent);outline-offset:1px;}
.oc-chip{border:1px solid var(--oc-border);background:transparent;border-radius:999px;padding:4px 11px;font-size:13px;}
.oc-inbox .oc-chip[aria-pressed="true"]{background:var(--oc-accent);border-color:var(--oc-accent);color:var(--oc-accent-text);}
.oc-count{display:inline-block;margin-left:6px;min-width:18px;padding:0 5px;border-radius:999px;background:#dc2626;color:#fff;font-size:11px;font-weight:700;}
.oc-select{border:1px solid var(--oc-border);background:var(--oc-bg);border-radius:8px;padding:3px 6px;font-size:13px;}
.oc-search-wrap{display:block;}
.oc-search{width:100%;border:1px solid var(--oc-border);background:var(--oc-bg);border-radius:8px;padding:7px 10px;font-size:13px;}
.oc-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;}
.oc-inbox .oc-link{background:none;border:0;padding:2px 0;color:var(--oc-muted);text-decoration:underline;font-size:13px;}
.oc-bulkbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:8px 12px;border-bottom:1px solid var(--oc-border);background:var(--oc-panel);font-size:13px;}
.oc-bulk-all{display:flex;align-items:center;gap:8px;margin-right:auto;}
.oc-rows{list-style:none;margin:0;padding:0;overflow-y:auto;flex:0 1 auto;}
.oc-item{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:stretch;border-bottom:1px solid var(--oc-border);}
.oc-check{display:flex;align-items:center;padding:0 2px 0 10px;margin:0;}
.oc-check-spacer{width:18px;padding-left:10px;}
.oc-row{display:flex;flex-direction:column;gap:3px;width:100%;text-align:left;background:transparent;border:0;padding:10px 12px 10px 8px;}
.oc-item:hover,.oc-item:has(.oc-row[aria-current="true"]){background:var(--oc-hover);}
.oc-row[aria-current="true"]{box-shadow:inset 3px 0 0 var(--oc-accent);}
.oc-row-top{display:flex;align-items:center;gap:6px;}
.oc-row .oc-name{flex:1;font-weight:500;}
.oc-row[data-unread="true"] .oc-name,.oc-row[data-unread="true"] .oc-preview{font-weight:700;color:var(--oc-text);}
.oc-name,.oc-preview{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.oc-preview{color:var(--oc-muted);font-size:13px;}
.oc-time{color:var(--oc-muted);font-size:12px;}
.oc-online{width:8px;height:8px;border-radius:50%;background:#16a34a;flex:none;}
.oc-tags{display:flex;gap:5px;flex-wrap:wrap;}
.oc-tags:empty{display:none;}
.oc-tag{border:1px solid var(--oc-border);border-radius:6px;padding:0 6px;font-size:11px;color:var(--oc-muted);}
.oc-tag-new{border-color:var(--oc-accent);background:var(--oc-accent);color:var(--oc-accent-text);}
.oc-tag-wait{border-color:transparent;background:var(--oc-warn-bg);color:var(--oc-warn-text);}
.oc-empty{margin:0;padding:24px 16px;text-align:center;color:var(--oc-muted);}
.oc-placeholder{justify-content:center;background:var(--oc-panel);}
.oc-more{margin:10px;padding:7px;border:1px solid var(--oc-border);background:transparent;border-radius:8px;flex:none;}
.oc-banner{margin:8px 10px 0;padding:7px 10px;border-radius:8px;background:var(--oc-warn-bg);color:var(--oc-warn-text);font-size:13px;}
.oc-head{display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid var(--oc-border);}
.oc-inbox .oc-back{display:none;}
.oc-who{display:flex;flex-direction:column;flex:1;min-width:0;}
.oc-inbox a{color:var(--oc-accent);}
.oc-inbox[data-theme="dark"] a{color:#93c5fd;}
@media (prefers-color-scheme:dark){.oc-inbox[data-theme="auto"] a{color:#93c5fd;}}
.oc-email{font-size:13px;overflow-wrap:anywhere;}
.oc-presence{font-size:12px;color:var(--oc-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.oc-button{border:1px solid var(--oc-border);background:var(--oc-bg);border-radius:8px;padding:7px 12px;white-space:nowrap;}
.oc-inbox .oc-primary{background:var(--oc-accent);border-color:var(--oc-accent);color:var(--oc-accent-text);font-weight:600;}
.oc-inbox .oc-danger{background:var(--oc-danger);border-color:var(--oc-danger);color:var(--oc-danger-text);font-weight:600;}
.oc-confirm{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--oc-border);background:var(--oc-panel);}
.oc-confirm-actions{display:flex;gap:12px;align-items:center;}
.oc-body{display:flex;flex:1;min-height:0;}
.oc-conversation{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;}
.oc-messages{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:10px;background:var(--oc-panel);}
.oc-message{display:flex;flex-direction:column;align-items:flex-start;max-width:80%;}
.oc-message[data-role="agent"],.oc-message[data-role="ai"]{align-self:flex-end;align-items:flex-end;}
.oc-meta{font-size:11px;color:var(--oc-muted);margin:0 4px 2px;}
.oc-bubble{padding:8px 12px;border-radius:14px;border:1px solid var(--oc-border);background:var(--oc-bubble);white-space:pre-wrap;overflow-wrap:anywhere;}
.oc-message[data-role="agent"] .oc-bubble{background:var(--oc-accent);border-color:var(--oc-accent);color:var(--oc-accent-text);}
.oc-message[data-role="ai"] .oc-bubble{border-style:dashed;}
.oc-system{align-self:center;margin:0;font-size:12px;color:var(--oc-muted);text-align:center;}
.oc-composer{padding:10px;border-top:1px solid var(--oc-border);}
.oc-hint{margin:0 0 8px;font-size:12.5px;color:var(--oc-muted);}
.oc-compose-row{display:flex;gap:8px;align-items:flex-end;}
.oc-input{flex:1;min-width:0;resize:vertical;max-height:200px;padding:8px 10px;border:1px solid var(--oc-border);border-radius:10px;background:var(--oc-bg);}
.oc-closed{padding:14px;border-top:1px solid var(--oc-border);text-align:center;color:var(--oc-muted);}
.oc-unsent{white-space:pre-wrap;overflow-wrap:anywhere;text-align:left;}
.oc-context{width:260px;flex:none;border-left:1px solid var(--oc-border);padding:12px;overflow:auto;}
@container (max-width:980px){
  .oc-body{flex-direction:column;}
  .oc-context{order:-1;width:auto;max-height:28%;border-left:0;border-bottom:1px solid var(--oc-border);}
}
@container (max-width:640px){
  .oc-layout{grid-template-columns:minmax(0,1fr);}
  .oc-layout[data-selected="true"] .oc-list{display:none;}
  .oc-layout[data-selected="false"] .oc-thread{display:none;}
  .oc-list{border-right:0;}
  .oc-inbox .oc-back{display:inline;}
  .oc-head{flex-wrap:wrap;}
  .oc-context{max-height:20%;}
  .oc-message{max-width:90%;}
  .oc-inbox .oc-input,.oc-inbox .oc-search{font-size:16px;}
}
`
