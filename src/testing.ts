/**
 * Conformance check for a {@link ChatStorage} adapter. Run it from your test
 * suite against a **test** database; it writes rows and does not delete them.
 *
 *   import { checkChatStorage } from "@freewaretools/outercom/testing"
 *   test("chat storage", () => checkChatStorage(new PrismaChatStorage()))
 *
 * Rejects with the first thing that is wrong. No test framework needed. It makes
 * no assumption about whether the adapter keeps the engine's timestamps or sets
 * its own.
 */
import type { ChatStorage, SessionSummary } from "./storage"
import type { ChatMessage, ChatRole, ChatSession } from "./types"

export async function checkChatStorage(storage: ChatStorage): Promise<void> {
  const run = crypto.randomUUID().slice(0, 8)
  const email = `Check.${run}@example.com`
  const thread = String(Date.now())

  const make = async (n: number, threadId: string | null): Promise<ChatSession> => {
    await tick()
    const now = Date.now()
    const session: ChatSession = {
      id: crypto.randomUUID(),
      visitor: { name: `Check ${n}`, email, topic: "checking" },
      threadId,
      status: "ai",
      createdAt: now,
      updatedAt: now,
    }
    await storage.createSession(session)
    return session
  }
  const say = async (session: ChatSession, role: ChatRole, text: string): Promise<ChatMessage> => {
    await tick()
    const message: ChatMessage = {
      id: crypto.randomUUID(),
      sessionId: session.id,
      role,
      text,
      createdAt: Date.now(),
      ...(role === "agent" ? { authorName: "Agent" } : {}),
    }
    await storage.appendMessage(message)
    return message
  }

  const older = await make(1, thread)
  const newer = await make(2, thread)

  const read = await storage.getSession(older.id)
  check(read?.visitor.name === "Check 1", "getSession returns the created session")
  check(read?.visitor.topic === "checking", "getSession keeps the visitor topic")
  check(read?.threadId === thread && read?.status === "ai", "getSession keeps thread and status")
  check((await storage.getSession(crypto.randomUUID())) === null, "getSession: unknown id is null")
  check(
    (await storage.getSessionByThread(thread))?.id === newer.id,
    "getSessionByThread returns the newest session on the thread"
  )
  check(
    (await storage.getThreadByEmail(email.toLowerCase())) === thread,
    "getThreadByEmail ignores case"
  )
  if (storage.getThreadSessions) {
    const ids = (await storage.getThreadSessions(thread)).map((s) => s.id)
    check(
      ids.includes(older.id) && ids.includes(newer.id),
      "getThreadSessions returns every session on the thread"
    )
  }

  await say(older, "visitor", "first")
  const [afterFirst] = await storage.getMessages(older.id)
  await say(older, "agent", "second")
  const all = await storage.getMessages(older.id)
  check(all.map((m) => m.text).join() === "first,second", "getMessages is oldest first")
  check(all[1].authorName === "Agent", "appendMessage keeps authorName")
  const later = await storage.getMessages(older.id, { after: afterFirst.createdAt })
  check(later.map((m) => m.text).join() === "second", "getMessages honours `after` (exclusive)")
  const agents = await storage.getMessages(older.id, { roles: ["agent"] })
  check(agents.map((m) => m.text).join() === "second", "getMessages honours `roles`")

  await storage.updateSession(older.id, { status: "live", lastSeenAt: Date.now() - 60_000 })
  await storage.updateSession(newer.id, { lastSeenAt: Date.now() })
  const patched = await storage.getSession(older.id)
  check(patched?.status === "live", "updateSession changes status")
  check(patched?.visitor.name === "Check 1", "updateSession leaves other fields alone")
  const idle = (await storage.getSessionsIdleSince(Date.now() - 30_000)).map((s) => s.id)
  check(idle.includes(older.id), "getSessionsIdleSince includes an idle session")
  check(!idle.includes(newer.id), "getSessionsIdleSince excludes a recently seen session")
  await storage.updateSession(older.id, { status: "closed" })
  const stillIdle = (await storage.getSessionsIdleSince(Date.now() - 30_000)).map((s) => s.id)
  check(!stillIdle.includes(older.id), "getSessionsIdleSince excludes a closed session")
  await storage.updateSession(older.id, { status: "live" })

  if (!storage.listSessions) return

  // `older` has the latest message, so it sorts above `newer`.
  const quiet = await make(3, null)
  await say(older, "visitor", "third")
  const pages = async (status?: ChatSession["status"][]): Promise<SessionSummary[]> => {
    const found: SessionSummary[] = []
    const seen = new Set<string>()
    let cursor: string | undefined
    // Small pages, to exercise the cursor. Stops once ours have all appeared.
    for (let i = 0; i < 10_000; i++) {
      const page = await storage.listSessions!({ limit: 2, status, cursor })
      check(page.items.length <= 2, "listSessions honours `limit`")
      for (const item of page.items) {
        check(!seen.has(item.session.id), "listSessions never repeats a session across pages")
        seen.add(item.session.id)
        if (item.session.visitor.email === email) found.push(item)
      }
      cursor = page.nextCursor
      if (!cursor || found.length === 3) break
    }
    return found
  }

  const listed = await pages()
  check(
    listed.map((s) => s.session.id).join() === [older.id, quiet.id, newer.id].join(),
    "listSessions orders by latest message (or creation), newest first, across pages"
  )
  const top = listed[0]
  check(top.lastMessage?.text === "third", "listSessions returns the last message")
  check(
    top.lastVisitorAt !== undefined &&
      top.lastAgentAt !== undefined &&
      top.lastVisitorAt > top.lastAgentAt,
    "listSessions returns when the visitor and an agent last wrote"
  )
  check(listed[1].lastMessage === null, "listSessions: no messages means lastMessage null")
  const live = await pages(["live"])
  check(
    live.map((s) => s.session.id).join() === older.id,
    "listSessions filters by status"
  )
}

function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`ChatStorage check failed: ${what}`)
}

/** Keeps timestamps distinct, whoever assigns them. */
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5))
}
