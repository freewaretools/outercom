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
    /** From the latest refresh of the first page. */
    head: InboxItem[];
    /** Older chats: later pages, and ones pushed off the first page since. */
    tail: InboxItem[];
    /** Cursor for the next "load more", if there is one. */
    cursor?: string;
    /** Whether "load more" has been used, so refreshes must not move the cursor. */
    paged: boolean;
    loaded: boolean;
}
export declare const EMPTY_LIST: InboxList;
export declare function chatKey(chat: {
    source: string;
    id: string;
}): string;
export declare function activityOf(chat: InboxChat): number;
/** Every chat in the list once, newest activity first. */
export declare function listItems(list: InboxList): InboxItem[];
/**
 * Apply a refresh of the first page. A chat that has gone from it is kept if it
 * was only pushed off the end, and dropped if it no longer matches (e.g. it was
 * closed). A source that failed keeps what it had.
 */
export declare function applyFirstPage(list: InboxList, page: InboxListResponse): InboxList;
/**
 * Add a "load more" page. If a source failed and the response offers no further
 * cursor, the old one is kept so the same page can be asked for again.
 */
export declare function applyNextPage(list: InboxList, page: InboxListResponse, asked: string): InboxList;
/** Replace one chat wherever it is, or remove it (`null`). */
export declare function patchList(list: InboxList, key: string, change: (chat: InboxItem) => InboxItem | null): InboxList;
export declare function matchesFilter(chat: InboxChat, filter: InboxFilter): boolean;
/** What this browser has read. All times are the server's, never the browser's. */
export interface ReadState {
    /** Chats with no entry are unread only if the visitor wrote after this. */
    since: number;
    /** Chat key → the visitor's latest message that has been looked at. */
    seen: Record<string, number>;
}
/** The starting point for a browser that has never opened the inbox. */
export declare function initialReadState(chats: InboxChat[]): ReadState;
export declare function isUnread(state: ReadState | null, chat: InboxItem): boolean;
/** Returns the same object when there is nothing new to record. */
export declare function markRead(state: ReadState, key: string, at: number): ReadState;
/**
 * Chats that newly need a person: handed over, or written to again while
 * waiting. `alerted` is updated in place. The first call only records.
 */
export declare function newlyWaiting(alerted: Map<string, number>, chats: InboxItem[], first: boolean): InboxItem[];
/** A visitor seen within this long counts as still there. */
export declare const ONLINE_WITHIN_MS = 60000;
export declare function isOnline(lastSeenAt: number | undefined, now: number): boolean;
