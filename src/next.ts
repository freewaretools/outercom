/**
 * Next.js App Router adapter. Wire these into `route.ts` files:
 *
 *   // src/app/api/chat/route.ts
 *   import { routes } from "@/lib/chat/config"
 *   export const runtime = "nodejs"
 *   export const POST = routes.chat.POST
 *
 * Uses only the Web `Request`/`Response` APIs, so it isn't tied to Next beyond
 * the file convention.
 */
import { createAgentHandler, type AgentHandlerOptions } from "./agent"
import { ChatEngine, ChatSessionNotFound } from "./engine"
import { createInboxHandler, type InboxHandlerOptions } from "./inbox-handler"
import type { ChatVisitor } from "./types"

type EngineResolver = () => ChatEngine | Promise<ChatEngine>

export interface ChatRouteOptions {
  /** Shared secret to verify inbound transport webhooks. */
  webhookSecret?: string
  /** Header that carries the secret. Defaults to Telegram's. */
  webhookSecretHeader?: string
  /** Max length of a single visitor message. */
  maxMessageLength?: number
  /**
   * Derive the visitor server-side (e.g. from the auth session). When set, the
   * `start` action uses this identity and IGNORES any client-sent name/email —
   * use it for authenticated apps so identity can't be spoofed. Return null to
   * reject the request (401). A client-sent `topic` is still honoured.
   */
  resolveVisitor?: (req: Request) => Promise<{ name: string; email: string } | null>
  /**
   * The id of the signed-in visitor's own open chat, or null, so any of their
   * devices can pick it up (`<ChatWidget resume />`). A session id gives access
   * to the chat: answer only from the request's authenticated identity, and only
   * with a chat that account started. Needs `resolveVisitor`.
   */
  resumeSession?: (req: Request) => Promise<string | null>
  /** A chat was started: e.g. record which account owns it, for `resumeSession`. */
  onSessionStarted?: (sessionId: string, req: Request) => void | Promise<void>
}

const DEFAULT_SECRET_HEADER = "x-telegram-bot-api-secret-token"
const DEFAULT_MAX_LEN = 4000

export function createChatRoutes(
  getEngine: EngineResolver,
  options: ChatRouteOptions = {}
) {
  return {
    /** POST /api/chat — { action: "start" | "send", ... } */
    chat: { POST: (req: Request) => handleChat(getEngine, req, options) },
    /** GET /api/chat/poll?sessionId=..&after=.. */
    poll: { GET: (req: Request) => handlePoll(getEngine, req) },
    /** POST /api/chat/telegram — inbound transport webhook */
    webhook: { POST: (req: Request) => handleWebhook(getEngine, req, options) },
  }
}

/**
 * The agent API for this app's engine, e.g. at `app/api/chat/agent/route.ts`:
 *
 *   export const { POST } = createAgentRoutes(getEngine, {
 *     authorize: bearerAuth(process.env.CHAT_AGENT_SECRET),
 *   })
 */
export function createAgentRoutes(getEngine: EngineResolver, options: AgentHandlerOptions) {
  return { POST: createAgentHandler(getEngine, options) }
}

/**
 * The inbox backend, e.g. at `app/api/inbox/route.ts`:
 *
 *   export const { POST } = createInboxRoutes({ authorize: staffFromCookie, sources })
 */
export function createInboxRoutes(options: InboxHandlerOptions) {
  return { POST: createInboxHandler(options) }
}

