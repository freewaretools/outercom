export const EMPTY_LIST = { head: [], tail: [], paged: false, loaded: false };
export function chatKey(chat) {
    return `${chat.source}:${chat.id}`;
}
export function activityOf(chat) {
    return chat.lastMessage?.createdAt ?? chat.createdAt;
}
/** Every chat in the list once, newest activity first. */
export function listItems(list) {
    const byKey = new Map();
    for (const chat of [...list.tail, ...list.head])
        byKey.set(chatKey(chat), chat);
    return [...byKey.values()].sort((a, b) => activityOf(b) - activityOf(a));
}
/**
 * Apply a refresh of the first page. A chat that has gone from it is kept if it
 * was only pushed off the end, and dropped if it no longer matches (e.g. it was
 * closed). A source that failed keeps what it had.
 */
export function applyFirstPage(list, page) {
    const fresh = new Set(page.items.map(chatKey));
    const failed = new Set(page.sources.filter((s) => !s.ok).map((s) => s.id));
    const more = sourcesWithMore(page.nextCursor);
    const oldest = new Map();
    for (const chat of page.items) {
        const at = activityOf(chat);
        oldest.set(chat.source, Math.min(at, oldest.get(chat.source) ?? at));
    }
    const keep = (chat) => failed.has(chat.source) ||
        (more.has(chat.source) && activityOf(chat) <= (oldest.get(chat.source) ?? Infinity));
    const gone = list.head.filter((c) => !fresh.has(chatKey(c)) && keep(c));
    const tail = [...list.tail, ...gone].filter((c) => !fresh.has(chatKey(c)));
    return {
        head: page.items,
        tail: [...new Map(tail.map((c) => [chatKey(c), c])).values()],
        cursor: list.paged ? list.cursor : page.nextCursor,
        paged: list.paged,
        loaded: true,
    };
}
/**
 * Add a "load more" page. If a source failed and the response offers no further
 * cursor, the old one is kept so the same page can be asked for again.
 */
export function applyNextPage(list, page, asked) {
    const failed = page.sources.some((s) => !s.ok);
    const added = new Map(list.tail.map((c) => [chatKey(c), c]));
    for (const chat of page.items)
        added.set(chatKey(chat), chat);
    return {
        ...list,
        tail: [...added.values()],
        cursor: page.nextCursor ?? (failed ? asked : undefined),
        paged: true,
    };
}
/** Replace one chat wherever it is, or remove it (`null`). */
export function patchList(list, key, change) {
    const apply = (chats) => chats.flatMap((c) => {
        if (chatKey(c) !== key)
            return [c];
        const next = change(c);
        return next ? [next] : [];
    });
    return { ...list, head: apply(list.head), tail: apply(list.tail) };
}
/** The cursor names the sources that have more to give (see the inbox backend). */
function sourcesWithMore(cursor) {
    if (!cursor)
        return new Set();
    try {
        return new Set(Object.keys(JSON.parse(cursor)));
    }
    catch {
        return new Set();
    }
}
export function matchesFilter(chat, filter) {
    if (filter === "closed")
        return chat.status === "closed";
    if (filter === "ai")
        return chat.status === "ai";
    if (filter === "needs-reply")
        return chat.needsReply;
    return chat.status !== "closed";
}
const MAX_SEEN = 500;
/** The starting point for a browser that has never opened the inbox. */
export function initialReadState(chats) {
    return { since: Math.max(0, ...chats.map((c) => c.lastVisitorAt ?? 0)), seen: {} };
}
export function isUnread(state, chat) {
    if (!state || chat.lastVisitorAt === undefined)
        return false;
    return chat.lastVisitorAt > (state.seen[chatKey(chat)] ?? state.since);
}
/** Returns the same object when there is nothing new to record. */
export function markRead(state, key, at) {
    if (at <= (state.seen[key] ?? state.since))
        return state;
    const entries = Object.entries({ ...state.seen, [key]: at });
    if (entries.length <= MAX_SEEN)
        return { ...state, seen: Object.fromEntries(entries) };
    // Forget the oldest, and treat anything that old as read.
    entries.sort((a, b) => b[1] - a[1]);
    return {
        since: Math.max(state.since, entries[MAX_SEEN][1]),
        seen: Object.fromEntries(entries.slice(0, MAX_SEEN)),
    };
}
// --- alerts ------------------------------------------------------------------
/**
 * Chats that newly need a person: handed over, or written to again while
 * waiting. `alerted` is updated in place. The first call only records.
 */
export function newlyWaiting(alerted, chats, first) {
    const found = [];
    for (const chat of chats) {
        if (!chat.needsReply)
            continue;
        const key = chatKey(chat);
        const at = chat.lastVisitorAt ?? chat.createdAt;
        if (at <= (alerted.get(key) ?? -1))
            continue;
        alerted.set(key, at);
        if (!first)
            found.push(chat);
    }
    return found;
}
/** A visitor seen within this long counts as still there. */
export const ONLINE_WITHIN_MS = 60_000;
export function isOnline(lastSeenAt, now) {
    return lastSeenAt !== undefined && now - lastSeenAt < ONLINE_WITHIN_MS;
}
