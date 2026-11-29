/**
 * The server half of an agent inbox. The browser talks only to this, using the
 * host's own staff login; it answers from engines in this app and/or from other
 * apps' agent APIs, whose secrets never leave the server.
 *
 * Same actions as the agent API (see agent.ts), plus:
 *  - `read`, `reply` and `close` take a `source` id;
 *  - `list` merges every source. Items carry `source`, and `sources` reports
 *    which of them answered. `nextCursor` covers all of them. `limit` is per
 *    source, and only each page is sorted: re-sort when combining pages.
 */
import {
  AGENT_NAME_HEADER,
  clampLimit,
  isJson,
  json,
  parseStatus,
  readBody,
  runAgentAction,
  STATUS_ERROR,
  type AgentActionResult,
  type AgentIdentity,
  type EngineResolver,
  type InboxChat,
  type ReplyEmail,
} from "./agent"

interface BaseSource {
  /** Stable id, used in requests. */
  id: string
  /** Shown to staff when there is more than one source. */
  label: string
}

/** An engine running in this app. */
export interface LocalInboxSource extends BaseSource {
  engine: EngineResolver
  /** See `AgentHandlerOptions.replyEmail`. */
  replyEmail?: ReplyEmail
}

/** Another app's agent API, mounted with `createAgentHandler` + `bearerAuth`. */
export interface RemoteInboxSource extends BaseSource {
  url: string
  /** Unset or blank: the source is reported as unconfigured and never called. */
  secret: string | undefined
}

export type InboxSource = LocalInboxSource | RemoteInboxSource

export interface InboxSourceState {
  id: string
  label: string
  ok: boolean
  error?: string
  replyEmail?: boolean
}

export interface InboxHandlerOptions {
  /** The signed-in staff member, or null to refuse (401). Required. */
  authorize: (req: Request) => AgentIdentity | null | Promise<AgentIdentity | null>
  sources: InboxSource[]
  /** The name the visitor sees on a reply. Default: `identity.name`, else "Support". */
  agentName?: (identity: AgentIdentity) => string
  /**
   * Extra origins allowed to call the handler, e.g. "https://admin.example.com",
   * for a proxy that rewrites the Host header.
   */
  allowedOrigins?: string[]
  maxMessageLength?: number
  /** How long to wait for a remote source. Default 10 s. */
  timeoutMs?: number
  /** `fetch` override (tests, proxies). */
  fetch?: typeof fetch
}

const DEFAULT_TIMEOUT_MS = 10_000
/** Statuses from a source that describe the request, so staff should see them. */
const PASSED_THROUGH = new Set([400, 404, 409, 501])

