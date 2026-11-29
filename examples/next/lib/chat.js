/**
 * Two in-memory chat engines with a few made-up chats. Everything is lost when
 * the server restarts: use a real storage adapter in your own app.
 */
import { ChatEngine, InMemoryStorage } from "@freewaretools/outercom"

/** A stand-in for a real model: asks for a person when the visitor does. */
const ai = {
  async reply(history) {
    const last = history.filter((m) => m.role === "visitor").at(-1)?.text ?? ""
    if (/person|human|someone/i.test(last)) {
      return { text: "", escalate: true, reason: "visitor asked for a person" }
    }
    return { text: "I'm the demo assistant. Ask for a person to hand this chat over.", escalate: false }
  },
}

function engine({ withEmail }) {
  return new ChatEngine({
    storage: new InMemoryStorage(),
    ai,
    ...(withEmail
      ? {
          sendReplyNotification: async (session, unseen) =>
            console.log(`[example] would email ${session.visitor.email}:`, unseen.map((m) => m.text)),
        }
      : {}),
  })
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 30))

async function seed({ website, shop }) {
  const start = async (target, name, topic) => {
    const email = `${name.split(" ")[0].toLowerCase()}@example.com`
    const { sessionId } = await target.startSession({ name, email, topic })
    await pause()
    return sessionId
  }

  const done = await start(website, "Priya Nair", "Do you ship to the South Island?")
  await website.agentReply(done, "Yes, usually within two days.", { authorName: "Sam" })
  await website.closeSession(done)

  await start(shop, "Tom Becker", "What are your opening hours?")
  await start(shop, "Mei Chen", "Can I speak to a person about my order?")
  await start(website, "Jordan Ellis", "I need someone to help with a refund <b>please</b>")
}

export function engines() {
  if (!globalThis.outercomExample) {
    const created = { website: engine({ withEmail: true }), shop: engine({ withEmail: false }) }
    globalThis.outercomExample = seed(created).then(() => created)
  }
  return globalThis.outercomExample
}
