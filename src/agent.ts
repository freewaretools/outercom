/**
 * The agent API: how staff (or an inbox on another host) read and answer chats.
 *
 * One endpoint, `POST` with a JSON body naming an `action`. Session ids travel
 * in the body, never the URL: whoever holds one can read and write that chat as
 * the visitor, and URLs end up in access logs.
 *
 *   { action: "list",  status?, limit?, cursor? }
 *     → { items: InboxChat[], nextCursor?, replyEmail }
 *   { action: "read",  sessionId }
 *     → { chat: InboxChatDetail, messages: ChatMessage[], replyEmail }
 *   { action: "reply", sessionId, text }
 *     → { message: ChatMessage, mirrored: boolean | null }
 *   { action: "close", sessionId, sendTranscript? }
 *     → { ok: true }
 *
 * Errors are `{ error }` with 400, 401, 404, 405, 409 (closed), 415,
 * 501 (the storage adapter can't list) or 500.
 */
import {
  ChatEngine,
  ChatListUnsupported,
  ChatSessionClosed,
  ChatSessionNotFound,
} from "./engine"
import type { SessionSummary } from "./storage"
import type { ChatMessage, ChatSession, ChatStatus, ChatVisitor } from "./types"

/** The signed-in staff member, as established by the host's `authorize`. */
export interface AgentIdentity {
  name?: string
  [key: string]: unknown
}

/** A chat as the inbox sees it (no transport ids or email bookkeeping). */
export interface InboxChatDetail {
  id: string
  visitor: ChatVisitor
  status: ChatStatus
  createdAt: number
  lastSeenAt?: number
}

export interface InboxChat extends InboxChatDetail {
  lastMessage: ChatMessage | null
  lastVisitorAt?: number
  lastAgentAt?: number
  needsReply: boolean
}

export type EngineResolver = () => ChatEngine | Promise<ChatEngine>

export interface AgentHandlerOptions {
  /**
   * Who is calling? Return null to refuse (401). Required: there is no
   * unauthenticated mode. For server-to-server use see {@link bearerAuth}.
   */
  authorize: (req: Request) => AgentIdentity | null | Promise<AgentIdentity | null>
  /** The name the visitor sees on a reply. Default: `identity.name`, else "Support". */
  agentName?: (identity: AgentIdentity) => string
  /**
   * Whether visitors who have left get replies by email. Default: whether the
   * engine has `sendReplyNotification`. Set it if the host emails them itself,
   * or has those emails switched off; a function is asked on each request. While
   * false, closing a chat doesn't email its unreceived replies either.
   */
  replyEmail?: ReplyEmail
  /** Longest reply accepted. Default 4000. */
  maxMessageLength?: number
}

export type ReplyEmail = boolean | (() => boolean | Promise<boolean>)

/** Header an inbox uses to tell a remote source who is replying. */
export const AGENT_NAME_HEADER = "x-outercom-agent"

const STATUSES: ChatStatus[] = ["ai", "live", "closed"]
export const STATUS_ERROR = "status must be a list of: " + STATUSES.join(", ")
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const DEFAULT_MAX_LEN = 4000
const MAX_NAME_LEN = 200

/**
 * Waiting on a person: handed to the team, and the visitor has written since the
 * last reply from a person. A chat the AI is handling is not waiting, including
 * one it picked back up after nobody answered an escalation.
 */
export function needsReply(s: SessionSummary): boolean {
  return (
    s.session.status === "live" &&
    s.lastVisitorAt !== undefined &&
    s.lastVisitorAt > (s.lastAgentAt ?? 0)
  )
}

/**
 * `authorize` for server-to-server calls: `Authorization: Bearer <secret>`.
 * Refuses everything when the secret is unset or blank. The caller is trusted to
 * name the staff member in the `x-outercom-agent` header.
 */
export function bearerAuth(
  secret: string | undefined
): (req: Request) => Promise<AgentIdentity | null> {
  return async (req) => {
    if (!secret?.trim()) return null
    const header = req.headers.get("authorization")
    if (!header?.startsWith("Bearer ")) return null
    if (!(await sameSecret(header.slice(7), secret.trim()))) return null
    const name = decodeName(req.headers.get(AGENT_NAME_HEADER))
    return name ? { name } : {}
  }
}

/** Build the agent API for one engine. */
export function createAgentHandler(
  getEngine: EngineResolver,
  options: AgentHandlerOptions
): (req: Request) => Promise<Response> {
  if (typeof options?.authorize !== "function") {
    throw new Error("createAgentHandler requires an authorize function")
  }
  return async (req) => {
    try {
      if (req.method !== "POST") return json({ error: "method not allowed" }, 405)
      // A host may use cookie auth here. Requiring JSON means another site can't
      // post to this without a CORS preflight.
      if (!isJson(req)) return json({ error: "content type must be application/json" }, 415)
      const identity = await options.authorize(req)
      if (!identity) return json({ error: "unauthorized" }, 401)
      const body = await readBody(req)
      if (!body) return json({ error: "a JSON object body is required" }, 400)
      const result = await runAgentAction(await getEngine(), body, {
        authorName: options.agentName?.(identity) ?? identity.name,
        replyEmail: options.replyEmail,
        maxMessageLength: options.maxMessageLength,
      })
      return json(result.data, result.status)
    } catch (err) {
      console.error("[chatkit] agent route error:", err)
      return json({ error: "internal error" }, 500)
    }
  }
}

