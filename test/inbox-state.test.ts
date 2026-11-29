import assert from "node:assert/strict"
import { test } from "node:test"
import {
  EMPTY_LIST,
  initialReadState,
  isOnline,
  isUnread,
  listItems,
  markRead,
  matchesSearch,
  mergePages,
  newlyWaiting,
  patchList,
  wasRefused,
  type InboxItem,
  type InboxListResponse,
} from "../src/inbox-state"

const chat = (id: string, at: number, extra: Partial<InboxItem> = {}): InboxItem => ({
  id,
  source: "site",
  visitor: { name: id, email: `${id}@example.com` },
  status: "live",
  createdAt: at,
  lastMessage: null,
  lastVisitorAt: at,
  needsReply: true,
  ...extra,
})

const page = (
  items: InboxItem[],
  more: string[] = [],
  failed: string[] = []
): InboxListResponse => ({
  items,
  sources: ["site", "shop"].map((id) => ({ id, label: id, ok: !failed.includes(id) })),
  ...(more.length
    ? { nextCursor: JSON.stringify(Object.fromEntries(more.map((s) => [s, "c"]))) }
    : {}),
})

const ids = (chats: InboxItem[]) => chats.map((c) => c.id)

const load = (...pages: InboxListResponse[]) => mergePages(EMPTY_LIST, pages).list

test("a refresh drops a chat that no longer matches, even one from an older page", () => {
  const first = load(page([chat("c", 3)], ["site"]), page([chat("b", 2), chat("a", 1)]))
  const next = mergePages(first, [page([chat("c", 3)], ["site"]), page([chat("b", 2)])])
  assert.deepEqual(ids(listItems(next.list)), ["c", "b"])
})

test("pages are combined newest first, each chat once, with the last cursor", () => {
  const list = load(
    page([chat("b", 2)], ["site"]),
    page([chat("b", 2), chat("a", 1)], ["site"])
  )
  assert.deepEqual(ids(listItems(list)), ["b", "a"])
  assert.ok(list.cursor)
})

test("a source that fails keeps its chats", () => {
  const first = load(page([chat("a", 2), chat("s", 1, { source: "shop" })]))
  const next = mergePages(first, [page([chat("a", 2)], [], ["shop"])])
  assert.deepEqual(ids(listItems(next.list)), ["a", "s"])
})

test("a source failing only on a later page is reported and keeps its chats", () => {
  const first = load(page([chat("c", 3)], ["site"]), page([chat("a", 1)]))
  const next = mergePages(first, [page([chat("c", 3)], ["site"]), page([], [], ["site"])])
  assert.deepEqual(ids(listItems(next.list)), ["c", "a"])
  assert.equal(next.sources.find((s) => s.id === "site")?.ok, false)
})

test("patching can change or remove a chat", () => {
  const list = load(page([chat("a", 2), chat("b", 1)]))
  const gone = patchList(list, "site:a", () => null)
  assert.deepEqual(ids(listItems(gone)), ["b"])
})

test("only what arrives after the first visit is unread, until it is read", () => {
  const old = chat("a", 100)
  const state = initialReadState([old])
  assert.equal(isUnread(state, old), false)
  const written = chat("a", 200)
  assert.equal(isUnread(state, written), true)
  const read = markRead(state, "site:a", 200)
  assert.equal(isUnread(read, written), false)
  assert.equal(markRead(read, "site:a", 150), read)
})

test("read state stays bounded without old chats turning unread again", () => {
  let state = initialReadState([])
  for (let i = 1; i <= 510; i++) state = markRead(state, `site:${i}`, i)
  assert.equal(Object.keys(state.seen).length, 500)
  assert.equal(isUnread(state, chat("1", 1)), false)
})

test("each wait is reported once: new chats, new messages and handovers", () => {
  const alerted = new Map<string, number>()
  assert.deepEqual(ids(newlyWaiting(alerted, [chat("a", 1)])), ["a"])
  assert.deepEqual(newlyWaiting(alerted, [chat("a", 1)]), [])
  assert.deepEqual(ids(newlyWaiting(alerted, [chat("a", 2)])), ["a"])
  const ai = chat("b", 3, { status: "ai", needsReply: false })
  assert.deepEqual(newlyWaiting(alerted, [ai]), [])
  // Handed over without a new message.
  assert.deepEqual(ids(newlyWaiting(alerted, [chat("b", 3)])), ["b"])
})

test("on a first visit, older chats outside the list are read too", () => {
  const state = initialReadState([], 500)
  assert.equal(isUnread(state, chat("closed", 400, { status: "closed" })), false)
  assert.equal(isUnread(state, chat("later", 600)), true)
})

test("only a 4xx answer means a request was definitely refused", () => {
  for (const status of [400, 401, 409, 499]) assert.equal(wasRefused(status), true)
  // 200: it succeeded but the answer couldn't be read.
  for (const status of [undefined, 200, 500, 502]) assert.equal(wasRefused(status), false)
})

test("online means seen in the last minute", () => {
  assert.equal(isOnline(undefined, 100_000), false)
  assert.equal(isOnline(50_000, 100_000), true)
  assert.equal(isOnline(40_000, 100_000), false)
})

test("search matches name, email, topic and last message", () => {
  const c = chat("dave", 1, {
    visitor: { name: "David Smith", email: "dave@lowvoltage.nz", topic: "GPS quote" },
    lastMessage: { id: "m", sessionId: "dave", role: "visitor", text: "how does it work", createdAt: 1 },
  })
  assert.equal(matchesSearch(c, ""), true)
  assert.equal(matchesSearch(c, "  "), true)
  assert.equal(matchesSearch(c, "david"), true)
  assert.equal(matchesSearch(c, "LOWVOLTAGE"), true)
  assert.equal(matchesSearch(c, "quote"), true)
  assert.equal(matchesSearch(c, "HOW DOES"), true)
  assert.equal(matchesSearch(c, "nobody"), false)
})