export function createInboxHandler(
  options: InboxHandlerOptions
): (req: Request) => Promise<Response> {
  if (typeof options?.authorize !== "function") {
    throw new Error("createInboxHandler requires an authorize function")
  }
  const sources = new Map<string, InboxSource>()
  for (const source of options.sources) {
    if (!source.id || sources.has(source.id)) {
      throw new Error(`inbox source ids must be unique and non-empty: "${source.id}"`)
    }
    sources.set(source.id, source)
  }

  async function call(
    source: InboxSource,
    body: Record<string, unknown>,
    authorName: string | undefined
  ): Promise<AgentActionResult> {
    try {
      if ("engine" in source) {
        return await runAgentAction(await source.engine(), body, {
          authorName,
          replyEmail: source.replyEmail,
          maxMessageLength: options.maxMessageLength,
        })
      }
      return await callRemote(source, body, authorName, options)
    } catch (err) {
      console.error(`[chatkit] inbox source "${source.id}" failed:`, err)
      return { status: 502, data: { error: "source unavailable" } }
    }
  }

  async function list(body: Record<string, unknown>): Promise<Response> {
    let cursors: Map<string, string> | undefined
    if (body.cursor !== undefined) {
      const parsed = parseCursor(body.cursor)
      if (!parsed) return json({ error: "invalid cursor" }, 400)
      cursors = parsed
    }
    // Checked here, so a source answering 400 means that source has a problem.
    if (parseStatus(body.status) === null) return json({ error: STATUS_ERROR }, 400)
    // With a cursor, only the sources it names have more to give.
    const wanted = [...sources.values()].filter((s) => !cursors || cursors.has(s.id))
    const limit = clampLimit(body.limit)
    const results = await Promise.all(
      wanted.map(async (source) => {
        const cursor = cursors?.get(source.id)
        const result = await call(
          source,
          {
            action: "list",
            limit,
            ...(body.status !== undefined ? { status: body.status } : {}),
            ...(cursor ? { cursor } : {}),
          },
          undefined
        )
        return { source, cursor, result }
      })
    )
    const items: Array<InboxChat & { source: string }> = []
    const states: InboxSourceState[] = []
    const next: Record<string, string> = {}
    const retry: Record<string, string> = {}
    for (const { source, cursor, result } of results) {
      const data = result.data as {
        items?: InboxChat[]
        nextCursor?: string
        replyEmail?: boolean
        error?: string
      }
      if (result.status === 200 && Array.isArray(data.items)) {
        items.push(...data.items.map((chat) => ({ ...chat, source: source.id })))
        if (data.nextCursor) next[source.id] = data.nextCursor
        states.push({ id: source.id, label: source.label, ok: true, replyEmail: data.replyEmail })
      } else {
        // Keep its place so "load more" can retry it ("" = from the start).
        retry[source.id] = cursor ?? ""
        states.push({
          id: source.id,
          label: source.label,
          ok: false,
          error: data.error ?? "source unavailable",
        })
      }
    }
    // Retry only while a working source has more. Otherwise a source that never
    // recovers would keep `nextCursor` alive for ever; a refresh retries it.
    if (Object.keys(next).length) Object.assign(next, retry)
    const activity = (c: InboxChat) => c.lastMessage?.createdAt ?? c.createdAt
    items.sort((a, b) => activity(b) - activity(a))
    return json({
      items,
      sources: states,
      ...(Object.keys(next).length ? { nextCursor: JSON.stringify(next) } : {}),
    })
  }

  return async (req) => {
    try {
      if (req.method !== "POST") return json({ error: "method not allowed" }, 405)
      // Cookie auth, so refuse anything another site could make the browser send.
      if (!isJson(req)) {
        return json({ error: "content type must be application/json" }, 415)
      }
      if (!sameOrigin(req, options.allowedOrigins)) {
        return json({ error: "cross-origin request refused" }, 403)
      }
      const identity = await options.authorize(req)
      if (!identity) return json({ error: "unauthorized" }, 401)
      const body = await readBody(req)
      if (!body) return json({ error: "a JSON object body is required" }, 400)

      if (body.action === "list") return await list(body)

      const source = typeof body.source === "string" ? sources.get(body.source) : undefined
      if (!source) return json({ error: "unknown source" }, 404)
      const { source: _source, ...forward } = body
      const result = await call(source, forward, options.agentName?.(identity) ?? identity.name)
      return json(result.data, result.status)
    } catch (err) {
      console.error("[chatkit] inbox route error:", err)
      return json({ error: "internal error" }, 500)
    }
  }
}

async function callRemote(
  source: RemoteInboxSource,
  body: Record<string, unknown>,
  authorName: string | undefined,
  options: InboxHandlerOptions
): Promise<AgentActionResult> {
  const secret = source.secret?.trim()
  if (!secret || !source.url) return { status: 502, data: { error: "source is not configured" } }
  const res = await (options.fetch ?? fetch)(source.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${secret}`,
      ...(authorName ? { [AGENT_NAME_HEADER]: encodeURIComponent(authorName) } : {}),
    },
    body: JSON.stringify(body),
    // A redirect would carry the request somewhere the host didn't name.
    redirect: "error",
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  })
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (res.ok && data) return { status: 200, data }
  if (PASSED_THROUGH.has(res.status) && data) return { status: res.status, data }
  // A 401 from a source must not read as "you are signed out" to the browser.
  const error =
    res.status === 401 ? "source rejected the secret" : `source returned ${res.status}`
  return { status: 502, data: { error } }
}

function sameOrigin(req: Request, allowed: string[] = []): boolean {
  const origin = req.headers.get("origin")
  if (origin && allowed.includes(origin)) return true
  const site = req.headers.get("sec-fetch-site")
  if (site) return site === "same-origin" || site === "none"
  // Older browsers: compare Origin with the host the request was sent to. No
  // Origin at all means it isn't a cross-site browser request.
  if (!origin) return true
  const host =
    req.headers.get("x-forwarded-host")?.split(",")[0].trim() ??
    req.headers.get("host") ??
    new URL(req.url).host
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function parseCursor(raw: unknown): Map<string, string> | null {
  if (typeof raw !== "string") return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
    const entries = Object.entries(parsed)
    if (!entries.every(([, v]) => typeof v === "string")) return null
    return new Map(entries as Array<[string, string]>)
  } catch {
    return null
  }
}
