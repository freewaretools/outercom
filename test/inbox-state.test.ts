import assert from "node:assert/strict"
import { test } from "node:test"
import {
  applyFirstPage,
  applyNextPage,
  EMPTY_LIST,
  initialReadState,
  isOnline,
  isUnread,
  listItems,
  markRead,
  newlyWaiting,
  patchList,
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

test("a refresh drops a chat that no longer matches", () => {
  const first = applyFirstPage(EMPTY_LIST, page([chat("a", 2), chat("b", 1)]))
  const next = applyFirstPage(first, page([chat("a", 2)]))
  assert.deepEqual(ids(listItems(next)), ["a"])
})

test("a refresh keeps a chat pushed off the end of the first page", () => {
  const first = applyFirstPage(EMPTY_LIST, page([chat("b", 2), chat("a", 1)], ["site"]))
  const next = applyFirstPage(first, page([chat("c", 3), chat("b", 2)], ["site"]))
  assert.deepEqual(ids(listItems(next)), ["c", "b", "a"])
})

test("a chat gone from within the first page is dropped even if there are more", () => {
  const first = applyFirstPage(EMPTY_LIST, page([chat("c", 3), chat("b", 2), chat("a", 1)], ["site"]))
  const next = applyFirstPage(first, page([chat("c", 3), chat("a", 1)], ["site"]))
  assert.deepEqual(ids(listItems(next)), ["c", "a"])
})

test("a source that fails a refresh keeps its chats", () => {
  const both = page([chat("a", 2), chat("s", 1, { source: "shop" })])
  const first = applyFirstPage(EMPTY_LIST, both)
  const next = applyFirstPage(first, page([chat("a", 2)], [], ["shop"]))
  assert.deepEqual(ids(listItems(next)), ["a", "s"])
})

test("later pages survive a refresh, and it doesn't rewind the cursor", () => {
  const first = applyFirstPage(EMPTY_LIST, page([chat("c", 3)], ["site"]))
  const paged = applyNextPage(first, page([chat("b", 2)]), first.cursor!)
  assert.equal(paged.cursor, undefined)
  const next = applyFirstPage(paged, page([chat("c", 3)], ["site"]))
  assert.deepEqual(ids(listItems(next)), ["c", "b"])
  assert.equal(next.cursor, undefined)
})

test("a failed load more can be asked for again", () => {
  const first = applyFirstPage(EMPTY_LIST, page([chat("c", 3)], ["site"]))
  const failed = applyNextPage(first, page([], [], ["site"]), first.cursor!)
  assert.equal(failed.cursor, first.cursor)
})

test("patching can change or remove a chat", () => {
  const list = applyFirstPage(EMPTY_LIST, page([chat("a", 2), chat("b", 1)]))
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

test("alerts fire for new waiting chats and new messages, not on first load", () => {
  const alerted = new Map<string, number>()
  assert.deepEqual(newlyWaiting(alerted, [chat("a", 1)], true), [])
  assert.deepEqual(newlyWaiting(alerted, [chat("a", 1)], false), [])
  assert.deepEqual(ids(newlyWaiting(alerted, [chat("a", 2)], false)), ["a"])
  const ai = chat("b", 3, { status: "ai", needsReply: false })
  assert.deepEqual(newlyWaiting(alerted, [ai], false), [])
  // Handed over without a new message.
  assert.deepEqual(ids(newlyWaiting(alerted, [chat("b", 3)], false)), ["b"])
})

test("online means seen in the last minute", () => {
  assert.equal(isOnline(undefined, 100_000), false)
  assert.equal(isOnline(50_000, 100_000), true)
  assert.equal(isOnline(40_000, 100_000), false)
})
