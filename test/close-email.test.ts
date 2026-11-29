import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { bearerAuth, createAgentHandler } from "../src/agent"
import { ChatEngine, type ChatEngineOptions } from "../src/engine"
import { InMemoryStorage } from "../src/storage"
import { renderReplyNotification } from "../src/transcript"
import type { ChatMessage, ChatSession } from "../src/types"

const visitor = { name: "Ada", email: "ada@example.com" }
const START = 1_000_000_000

/** A live chat whose visitor was last seen at START; a reply follows a minute later. */
async function repliedAfterLeaving(t: TestContext, opts: Partial<ChatEngineOptions> = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: START })
  const mails: string[][] = []
  const engine = new ChatEngine({
    storage: new InMemoryStorage(),
    sendReplyNotification: async (_s, replies) => {
      mails.push(replies.map((m) => m.text))
    },
    ...opts,
  })
  const { sessionId } = await engine.startSession(visitor)
  await engine.poll(sessionId)
  t.mock.timers.setTime(START + 60_000)
  await engine.agentReply(sessionId, "here you go")
  t.mock.timers.setTime(START + 61_000)
  return { engine, sessionId, mails }
}

test("closing without a transcript emails the replies a departed visitor missed", async (t) => {
  const { engine, sessionId, mails } = await repliedAfterLeaving(t)
  await engine.closeSession(sessionId, { sendTranscript: false })
  await engine.closeSession(sessionId, { sendTranscript: false })
  assert.deepEqual(mails, [["here you go"]])
  assert.ok((await engine.getConversation(sessionId)).session.notifiedAt)
})

test("no extra reply email when the transcript went", async (t) => {
  const { engine, sessionId, mails } = await repliedAfterLeaving(t, {
    sendTranscript: async () => {},
  })
  await engine.closeSession(sessionId)
  assert.deepEqual(mails, [])
})

test("a transcript that fails still gets the replies emailed", async (t) => {
  t.mock.method(console, "error", () => {})
  const { engine, sessionId, mails } = await repliedAfterLeaving(t, {
    sendTranscript: async () => {
      throw new Error("mailer")
    },
  })
  await engine.closeSession(sessionId)
  assert.equal(mails.length, 1)
})

test("nothing is emailed when the visitor is there, has fetched it, or emails are off", async (t) => {
  const { engine, sessionId, mails } = await repliedAfterLeaving(t)
  await engine.closeSession(sessionId, { sendTranscript: false, emailUnseen: false })

  const second = await engine.startSession(visitor)
  await engine.agentReply(second.sessionId, "seen")
  t.mock.timers.setTime(START + 90_000)
  await engine.poll(second.sessionId)
  t.mock.timers.setTime(START + 200_000)
  await engine.closeSession(second.sessionId, { sendTranscript: false })

  const third = await engine.startSession(visitor)
  await engine.poll(third.sessionId)
  await engine.agentReply(third.sessionId, "still here")
  await engine.closeSession(third.sessionId, { sendTranscript: false })
  assert.deepEqual(mails, [])
  assert.ok(sessionId)
})

test("the agent API follows a replyEmail function, in what it says and sends", async (t) => {
  const { engine, sessionId, mails } = await repliedAfterLeaving(t)
  let on = false
  const handler = createAgentHandler(() => engine, {
    authorize: bearerAuth("s"),
    replyEmail: async () => on,
  })
  const call = async (body: Record<string, unknown>) =>
    (
      await handler(
        new Request("http://x", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer s" },
          body: JSON.stringify(body),
        })
      )
    ).json()

  assert.equal((await call({ action: "list" })).replyEmail, false)
  assert.equal((await call({ action: "read", sessionId })).replyEmail, false)
  on = true
  assert.equal((await call({ action: "list" })).replyEmail, true)
  on = false
  await call({ action: "close", sessionId, sendTranscript: false })
  assert.deepEqual(mails, [])
})

test("reply emails keep line breaks and don't offer to continue a closed chat", () => {
  const session = { visitor, status: "closed" } as ChatSession
  const reply = [{ role: "agent", text: "1. <a>\n2. b" }] as ChatMessage[]
  const mail = renderReplyNotification(session, reply, { replyUrl: "https://example.com" })
  assert.match(mail.html, /1\. &lt;a&gt;<br \/>2\. b/)
  assert.match(mail.html, /Start a new chat/)
  assert.doesNotMatch(mail.html, /continue the conversation/)
})
