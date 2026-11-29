import assert from "node:assert/strict"
import { test } from "node:test"
import { ChatEngine } from "../src/engine"
import { createChatRoutes } from "../src/next"
import { InMemoryStorage } from "../src/storage"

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