export interface AgentActionContext {
  authorName?: string
  replyEmail?: ReplyEmail
  maxMessageLength?: number
}

export interface AgentActionResult {
  status: number
  data: Record<string, unknown>
}

/**
 * Perform one agent API action against an engine. The caller has already
 * authenticated the request.
 */
export async function runAgentAction(
  engine: ChatEngine,
  body: Record<string, unknown>,
  ctx: AgentActionContext = {}
): Promise<AgentActionResult> {
  const canEmail = async () =>
    typeof ctx.replyEmail === "function"
      ? await ctx.replyEmail()
      : (ctx.replyEmail ?? engine.hasReplyEmail)
  try {
    if (body.action === "list") {
      const status = parseStatus(body.status)
      if (status === null) return fail(400, STATUS_ERROR)
      const page = await engine.listSessions({
        limit: clampLimit(body.limit),
        ...(status ? { status } : {}),
        ...(typeof body.cursor === "string" && body.cursor ? { cursor: body.cursor } : {}),
      })
      return ok({
        items: page.items.map(toInboxChat),
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        replyEmail: await canEmail(),
      })
    }

    if (body.action !== "read" && body.action !== "reply" && body.action !== "close") {
      return fail(400, "unknown action")
    }
    const { sessionId } = body
    if (typeof sessionId !== "string" || !sessionId) return fail(400, "sessionId required")

    if (body.action === "read") {
      const { session, messages } = await engine.getConversation(sessionId)
      return ok({ chat: toDetail(session), messages, replyEmail: await canEmail() })
    }

    if (body.action === "reply") {
      const { text } = body
      if (typeof text !== "string" || !text.trim()) return fail(400, "text required")
      const max = ctx.maxMessageLength ?? DEFAULT_MAX_LEN
      // Refused rather than cut short: staff should know what was sent.
      if (text.trim().length > max) return fail(400, `text is longer than ${max} characters`)
      const authorName = ctx.authorName?.trim().slice(0, MAX_NAME_LEN) || "Support"
      const result = await engine.agentReply(sessionId, text, { authorName })
      return ok({ ...result })
    }

    const { sendTranscript = true } = body
    // It decides whether the visitor is emailed, so don't guess at "false" or 0.
    if (typeof sendTranscript !== "boolean") return fail(400, "sendTranscript must be a boolean")
    // closeSession ignores unknown ids, so check first to answer 404.
    await engine.getConversation(sessionId)
    await engine.closeSession(sessionId, {
      sendTranscript,
      emailUnseen: await canEmail(),
    })
    return ok({ ok: true })
  } catch (err) {
    if (err instanceof ChatSessionNotFound) return fail(404, "session not found")
    if (err instanceof ChatSessionClosed) return fail(409, "this chat is closed")
    if (err instanceof ChatListUnsupported) return fail(501, err.message)
    throw err
  }
}

export function isJson(req: Request): boolean {
  const type = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
  return type === "application/json"
}

/** Read a JSON object body, or null. */
export async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await req.json()
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  })
}

export function clampLimit(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : DEFAULT_LIMIT
  return Math.min(Math.max(n, 1), MAX_LIMIT)
}

/** undefined = no filter, null = invalid. */
export function parseStatus(raw: unknown): ChatStatus[] | undefined | null {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length === 0) return null
  return raw.every((s) => STATUSES.includes(s as ChatStatus)) ? (raw as ChatStatus[]) : null
}

function toDetail(s: ChatSession): InboxChatDetail {
  return {
    id: s.id,
    visitor: s.visitor,
    status: s.status,
    createdAt: s.createdAt,
    ...(s.lastSeenAt !== undefined ? { lastSeenAt: s.lastSeenAt } : {}),
  }
}

function toInboxChat(s: SessionSummary): InboxChat {
  return {
    ...toDetail(s.session),
    lastMessage: s.lastMessage,
    lastVisitorAt: s.lastVisitorAt,
    lastAgentAt: s.lastAgentAt,
    needsReply: needsReply(s),
  }
}

function ok(data: Record<string, unknown>): AgentActionResult {
  return { status: 200, data }
}

function fail(status: number, error: string): AgentActionResult {
  return { status, data: { error } }
}

function decodeName(raw: string | null): string | undefined {
  if (!raw) return undefined
  try {
    return decodeURIComponent(raw).trim().slice(0, MAX_NAME_LEN) || undefined
  } catch {
    return undefined
  }
}

/** Constant-time comparison of two secrets, by comparing their digests. */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const subtle = globalThis.crypto.subtle
  const encoder = new TextEncoder()
  const [x, y] = await Promise.all(
    [a, b].map(async (s) => new Uint8Array(await subtle.digest("SHA-256", encoder.encode(s))))
  )
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}
