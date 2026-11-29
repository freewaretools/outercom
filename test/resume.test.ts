import assert from "node:assert/strict"
import { test } from "node:test"
import { ChatEngine } from "../src/engine"
import { createChatRoutes, type ChatRouteOptions } from "../src/next"
import { InMemoryStorage } from "../src/storage"

const visitor = { name: "Ada", email: "ada@example.com" }

function app(options: ChatRouteOptions = {}) {
  const engine = new ChatEngine({ storage: new InMemoryStorage() })
  const routes = createChatRoutes(() => engine, options)
  const post = async (body: Record<string, unknown>) => {
    const res = await routes.chat.POST(
      new Request("http://x/api/chat", { method: "POST", body: JSON.stringify(body) })
    )
    return { status: res.status, data: (await res.json()) as Record<string, unknown> }
  }
  return { engine, post }
}

test("resume is refused unless the host identifies the visitor itself", async () => {
  const { post } = app({ resumeSession: async () => "anything" })
  assert.equal((await post({ action: "resume" })).status, 400)
})

test("resume is refused when signed out, without asking for a chat", async () => {
  let asked = false
  const { post } = app({
    resolveVisitor: async () => null,
    resumeSession: async () => {
      asked = true
      return "x"
    },
  })
  assert.equal((await post({ action: "resume" })).status, 401)
  assert.equal(asked, false)
})

test("resume returns the open chat the host recorded, until it closes", async () => {
  let owned: string | null = null
  const { engine, post } = app({
    resolveVisitor: async () => visitor,
    onSessionStarted: (id) => {
      owned = id
    },
    resumeSession: async () => owned,
  })
  assert.deepEqual((await post({ action: "resume" })).data, { sessionId: null })
  const started = (await post({ action: "start" })).data.sessionId
  assert.equal(owned, started)
  await engine.poll(owned!)
  const resumed = (await post({ action: "resume" })).data
  assert.equal(resumed.sessionId, started)
  assert.ok((resumed.seenAt as number) > 0)
  await engine.closeSession(owned!)
  assert.deepEqual((await post({ action: "resume" })).data, { sessionId: null })
})

test("a failing onSessionStarted still starts the chat", async (t) => {
  t.mock.method(console, "error", () => {})
  const { post } = app({
    onSessionStarted: () => {
      throw new Error("db down")
    },
  })
  const res = await post({ action: "start", visitor })
  assert.equal(res.status, 200)
  assert.ok(res.data.sessionId)
})

test("history adds the visitor's own messages; an ordinary poll leaves them out", async () => {
  const { engine, post } = app()
  const id = (await post({ action: "start", visitor })).data.sessionId as string
  await post({ action: "send", sessionId: id, text: "where is my order" })
  const roles = async (opts?: { history?: boolean }) =>
    (await engine.poll(id, 0, opts)).messages.map((m) => m.role)
  assert.ok(!(await roles()).includes("visitor"))
  assert.ok((await roles({ history: true })).includes("visitor"))
})

for (const [name, ownedIsNewer] of [
  ["keeps the chat the widget is on when it is the newer one", false],
  ["moves to the account's chat when that one is newer", true],
] as const) {
  test(`resume ${name}`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 })
    let owned = ""
    const { post } = app({ resolveVisitor: async () => visitor, resumeSession: async () => owned })
    const start = async () => (await post({ action: "start" })).data.sessionId as string
    const first = await start()
    t.mock.timers.setTime(2_000_000)
    const second = await start()
    owned = ownedIsNewer ? second : first
    const current = ownedIsNewer ? first : second
    const { data } = await post({ action: "resume", sessionId: current })
    assert.equal(data.sessionId, ownedIsNewer ? owned : current)
  })
}

test("resume replaces a current chat that is closed or unknown", async () => {
  let owned = ""
  const { engine, post } = app({
    resolveVisitor: async () => visitor,
    resumeSession: async () => owned,
  })
  const old = (await post({ action: "start" })).data.sessionId as string
  owned = (await post({ action: "start" })).data.sessionId as string
  await engine.closeSession(old)
  for (const sessionId of [old, "gone"]) {
    assert.equal((await post({ action: "resume", sessionId })).data.sessionId, owned)
  }
  owned = "gone"
  assert.deepEqual((await post({ action: "resume" })).data, { sessionId: null })
})
