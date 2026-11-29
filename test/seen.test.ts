import assert from "node:assert/strict"
import { test } from "node:test"
import { ChatEngine } from "../src/engine"
import { createChatRoutes } from "../src/next"
import { recordSounded, type InboxItem } from "../src/inbox-state"
import { InMemoryStorage } from "../src/storage"
import { FakeTransport } from "./helpers"

const visitor = { name: "Ada", email: "ada@example.com" }
const START = 1_000_000_000

for (const [query, emailed] of [
  ["&seen=0", 1], // chat shut or tab hidden: still unread
  ["&seen=1", 0], // on screen
  ["", 0], // a widget from before the flag
] as const) {
  test(`a reply fetched by a poll with "${query}" is emailed ${emailed} time(s)`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: START })
    let mails = 0
    const engine = new ChatEngine({
      storage: new InMemoryStorage(),
      sendReplyNotification: async () => {
        mails++
      },
    })
    const { sessionId } = await engine.startSession(visitor)
    await engine.poll(sessionId)
    t.mock.timers.setTime(START + 60_000)
    await engine.agentReply(sessionId, "here you go")
    t.mock.timers.setTime(START + 61_000)
    const res = await createChatRoutes(() => engine).poll.GET(
      new Request(`http://x/api/chat/poll?sessionId=${sessionId}${query}`)
    )
    assert.equal(res.status, 200)
    t.mock.timers.setTime(START + 20 * 60_000)
    await engine.flushUnseen(10 * 60_000)
    assert.equal(mails, emailed)
  })
}

test("a visitor polling with the panel shut keeps a shared topic open", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START })
  const transport = new FakeTransport()
  const engine = new ChatEngine({ storage: new InMemoryStorage(), transport })
  const waiting = await engine.startSession(visitor)
  const other = await engine.startSession(visitor)
  t.mock.timers.setTime(START + 20 * 60_000)
  await engine.poll(waiting.sessionId, 0, { seen: false })
  await engine.closeSession(other.sessionId)
  assert.deepEqual(transport.closed, [])
})

test("one sound per waiting chat, until the visitor writes again", () => {
  const chat = { source: "web", id: "1", createdAt: 10, lastVisitorAt: 20 } as InboxItem
  const first = recordSounded(null, [chat])
  assert.equal(first.fresh, true)
  assert.equal(recordSounded(first.record, [chat]).fresh, false)
  assert.equal(recordSounded(first.record, [{ ...chat, lastVisitorAt: 30 }]).fresh, true)
  assert.equal(recordSounded("not json", [chat]).fresh, true)
})
