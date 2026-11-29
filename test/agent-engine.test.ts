import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { ChatEngine, ChatSessionClosed, type ChatEngineOptions } from "../src/engine.ts"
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

/** A transport whose sends hang until released. */
class StalledTransport extends FakeTransport {
  stall = false
  private waiting: Array<() => void> = []
  override async sendMessage(threadId: string, text: string) {
    if (this.stall) await new Promise<void>((resolve) => this.waiting.push(resolve))
    return super.sendMessage(threadId, text)
  }
  release() {
    this.stall = false
    this.waiting.splice(0).forEach((resolve) => resolve())
  }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

test("the AI stays quiet when a person replies while the visitor's message is relayed", async () => {
  const transport = new StalledTransport()
  const engine = new ChatEngine({ storage: new InMemoryStorage(), transport, ai: new FakeAI() })
  const { sessionId } = await engine.startSession(visitor)
  await flush()
  transport.stall = true
  const pending = engine.handleVisitorMessage(sessionId, "hello")
  await flush()
  transport.stall = false
  await engine.agentReply(sessionId, "I've got this")
  transport.release()

  assert.deepEqual((await pending).newMessages, [])
})

test("agentReply answers without waiting on a stalled transport", async (t) => {
  const transport = new StalledTransport()
  const engine = new ChatEngine({ storage: new InMemoryStorage(), transport })
  const { sessionId } = await engine.startSession(visitor)
  await flush()
  transport.stall = true
  t.mock.timers.enable({ apis: ["setTimeout"] })

  const pending = engine.agentReply(sessionId, "hello")
  await settle()
  t.mock.timers.tick(5_000)

  assert.equal((await pending).mirrored, false)
  transport.release()
})

test("a thread reply to a closed chat leaves it closed and says so", async () => {
  const transport = new FakeTransport()
  const engine = new ChatEngine({ storage: new InMemoryStorage(), transport })
  const { sessionId } = await engine.startSession(visitor)
  await flush()
  await engine.closeSession(sessionId)
  transport.parseUpdate = () => ({ threadId: "1", text: "one more thing" })

  assert.equal(await engine.handleWebhookUpdate({}), true)
  assert.equal((await engine.getConversation(sessionId)).session.status, "closed")
  assert.match(transport.sent.at(-1)!.text, /This chat is closed/)
})

const HOUR = 60 * 60_000

/** A closed chat that a person had answered, `ago` ms in the past. */
async function closedChat(t: TestContext, ago: number, opts: Partial<ChatEngineOptions> = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000_000 })
  const transport = new FakeTransport()
  const ai = new FakeAI()
  const engine = new ChatEngine({ storage: new InMemoryStorage(), transport, ai, ...opts })
  const { sessionId } = await engine.startSession(visitor)
  await settle()
  await engine.closeSession(sessionId)
  t.mock.timers.setTime(1_000_000_000 + ago)
  return { engine, transport, ai, sessionId }
}

test("a late visitor message is kept and relayed, but the chat stays closed", async (t) => {
  const { engine, transport, sessionId } = await closedChat(t, 1)
  const result = await engine.handleVisitorMessage(sessionId, "one more thing")

  assert.equal(result.session.status, "closed")
  assert.deepEqual(result.newMessages, [])
  assert.equal((await engine.getConversation(sessionId)).messages.at(-1)?.text, "one more thing")
  assert.match(transport.sent.at(-1)!.text, /one more thing/)
})

test("a slow mailer doesn't hold the webhook, and the send is still recorded", async (t) => {
  let finish!: () => void
  const { engine, transport, sessionId } = await closedChat(t, 1, {
    sendReplyNotification: () => new Promise<void>((resolve) => (finish = resolve)),
  })
  t.mock.timers.reset()
  t.mock.timers.enable({ apis: ["setTimeout"] })
  transport.parseUpdate = () => ({ threadId: "1", text: "following up" })

  const pending = engine.handleWebhookUpdate({})
  await settle()
  t.mock.timers.tick(5_000)
  await pending
  assert.match(transport.sent.at(-1)!.text, /isn't confirmed/)

  finish()
  await settle()
  assert.ok((await engine.getConversation(sessionId)).session.notifiedAt)
})

for (const [mailer, expected] of [
  [true, /will be emailed to them/],
  [false, /won't reach them/],
] as const) {
  test(`the visitor-left notice is accurate ${mailer ? "with" : "without"} a mailer`, async () => {
    const transport = new FakeTransport()
    const engine = new ChatEngine({
      storage: new InMemoryStorage(),
      transport,
      ...(mailer ? { sendReplyNotification: async () => {} } : {}),
    })
    const { sessionId } = await engine.startSession(visitor)
    await flush()
    await engine.abandonSession(sessionId)
    assert.match(transport.sent.at(-1)!.text, expected)
  })
}

for (const [name, fails, expected] of [
  ["is emailed", false, /was emailed to ada@example.com/],
  ["says so when the email fails", true, /may not see that reply/],
] as const) {
  test(`a thread reply to a closed chat ${name}`, async (t) => {
    t.mock.method(console, "error", () => {})
    const mails: Array<{ status: string; texts: string[] }> = []
    const { engine, transport, sessionId } = await closedChat(t, 30 * 24 * HOUR, {
      sendReplyNotification: async (session, unseen) => {
        if (fails) throw new Error("mailer down")
        mails.push({ status: session.status, texts: unseen.map((m) => m.text) })
      },
    })
    transport.parseUpdate = () => ({ threadId: "1", text: "following up" })
    await engine.handleWebhookUpdate({})

    assert.deepEqual(mails, fails ? [] : [{ status: "closed", texts: ["following up"] }])
    const { notifiedAt } = (await engine.getConversation(sessionId)).session
    assert.equal(notifiedAt !== undefined, !fails)
    assert.equal((await engine.getConversation(sessionId)).session.status, "closed")
    assert.match(transport.sent.at(-1)!.text, expected)
  })
}

test("a chat closed while an agent reply is saved stays closed", async () => {
  class ClosesOnAppend extends InMemoryStorage {
    override async appendMessage(m: Parameters<InMemoryStorage["appendMessage"]>[0]) {
      await super.appendMessage(m)
      if (m.role === "agent") await this.updateSession(m.sessionId, { status: "closed" })
    }
  }
  const engine = new ChatEngine({ storage: new ClosesOnAppend() })
  const { sessionId } = await engine.startSession(visitor)
  await engine.agentReply(sessionId, "too late")
  assert.equal((await engine.getConversation(sessionId)).session.status, "closed")
})

test("the conformance check rejects an idle query that returns closed chats", async () => {
  class KeepsClosed extends InMemoryStorage {
    private ids: string[] = []
    override async createSession(s: Parameters<InMemoryStorage["createSession"]>[0]) {
      this.ids.push(s.id)
      await super.createSession(s)
    }
    override async getSessionsIdleSince(beforeTs: number) {
      const all = await Promise.all(this.ids.map((id) => this.getSession(id)))
      return all.flatMap((s) => (s && (s.lastSeenAt ?? s.createdAt) < beforeTs ? [s] : []))
    }
  }
  await assert.rejects(checkChatStorage(new KeepsClosed()), /excludes a closed session/)
})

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
