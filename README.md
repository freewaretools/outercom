# @freewaretools/outercom

A small, self-hosted **live-chat widget that hands off to the messenger your team already uses**. Telegram in v1 (a forum **topic per customer**), with an optional **Claude or local-LLM** first-line that answers common questions and escalates to a human when it can't.

No SaaS, no per-seat fees — you own the data and the code.

> **Status:** in production. Portable by design — the package has **no host-app imports** and **no brand baked in** (the brand name, AI label, knowledge base, and theming are all injected by the host); persistence, transport, and AI are pluggable interfaces. Open-source under the MIT license.

## Install

From npm:

```bash
npm i @freewaretools/outercom
```

Or straight from GitHub (git-URL install — `dist/` is committed, so no build step):

```bash
npm i github:freewaretools/outercom#v0.4.0
```

Peer deps (install whichever you use): `react` (for the widget), `@anthropic-ai/sdk` (only if you use the Claude provider — it's lazy-loaded, so local-LLM / human-only setups don't need it).

Entry points: `@freewaretools/outercom` (core), `@freewaretools/outercom/react` (widget), `@freewaretools/outercom/next` (App Router route factories).

## How it works

```
Visitor ──► ChatWidget ──► /api/chat ──► ChatEngine ──┬─► AIProvider (Claude / local, first-line)
   ▲                                                  └─► ChatTransport (Telegram topic)
   │                                                            │
   └──────────── /api/chat/poll ◄── ChatStorage ◄── /api/chat/telegram (agent reply webhook)
```

1. The widget collects **name + email** (+ optional question) before any messaging.
2. On start, the engine reuses (or opens) a **forum topic per customer** named `Name · email` and posts the details.
3. The AI answers first-line from your knowledge base; if it can't, it **escalates** (pings the topic, tells the visitor a human is coming).
4. An agent replies **inside the topic** → the webhook maps `message_thread_id` → session → the visitor sees it on the next poll. The AI goes quiet once a human joins.

## Architecture (the seams)

| Piece | Interface | Ships | Swap for… |
|---|---|---|---|
| Persistence | `ChatStorage` | `InMemoryStorage` (dev only) | a Postgres/Prisma adapter (the host provides one) |
| Handoff (optional) | `ChatTransport` | `TelegramTransport` | `SlackTransport`, `DiscordTransport`, email… |
| First-line AI | `AIProvider` | `AnthropicProvider` (Claude Haiku 4.5) · `LocalProvider` (any OpenAI-compatible server) | any LLM, or omit for human-only |

Thread ids are **opaque strings**, so a transport's native id fits as-is (Telegram `message_thread_id`, Slack `thread_ts`, …).

## Quick start (Next.js App Router)

```ts
// build the engine once (host app supplies storage + secrets)
import { ChatEngine, TelegramTransport, AnthropicProvider, renderTranscript } from "@freewaretools/outercom"
import { createChatRoutes } from "@freewaretools/outercom/next"
import { PrismaChatStorage } from "@/lib/chat/prisma-storage"
import { sendEmail } from "@/lib/email"

const engine = new ChatEngine({
  storage: new PrismaChatStorage(),
  transport: new TelegramTransport({ botToken: TOKEN, chatId: GROUP_ID }),
  ai: new AnthropicProvider({ apiKey: KEY, knowledgeBase: KB, brand: "Acme" }),
  topicName: (v) => `${v.name} · ${v.email}`,
  sendTranscript: async (session, messages) => {
    const { subject, html, text } = renderTranscript(session, messages, { brand: "Acme" })
    await sendEmail({ to: session.visitor.email, subject, html, text })
  },
})

export const routes = createChatRoutes(() => engine, { webhookSecret: SECRET })
```

```ts
// src/app/api/chat/route.ts
import { routes } from "@/lib/chat/config"
export const runtime = "nodejs"
export const POST = routes.chat.POST
```

…and likewise `app/api/chat/poll/route.ts` → `routes.poll.GET`, `app/api/chat/telegram/route.ts` → `routes.webhook.POST`.

