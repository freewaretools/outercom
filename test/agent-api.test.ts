import { test } from "node:test"
import assert from "node:assert/strict"
import { bearerAuth, createAgentHandler } from "../src/agent.ts"
import { createInboxHandler, type InboxHandlerOptions } from "../src/inbox-handler.ts"
import { ChatEngine } from "../src/engine.ts"
import { InMemoryStorage, type ChatStorage } from "../src/storage.ts"
import { flush } from "./helpers.ts"

const visitor = { name: "Ada", email: "ada@example.com" }
const SECRET = "s3cret-value"

async function chat(engine: ChatEngine, topic: string) {
  const { sessionId } = await engine.startSession({ ...visitor, topic })
  await flush()
  await new Promise((r) => setTimeout(r, 3))
  return sessionId
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://admin.example.com/api/inbox", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

async function call(handler: (r: Request) => Promise<Response>, req: Request) {
  const res = await handler(req)
  // eslint-disable-next-line
  return { status: res.status, data: (await res.json()) as any }
}

const bearer = { authorization: `Bearer ${SECRET}` }

function agentFor(engine: ChatEngine, secret: string | undefined = SECRET) {
  return createAgentHandler(() => engine, { authorize: bearerAuth(secret) })
}

const newEngine = () => new ChatEngine({ storage: new InMemoryStorage() })

test("agent API refuses without the secret, and when none is configured", async () => {
  const engine = newEngine()
  const body = { action: "list" }
  assert.equal((await agentFor(engine)(post(body))).status, 401)
  assert.equal((await agentFor(engine)(post(body, { authorization: "Bearer nope" }))).status, 401)
  assert.equal((await agentFor(engine)(post(body, { authorization: SECRET }))).status, 401)
  for (const unset of [undefined, "", "   "]) {
    const handler = createAgentHandler(() => engine, { authorize: bearerAuth(unset) })
    for (const header of ["Bearer ", "Bearer undefined", "Bearer    "]) {
      assert.equal((await handler(post(body, { authorization: header }))).status, 401)
    }
  }
})

test("handlers cannot be built without authorize", () => {
  assert.throws(() => createAgentHandler(newEngine, {} as never), /authorize/)
  assert.throws(() => createInboxHandler({ sources: [] } as never), /authorize/)
})

test("agent API lists, reads, replies and closes", async () => {
  const engine = newEngine()
  const id = await chat(engine, "help")
  const handler = agentFor(engine)

  const listed = await call(handler, post({ action: "list" }, bearer))
  assert.equal(listed.status, 200)
  assert.equal(listed.data.items[0].id, id)
  assert.equal(listed.data.items[0].needsReply, true)
  assert.equal(listed.data.replyEmail, false)
  assert.equal("threadId" in listed.data.items[0], false)

  await new Promise((r) => setTimeout(r, 3))
  const replied = await call(
    handler,
    post({ action: "reply", sessionId: id, text: "hi" }, {
      ...bearer,
      "x-outercom-agent": encodeURIComponent("Zoë"),
    })
  )
  assert.equal(replied.status, 200)
  assert.equal(replied.data.message.authorName, "Zoë")
  assert.equal(replied.data.mirrored, null)

  const read = await call(handler, post({ action: "read", sessionId: id }, bearer))
  assert.equal(read.data.messages.length, 2)
  assert.equal(read.data.chat.status, "live")
  assert.equal(
    (await call(handler, post({ action: "list" }, bearer))).data.items[0].needsReply,
    false
  )

  assert.equal((await call(handler, post({ action: "close", sessionId: id }, bearer))).status, 200)
  const late = await call(handler, post({ action: "reply", sessionId: id, text: "x" }, bearer))
  assert.equal(late.status, 409)
})

test("agent API rejects bad input", async () => {
  const engine = newEngine()
  const id = await chat(engine, "help")
  const handler = agentFor(engine)
  const status = async (body: unknown) => (await handler(post(body, bearer))).status

  assert.equal(await status("not json"), 400)
  assert.equal(await status([1]), 400)
  assert.equal(await status({ action: "delete", sessionId: id }), 400)
  assert.equal(await status({ action: "read" }), 400)
  assert.equal(await status({ action: "read", sessionId: "nope" }), 404)
  assert.equal(await status({ action: "close", sessionId: "nope" }), 404)
  assert.equal(await status({ action: "reply", sessionId: id, text: "  " }), 400)
  assert.equal(await status({ action: "reply", sessionId: id, text: "x".repeat(4001) }), 400)
  assert.equal(await status({ action: "list", status: ["open"] }), 400)
  for (const sendTranscript of ["false", 0, null]) {
    assert.equal(await status({ action: "close", sessionId: id, sendTranscript }), 400)
  }
  assert.equal((await engine.getConversation(id)).session.status, "live")
  assert.equal((await handler(new Request("https://x.example/a", { headers: bearer }))).status, 405)
  for (const type of ["text/plain", "application/jsonp"]) {
    const res = await handler(post({ action: "list" }, { ...bearer, "content-type": type }))
    assert.equal(res.status, 415)
  }
})

test("an adapter without listSessions answers 501", async () => {
  const storage: ChatStorage = new InMemoryStorage()
  storage.listSessions = undefined
  const handler = agentFor(new ChatEngine({ storage }))
  assert.equal((await handler(post({ action: "list" }, bearer))).status, 501)
})

/** An inbox with one local source and one remote one served by a real agent handler. */
async function twoSources(extra: Partial<InboxHandlerOptions> = {}) {
  const local = newEngine()
  const remote = newEngine()
  const ids = {
    a: await chat(local, "one"),
    b: await chat(remote, "two"),
    c: await chat(local, "three"),
  }
  const remoteHandler = agentFor(remote)
  const handler = createInboxHandler({
    authorize: () => ({ name: "Sam" }),
    sources: [
      { id: "site", label: "Website", engine: () => local },
      { id: "app", label: "App", url: "http://app:3000/api/agent", secret: SECRET },
    ],
    fetch: (url, init) => remoteHandler(new Request(url as string, init)),
    ...extra,
  })
  return { handler, local, remote, ids }
}

test("inbox merges sources, newest first, and pages through them", async () => {
  const { handler, ids } = await twoSources()
  const all = await call(handler, post({ action: "list" }))
  assert.deepEqual(
    all.data.items.map((i: { id: string; source: string }) => [i.id, i.source]),
    [[ids.c, "site"], [ids.b, "app"], [ids.a, "site"]]
  )
  assert.deepEqual(all.data.sources.map((s: { ok: boolean }) => s.ok), [true, true])
  assert.equal(all.data.nextCursor, undefined)

  const first = await call(handler, post({ action: "list", limit: 1 }))
  assert.equal(first.data.items.length, 2)
  const second = await call(
    handler,
    post({ action: "list", limit: 1, cursor: first.data.nextCursor })
  )
  assert.deepEqual(second.data.items.map((i: { id: string }) => i.id), [ids.a])
  assert.equal(second.data.nextCursor, undefined)
  assert.equal((await handler(post({ action: "list", cursor: "junk" }))).status, 400)
  assert.equal((await handler(post({ action: "list", status: "live" }))).status, 400)
})

test("inbox replies through the chosen source under the host's agent name", async () => {
  const { handler, remote, local, ids } = await twoSources({ agentName: () => "The team" })
  for (const [source, sessionId, engine] of [
    ["app", ids.b, remote],
    ["site", ids.a, local],
  ] as const) {
    const res = await call(handler, post({ action: "reply", source, sessionId, text: "hi" }))
    assert.equal(res.status, 200)
    const { messages } = await engine.getConversation(sessionId)
    assert.equal(messages.at(-1)?.authorName, "The team")
  }
  const wrong = await call(
    handler,
    post({ action: "read", source: "site", sessionId: ids.b })
  )
  assert.equal(wrong.status, 404)
  assert.equal((await handler(post({ action: "read", sessionId: ids.a }))).status, 404)
})

test("one source being down leaves the others usable", async (t) => {
  t.mock.method(console, "error", () => {})
  const { handler } = await twoSources({
    fetch: async () => {
      throw new Error("ECONNREFUSED")
    },
  })
  const res = await call(handler, post({ action: "list" }))
  assert.equal(res.status, 200)
  assert.equal(res.data.items.length, 2)
  assert.deepEqual(res.data.sources[1], {
    id: "app",
    label: "App",
    ok: false,
    error: "source unavailable",
  })
})

test("one source answering 400 does not fail the whole list", async () => {
  const { handler } = await twoSources({
    fetch: async () => new Response('{"error":"unknown action"}', { status: 400 }),
  })
  const res = await call(handler, post({ action: "list" }))
  assert.equal(res.status, 200)
  assert.equal(res.data.items.length, 2)
  assert.equal(res.data.sources[1].error, "unknown action")
})

test("a source down on the first page is retried by the next one", async (t) => {
  t.mock.method(console, "error", () => {})
  const remote = newEngine()
  const id = await chat(remote, "later")
  const remoteHandler = agentFor(remote)
  let down = true
  const { handler } = await twoSources({
    fetch: async (url, init) => {
      if (down) throw new Error("timeout")
      return remoteHandler(new Request(url as string, init))
    },
  })
  const first = await call(handler, post({ action: "list", limit: 1 }))
  down = false
  const second = await call(
    handler,
    post({ action: "list", limit: 1, cursor: first.data.nextCursor })
  )
  assert.ok(second.data.items.some((i: { id: string }) => i.id === id))
})

test("load more ends even when a source never recovers", async (t) => {
  t.mock.method(console, "error", () => {})
  const { handler } = await twoSources({
    fetch: async () => new Response('{"error":"no listing"}', { status: 501 }),
  })
  let cursor: string | undefined
  let pages = 0
  do {
    const res = await call(handler, post({ action: "list", limit: 1, cursor }))
    cursor = res.data.nextCursor
    pages++
  } while (cursor && pages < 10)
  assert.equal(pages, 2)
})

test("a source rejecting the secret is not reported as the user being signed out", async () => {
  const { handler, ids } = await twoSources({
    fetch: async () => new Response('{"error":"unauthorized"}', { status: 401 }),
  })
  const res = await call(handler, post({ action: "read", source: "app", sessionId: ids.b }))
  assert.equal(res.status, 502)
  assert.equal(res.data.error, "source rejected the secret")
})

test("a source with no secret is never called", async () => {
  let called = false
  const { handler } = await twoSources({
    sources: [{ id: "app", label: "App", url: "http://app/agent", secret: "" }],
    fetch: async () => {
      called = true
      return new Response("{}")
    },
  })
  const res = await call(handler, post({ action: "list" }))
  assert.equal(res.data.sources[0].error, "source is not configured")
  assert.equal(called, false)
})

test("remote calls carry the secret and refuse redirects", async () => {
  let init: RequestInit | undefined
  const { handler } = await twoSources({
    fetch: async (_url, i) => {
      init = i
      return new Response('{"items":[]}')
    },
  })
  await handler(post({ action: "list" }))
  assert.equal(init?.redirect, "error")
  assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${SECRET}`)
})

test("inbox requires a login, JSON and the same origin", async () => {
  const signedOut = createInboxHandler({ authorize: () => null, sources: [] })
  assert.equal((await signedOut(post({ action: "list" }))).status, 401)

  const { handler } = await twoSources({ allowedOrigins: ["https://other.example.com"] })
  const status = async (headers: Record<string, string>) =>
    (await handler(post({ action: "list" }, headers))).status

  assert.equal(await status({ "content-type": "text/plain" }), 415)
  assert.equal(await status({ "sec-fetch-site": "cross-site" }), 403)
  assert.equal(await status({ "sec-fetch-site": "same-site" }), 403)
  assert.equal(await status({ "sec-fetch-site": "same-origin" }), 200)
  assert.equal(await status({ origin: "https://evil.example" }), 403)
  assert.equal(await status({ origin: "null" }), 403)
  assert.equal(await status({ origin: "https://admin.example.com" }), 200)
  assert.equal(
    await status({ origin: "https://public.example", "x-forwarded-host": "public.example" }),
    200
  )
  assert.equal(
    await status({ origin: "https://other.example.com", "sec-fetch-site": "cross-site" }),
    200
  )
})

test("duplicate source ids are refused", () => {
  const source = { id: "a", label: "A", engine: newEngine }
  assert.throws(
    () => createInboxHandler({ authorize: () => ({}), sources: [source, source] }),
    /unique/
  )
})
