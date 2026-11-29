import { test } from "node:test"
import assert from "node:assert/strict"
import { ChatEngine, ChatSessionClosed } from "../src/engine.ts"
import { InMemoryStorage } from "../src/storage.ts"
import { checkChatStorage } from "../src/testing.ts"
import type { AIProvider, AIReply, ChatEvent } from "../src/types.ts"
import { FakeTransport, FakeAI, flush } from "./helpers.ts"

const visitor = { name: "Ada", email: "ada@example.com" }

test("InMemoryStorage passes the conformance check", async () => {
  await checkChatStorage(new InMemoryStorage())
})

test("the conformance check passes an adapter that sets its own timestamps", async () => {
  class OwnClock extends InMemoryStorage {
    override async appendMessage(m: Parameters<InMemoryStorage["appendMessage"]>[0]) {
      await super.appendMessage({ ...m, createdAt: Date.now() })
    }
  }
  await checkChatStorage(new OwnClock())
})

test("the conformance check rejects a broken adapter", async () => {
  class IgnoresStatus extends InMemoryStorage {
    override async listSessions(o: Parameters<InMemoryStorage["listSessions"]>[0]) {
      return super.listSessions({ ...o, status: undefined })
    }
  }
  await assert.rejects(checkChatStorage(new IgnoresStatus()), /filters by status/)
})

test("agentReply takes the chat over and copies it to the thread", async () => {
  const transport = new FakeTransport()
  const engine = new ChatEngine({ storage: new InMemoryStorage(), transport, ai: new FakeAI() })
  const { sessionId } = await engine.startSession(visitor)
  await flush()

  const result = await engine.agentReply(sessionId, "  hi <there>  ", { authorName: "Sam & Co" })

  assert.equal(result.mirrored, true)
  assert.equal(result.message.role, "agent")
  assert.equal(result.message.text, "hi <there>")
  const { session } = await engine.getConversation(sessionId)
  assert.equal(session.status, "live")
  assert.equal(
    transport.sent.at(-1)?.text,
    "\u{1F4BB} <b>Sam &amp; Co (web):</b> hi &lt;there&gt;"
  )
})

test("agentReply is delivered even when the transport copy fails", async () => {
  const transport = new FakeTransport()
  const engine = new ChatEngine({ storage: new InMemoryStorage(), transport })
  const { sessionId } = await engine.startSession(visitor)
  await flush()
  transport.sendMessage = async () => ({ ok: false })

  const result = await engine.agentReply(sessionId, "hello")

  assert.equal(result.mirrored, false)
  assert.equal((await engine.poll(sessionId)).messages.at(-1)?.text, "hello")
})

test("agentReply refuses a closed chat", async () => {
  const engine = new ChatEngine({ storage: new InMemoryStorage() })
  const { sessionId } = await engine.startSession(visitor)
  await engine.closeSession(sessionId)
  await assert.rejects(engine.agentReply(sessionId, "late"), ChatSessionClosed)
})

test("works with no transport", async () => {
  const engine = new ChatEngine({ storage: new InMemoryStorage() })
  const { sessionId } = await engine.startSession({ ...visitor, topic: "help" })
  await flush()
  await engine.handleVisitorMessage(sessionId, "anyone?")
  const result = await engine.agentReply(sessionId, "yes")

  assert.equal(result.mirrored, null)
  assert.equal(await engine.handleWebhookUpdate({}), false)
  const { session, messages } = await engine.getConversation(sessionId)
  assert.equal(session.threadId, null)
  assert.deepEqual(messages.map((m) => m.text), ["help", "anyone?", "yes"])
  await engine.closeSession(sessionId)
})

test("reading a conversation does not mark the visitor as seen", async () => {
  const engine = new ChatEngine({ storage: new InMemoryStorage() })
  const { sessionId } = await engine.startSession(visitor)
  await engine.getConversation(sessionId)
  assert.equal((await engine.getConversation(sessionId)).session.lastSeenAt, undefined)
})

test("closeSession can skip the transcript", async () => {
  let sent = 0
  const engine = new ChatEngine({
    storage: new InMemoryStorage(),
    sendTranscript: async () => void sent++,
  })
  const a = await engine.startSession(visitor)
  const b = await engine.startSession(visitor)
  await engine.closeSession(a.sessionId, { sendTranscript: false })
  assert.equal(sent, 0)
  await engine.closeSession(b.sessionId)
  assert.equal(sent, 1)
})

test("onEvent reports the life of a chat, and a throwing hook is harmless", async (t) => {
  t.mock.method(console, "error", () => {})
  const events: ChatEvent["type"][] = []
  const engine = new ChatEngine({
    storage: new InMemoryStorage(),
    ai: new FakeAI({ text: "", escalate: true, reason: "billing" }),
    onEvent: (e) => {
      events.push(e.type)
      throw new Error("mailer down")
    },
  })
  const { sessionId } = await engine.startSession(visitor)
  await engine.handleVisitorMessage(sessionId, "refund please")
  await engine.agentReply(sessionId, "on it")
  await engine.closeSession(sessionId)
  await engine.closeSession(sessionId)
  await flush()

  assert.deepEqual(events, [
    "chat_started",
    "visitor_message",
    "escalated",
    "agent_reply",
    "closed",
  ])
})

/** An AI that answers only when told to. */
class HeldAI implements AIProvider {
  private release!: (reply: AIReply) => void
  private fail!: (err: Error) => void
  reply(): Promise<AIReply> {
    return new Promise((resolve, reject) => {
      this.release = resolve
      this.fail = reject
    })
  }
  answer(reply: AIReply) {
    this.release(reply)
  }
  crash() {
    this.fail(new Error("model down"))
  }
}

for (const [name, finish] of [
  ["reply", (ai: HeldAI) => ai.answer({ text: "robot", escalate: false })],
  ["escalation", (ai: HeldAI) => ai.answer({ text: "", escalate: true })],
  ["failure", (ai: HeldAI) => ai.crash()],
] as const) {
  test(`an AI ${name} that lands after a person replied is dropped`, async (t) => {
    t.mock.method(console, "error", () => {})
    const ai = new HeldAI()
    const engine = new ChatEngine({ storage: new InMemoryStorage(), ai })
    const { sessionId } = await engine.startSession(visitor)
    const pending = engine.handleVisitorMessage(sessionId, "hello")
    await flush()
    await engine.agentReply(sessionId, "I've got this")
    finish(ai)
    const { newMessages } = await pending

    assert.deepEqual(newMessages, [])
    const { messages } = await engine.getConversation(sessionId)
    assert.deepEqual(messages.map((m) => m.role), ["visitor", "agent"])
  })
}

test("an AI failure after the chat closed does not reopen it", async (t) => {
  t.mock.method(console, "error", () => {})
  const ai = new HeldAI()
  const engine = new ChatEngine({ storage: new InMemoryStorage(), ai })
  const { sessionId } = await engine.startSession(visitor)
  const pending = engine.handleVisitorMessage(sessionId, "hello")
  await flush()
  await engine.closeSession(sessionId)
  ai.crash()
  await pending
  assert.equal((await engine.getConversation(sessionId)).session.status, "closed")
})