```tsx
// mount the widget — self-gates via a runtime config route so on/off isn't baked into a build
import { ChatWidget } from "@freewaretools/outercom/react"
<ChatWidget configUrl="/api/chat/config" title="Live Chat" accentColor="#0f172a" />
```

### Making sure replies are noticed

`<ChatWidget openOnReply />` opens the panel when a person replies, including a
reply that arrived while the page was closed, and counts replies not yet on
screen in the tab title. A reply counts as seen once the panel is open in a
visible tab in the focused window; until then `flushUnseen` can still email it,
so someone reading it on a second screen without clicking may get the email too.

### Signed-in visitors on several devices

A widget remembers its chat per browser. For signed-in visitors, `<ChatWidget
resume />` also asks the server for their open chat. Give `createChatRoutes`
`resolveVisitor`, `onSessionStarted` (record which account started the chat) and
`resumeSession` (return that account's open chat id). A chat id gives access to
the chat, so match on your account id, never on an email address a client could
have typed.

## Features

- **Topic-per-customer** — reused (and reopened) by email, so one thread per person, not a pile of duplicates. **Self-healing**: if someone deletes the topic, the next message recreates it and carries on, instead of relaying into the void.
- **AI first-line** — Claude (`AnthropicProvider`, default Haiku 4.5) or any OpenAI-compatible local model (`LocalProvider`: Ollama / LM Studio / llama.cpp / vLLM). Same persona + `{reply, escalate, reason}` contract, defensive JSON parsing with plain-text fallback.
- **No dead ends** — an escalation that no agent answers within `aiResumeAfterMs` (default 10 min) falls back to the AI, so a visitor is never left in silence. Never fires once a human has replied.
- **Agent names** — the replying staff member's name is shown on their bubbles.
- **Transcript email** — auto-sent on close, plus an "Email me a copy" button (`renderTranscript` + a host `sendTranscript` hook).
- **Agent API**: list, read, reply to and close chats over HTTP; Telegram optional.
- **Notification sounds** — soft Web-Audio "boop" on incoming replies, with mute toggle + unread dot on the launcher.
- **Closed chats**: they stay closed. A staff reply in the topic leaves it closed and is emailed through `sendReplyNotification`, which should throw if the email isn't sent.
- **Reset/abandon** — visitor reset posts a notice into the topic and closes it, so agents don't reply into a dead chat.

## Answering without Telegram: the inbox

Staff can also read and answer chats over HTTP. `transport` is optional, so a
project can use this instead of Telegram or alongside it. (With both, a web
reply is copied into the Telegram topic.) There are three parts: the inbox screen,
the inbox backend it talks to, and, for several sites, an agent API on each.
To see it all working, run [`examples/next`](examples/next).

First add `listSessions` to your storage adapter (no schema change), and check it
against a test database:

```ts
import { checkChatStorage } from "@freewaretools/outercom/testing"
await checkChatStorage(new PrismaChatStorage())
```

**One site**: the inbox backend sits beside the engine and uses your staff login:

```ts
// app/api/inbox/route.ts
import { createInboxRoutes } from "@freewaretools/outercom/next"

export const { POST } = createInboxRoutes({
  authorize: async () => {
    const user = await getStaffUser() // your login; null = refused
    return user ? { name: user.name } : null
  },
  sources: [{ id: "site", label: "Website", engine: getEngine }],
})
```

**Several sites**: each site exposes the agent API with a shared secret, and one
app lists them. Secrets stay on the server.

```ts
// on each site: app/api/chat/agent/route.ts
import { bearerAuth } from "@freewaretools/outercom"
import { createAgentRoutes } from "@freewaretools/outercom/next"

export const { POST } = createAgentRoutes(getEngine, {
  authorize: bearerAuth(process.env.CHAT_AGENT_SECRET),
})

// on the inbox host
sources: [{ id: "shop", label: "Shop", url: "http://shop:3000/api/chat/agent", secret: process.env.SHOP_AGENT_SECRET }]
```

If only the inbox host needs to reach `/api/chat/agent`, block it at your public
proxy as well.

### The inbox screen

```tsx
// app/inbox/page.tsx: behind your staff login
"use client"
import { Inbox } from "@freewaretools/outercom/inbox"

export default function InboxPage() {
  return (
    <div style={{ height: "100dvh" }}>
      <Inbox apiBase="/api/inbox" renderContext={(chat) => <Customer email={chat.visitor.email} />} />
    </div>
  )
}
```

It fills its parent, so give the parent a height. It shows chats that need a
reply, are open, are with the AI, or are closed; searches by name, email or
message; lets you tick several open chats and close them together; replies
(Enter sends and Shift+Enter adds a line; on touch screens Enter adds a line
and the button sends); and closes a single chat, with a transcript only if
ticked. Closed chats are read only.

| Prop | Default | |
|---|---|---|
| `apiBase` | `"/api/inbox"` | The inbox backend's URL. |
| `theme` | `"auto"` | `"auto"`, `"light"` or `"dark"`. |
| `accentColor` | blue | Or set `--oc-*` CSS variables on `.oc-inbox`. |
| `aiLabel` | `"Assistant"` | Name on the AI's messages. |
| `renderContext` | none | Your own details about the visitor, beside the chat. |
| `titleCount` | `true` | Prefix the page title with the number waiting. |
| `pollIntervalMs` | `5000` | While the tab is visible. |
| `hiddenPollIntervalMs` | `30000` | While it is hidden. |
| `storageKey` | `"outercom:inbox"` | Prefix for read state and mute in localStorage. |

A sound plays when a chat starts waiting for a person, or a waiting one gets a
new message, once the page has been clicked or typed in. Browser notifications are offered while the tab is open.
Unread marks are kept per browser, not shared between staff. The waiting count
covers the open chats that have been loaded (the newest 50 per source, plus any
fetched with "Load more"). Every loaded page is read again on each refresh.

For your own markup, `useInbox()` from the same entry gives the data and actions.

To alert staff on other pages too, call `useInboxAlerts()` somewhere that is
always mounted, such as a sidebar. It returns the number of chats waiting and,
while `alert` is true, plays the sound, counts in the tab title and shows
desktop notifications in a hidden tab (once permission has been given from the
inbox screen). It checks every 15 s by default.

```tsx
const waiting = useInboxAlerts({ alert: pathname !== "/inbox", onOpen: () => router.push("/inbox") })
```

### HTTP contract

`POST` with a JSON body and `Content-Type: application/json`. Session ids go in the body, never the URL: a session id
lets its holder act as the visitor, so don't log it.

| Body | Response |
|---|---|
| `{ action: "list", status?, limit?, cursor? }` | `{ items, nextCursor?, replyEmail }` |
| `{ action: "read", sessionId }` | `{ chat, messages, replyEmail }` |
| `{ action: "reply", sessionId, text }` | `{ message, mirrored }` |
| `{ action: "close", sessionId, sendTranscript? }` | `{ ok: true }` |

Closing without a transcript emails any staff replies a departed visitor never
received, unless `replyEmail` is false. `replyEmail` can be a function if your
reply emails can be switched off while the app runs.

The inbox backend takes the same actions, plus a `source` id on `read`, `reply`
and `close`. Its `list` returns `{ items, sources, nextCursor? }`: each item has
a `source`, and a source that is down is reported in `sources` without failing
the rest. `limit` applies to each source, so a merged page can hold more items
than that. Each page is sorted newest first, but a later page can hold newer chats
than an earlier one: re-sort the combined list. `status` is a list drawn from
`ai`, `live`, `closed`. Non-Next hosts
can use `createAgentHandler` and `createInboxHandler`, which take a `Request`
and return a `Response`.

`createAgentHandler` is meant for server-to-server use. If a browser calls your
staff routes with cookies, use `createInboxHandler`, which also checks the origin.

An inbox that sends cookies must be served from the same origin. If your proxy
rewrites the `Host` header, set `allowedOrigins`.

## AI: cloud or local

```ts
// Cloud — Claude Haiku 4.5 (cheapest tier)
new AnthropicProvider({ apiKey, knowledgeBase, brand: "Acme" })

// Local — anything speaking the OpenAI Chat Completions API
new LocalProvider({
  baseUrl: "http://192.168.x.x:11434/v1", // Ollama; LM Studio :1234, llama.cpp :8080, vLLM :8000
  model: "gemma3:12b",
  knowledgeBase,
  brand: "Acme",
})
```

A local model keeps all chat data on your own infrastructure with no per-token cost. From inside Docker, point `baseUrl` at the LAN IP / `host.docker.internal`, not `localhost`, and bind the model server to `0.0.0.0`.

## Telegram setup

1. **@BotFather → `/newbot`** → copy the token (a *dedicated* bot — a bot can only have one webhook URL).
2. Create a **group**, make it a **forum** (Group → Edit → *Topics* on).
3. Add the bot as **admin** — and crucially enable the **Manage Topics** admin right (being an admin alone isn't enough to create topics).
4. Get the group's chat id (negative `-100…`); confirm with `getChat` → `is_forum: true`.
5. Register the webhook with a secret:
   ```
   curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://yoursite/api/chat/telegram&secret_token=<SECRET>"
   ```

Finished chats are marked by renaming the topic (`✅ Name · email`) rather than closing it, because Telegram makes closed topics read-only for non-admin members. Set `closeStyle: "lock"` on `TelegramTransport` if you'd rather lock them and your agents are all group admins. In rename mode the package owns the topic title (always the one it was created with), so don't retitle topics by hand.

Implement the optional `getThreadSessions(threadId)` on your `ChatStorage` (a plain `WHERE thread_id = ?`, no migration) — it keeps titles stable and stops one chat ending from marking a topic another live chat is still using.

## Extending: Slack (or anything)

Implement `ChatTransport` and pass it to the engine — no engine changes:

```ts
class SlackTransport implements ChatTransport {
  createTopic(name) { /* post a parent message → return its thread_ts */ }
  // → SendResult. Best-effort: report failure, don't throw. Set `threadGone`
  //   when the thread no longer exists and the engine should mint a new one.
  sendMessage(threadId, text) { /* chat.postMessage thread_ts=threadId */ }
  closeTopic(threadId) { /* archive / post a "closed" note */ }
  // → boolean. false ONLY when the thread is gone; true if reopened, already
  //   open, or the concept doesn't apply. Returning false on a transient error
  //   would spawn duplicate threads.
  reopenTopic(threadId) { /* optional → return true */ }
  parseUpdate(evt) { /* Events API message in a thread → { threadId, text } */ }
}
```

A transport that can't distinguish "thread deleted" from other failures should
just leave `threadGone` unset — the engine then behaves as it did before
(best-effort send, no recreate).

## Notes

- **Storage must be durable in prod** — agent replies arrive asynchronously; sessions must survive cold starts / multiple instances. Use a Postgres adapter, not `InMemoryStorage`.
- **Delivery to the visitor is poll-based** (robust + serverless-friendly). SSE is a possible upgrade.
- **Rate limiting / spam protection** on `/api/chat` is the host's responsibility.
- The session id is an unguessable UUID held by the client; it grants access to that session only. For authenticated apps, derive the visitor server-side rather than trusting the client.

## Tests

`npm test` — Node's built-in runner over `test/*.test.ts`, loaded through `tsx`.
Tests exercise `src/` directly and are outside tsconfig's `include`, so they
never reach `dist/`.

## Releasing

`dist/` is committed so git-URL installs need no build step. To cut a release: `npm test`, `npm run build`, commit `dist/`, tag (`git tag v0.x.0 && git push --tags`), then `npm publish`. Consumers use `npm i @freewaretools/outercom` or pin `github:freewaretools/outercom#v0.x.0`.

---

MIT — see [LICENSE](./LICENSE).