async function handleChat(
  getEngine: EngineResolver,
  req: Request,
  options: ChatRouteOptions
): Promise<Response> {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ error: "invalid JSON" }, 400)
  }

  const action = (body as { action?: string })?.action
  const engine = await getEngine()
  const maxLen = options.maxMessageLength ?? DEFAULT_MAX_LEN

  try {
    if (action === "start") {
      let visitor = normalizeVisitor((body as { visitor?: unknown }).visitor, maxLen)
      // Server-trusted identity wins over anything the client sent.
      if (options.resolveVisitor) {
        const resolved = await options.resolveVisitor(req)
        if (!resolved) return json({ error: "unauthorized" }, 401)
        visitor = {
          name: resolved.name,
          email: resolved.email,
          topic: visitor?.topic,
        }
      }
      if (!visitor) return json({ error: "name and a valid email are required" }, 400)
      const { sessionId } = await engine.startSession(visitor)
      try {
        await options.onSessionStarted?.(sessionId, req)
      } catch (err) {
        // The chat exists and works; only the host's bookkeeping failed.
        console.error("[chatkit] onSessionStarted failed:", err)
      }
      return json({ sessionId })
    }

    if (action === "resume") {
      // Never on a client's say-so: both come from the host's own sign-in.
      if (!options.resolveVisitor || !options.resumeSession) {
        return json({ error: "unknown action" }, 400)
      }
      if (!(await options.resolveVisitor(req))) return json({ error: "unauthorized" }, 401)
      const ownedId = await options.resumeSession(req)
      const owned = ownedId ? await openChat(engine, ownedId) : null
      if (!owned) return json({ sessionId: null })
      // The widget keeps the chat it is on unless the account's one is newer:
      // the host may not have recorded it.
      const { sessionId: currentId } = body as { sessionId?: unknown }
      let chosen = owned
      if (typeof currentId === "string" && currentId && currentId !== owned.sessionId) {
        const current = await openChat(engine, currentId)
        if (current && current.activeAt >= owned.activeAt) chosen = current
      }
      // `seenAt`: replies after this haven't been on any of their screens.
      return json({ sessionId: chosen.sessionId, seenAt: chosen.seenAt })
    }

    if (action === "send") {
      const { sessionId, text } = body as { sessionId?: unknown; text?: unknown }
      if (typeof sessionId !== "string" || !sessionId) {
        return json({ error: "sessionId required" }, 400)
      }
      if (typeof text !== "string" || !text.trim()) {
        return json({ error: "text required" }, 400)
      }
      const result = await engine.handleVisitorMessage(sessionId, text.slice(0, maxLen))
      return json({ status: result.session.status, messages: result.newMessages })
    }

    if (action === "email") {
      const { sessionId } = body as { sessionId?: unknown }
      if (typeof sessionId !== "string" || !sessionId) {
        return json({ error: "sessionId required" }, 400)
      }
      const ok = await engine.emailTranscript(sessionId)
      return json({ ok })
    }

    if (action === "end") {
      const { sessionId } = body as { sessionId?: unknown }
      if (typeof sessionId !== "string" || !sessionId) {
        return json({ error: "sessionId required" }, 400)
      }
      await engine.abandonSession(sessionId)
      return json({ ok: true })
    }

    return json({ error: "unknown action" }, 400)
  } catch (err) {
    if (err instanceof ChatSessionNotFound) return json({ error: "session not found" }, 404)
    console.error("[chatkit] chat route error:", err)
    return json({ error: "internal error" }, 500)
  }
}

/** A chat that exists and isn't closed, with when it was last written in. */
async function openChat(engine: ChatEngine, sessionId: string) {
  try {
    const { session, messages } = await engine.getConversation(sessionId)
    if (session.status === "closed") return null
    const activeAt = messages.reduce((at, m) => Math.max(at, m.createdAt), session.createdAt)
    return { sessionId, activeAt, seenAt: session.lastSeenAt ?? 0 }
  } catch (err) {
    if (err instanceof ChatSessionNotFound) return null
    throw err
  }
}

async function handlePoll(getEngine: EngineResolver, req: Request): Promise<Response> {
  const url = new URL(req.url)
  const sessionId = url.searchParams.get("sessionId")
  const after = Number(url.searchParams.get("after") ?? "0") || 0
  if (!sessionId) return json({ error: "sessionId required" }, 400)

  try {
    const engine = await getEngine()
    // Widgets before 0.11 send nothing: their polls count as seen, as before.
    const seen = url.searchParams.get("seen") !== "0"
    const history = url.searchParams.get("history") === "1"
    const result = await engine.poll(sessionId, after, { seen, history })
    return json(result)
  } catch (err) {
    if (err instanceof ChatSessionNotFound) return json({ error: "session not found" }, 404)
    console.error("[chatkit] poll route error:", err)
    return json({ error: "internal error" }, 500)
  }
}

async function handleWebhook(
  getEngine: EngineResolver,
  req: Request,
  options: ChatRouteOptions
): Promise<Response> {
  if (options.webhookSecret) {
    const header = options.webhookSecretHeader ?? DEFAULT_SECRET_HEADER
    if (req.headers.get(header) !== options.webhookSecret) {
      return json({ ok: false }, 401)
    }
  }

  let update: unknown
  try {
    update = await req.json()
  } catch {
    // Always 200 so the transport doesn't retry a malformed delivery forever.
    return json({ ok: true })
  }

  try {
    const engine = await getEngine()
    await engine.handleWebhookUpdate(update)
  } catch (err) {
    console.error("[chatkit] webhook route error:", err)
  }
  return json({ ok: true })
}

function normalizeVisitor(input: unknown, maxLen: number): ChatVisitor | null {
  if (!input || typeof input !== "object") return null
  const { name, email, topic } = input as Record<string, unknown>
  if (typeof name !== "string" || !name.trim()) return null
  if (typeof email !== "string" || !isEmail(email)) return null
  return {
    name: name.trim().slice(0, 200),
    email: email.trim().slice(0, 320),
    topic: typeof topic === "string" && topic.trim() ? topic.trim().slice(0, maxLen) : undefined,
  }
}

function isEmail(s: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.trim())
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}
