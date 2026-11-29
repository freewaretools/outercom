/**
 * The inbox's list and unread bookkeeping, kept free of React so it can be
 * tested on its own.
 */
import type { InboxChat } from "./agent";
import type { InboxSourceState } from "./inbox-handler";
/** A chat in a merged inbox list. */
export type InboxItem = InboxChat & {
    source: string;
};
export type InboxFilter = "needs-reply" | "open" | "ai" | "closed";
/** One `list` response from the inbox backend. */
export interface InboxListResponse {
    items: InboxItem[];
    sources: InboxSourceState[];
    nextCursor?: string;
}
export interface InboxList {
    items: InboxItem[];
    /** Present while there are older chats to load. */
    cursor?: string;
    loaded: boolean;
}
export declare const EMPTY_LIST: InboxList;
export declare function chatKey(chat: {
    source: string;
    id: string;
}): string;
export declare function activityOf(chat: InboxChat): number;
/** Every chat in the list, newest activity first. */
export declare function listItems(list: InboxList): InboxItem[];
/**
 * Replace the list with a fresh read of every page loaded so far, so a chat that
 * no longer matches (e.g. closed elsewhere) goes, however old it is. A source
 * that failed keeps what it had.
 */
export declare function mergePages(list: InboxList, pages: InboxListResponse[]): {
    list: InboxList;
    sources: InboxSourceState[];
};
/** Replace one chat, or remove it (`null`). */
export declare function patchList(list: InboxList, key: string, change: (chat: InboxItem) => InboxItem | null): InboxList;
export declare function matchesFilter(chat: InboxChat, filter: InboxFilter): boolean;
/**
 * Local list search: name, email, topic and the last-message preview. Empty
 * query matches everything. Matching is case-insensitive and ignores stray
 * surrounding spaces.
 */
export declare function matchesSearch(chat: InboxChat, query: string): boolean;
/** What this browser has read. All times are the server's, never the browser's. */
export interface ReadState {
    /** Chats with no entry are unread only if the visitor wrote after this. */
    since: number;
    /** Chat key → the visitor's latest message that has been looked at. */
    seen: Record<string, number>;
}
/**
 * The starting point for a browser that has never opened the inbox: everything
 * up to now is read, including chats that aren't in the list (closed ones).
 */
export declare function initialReadState(chats: InboxChat[], serverNow?: number): ReadState;
export declare function isUnread(state: ReadState | null, chat: InboxItem): boolean;
/** Returns the same object when there is nothing new to record. */
export declare function markRead(state: ReadState, key: string, at: number): ReadState;
/**
 * `stored` is what has been sounded so far (JSON, or null). `fresh` says whether
 * any of `chats` has news since then; `record` is what to store afterwards.
 */
export declare function recordSounded(stored: string | null, chats: InboxItem[]): {
    fresh: boolean;
    record: string;
};
/**
 * Chats that newly need a person: handed over, or written to again while
 * waiting. `alerted` is updated in place, so each is returned once.
 */
export declare function newlyWaiting(alerted: Map<string, number>, chats: InboxItem[]): InboxItem[];
/**
 * Did the server clearly turn a request down? Anything else that failed (no
 * answer, a server error, a success we couldn't read) may still have been done.
 */
export declare function wasRefused(status: number | undefined): boolean;
/** A visitor seen within this long counts as still there. */
export declare const ONLINE_WITHIN_MS = 60000;
export declare function isOnline(lastSeenAt: number | undefined, now: number): boolean;
