import type { ChatMessage, ChatSession, ChatRole, ChatStatus } from "./types";
export interface ListSessionsOptions {
    /** Only these statuses. Omit for all. */
    status?: ChatStatus[];
    /** Maximum items to return (at least 1). */
    limit: number;
    /** `nextCursor` from the previous page. Opaque to callers. */
    cursor?: string;
}
/** A session plus what an inbox needs to show it in a list. */
export interface SessionSummary {
    session: ChatSession;
    lastMessage: ChatMessage | null;
    /** When the visitor last wrote. */
    lastVisitorAt?: number;
    /** When a person last replied. */
    lastAgentAt?: number;
}
export interface SessionPage {
    items: SessionSummary[];
    /** Present only when there are more items. */
    nextCursor?: string;
}
/**
 * Persistence seam. The host app supplies a concrete implementation
 * (e.g. Postgres/Prisma) so chatkit itself stays storage-agnostic.
 *
 * Sessions and the agent↔visitor relay are inherently async and survive
 * across requests/cold-starts, so a real adapter must be durable — the
 * in-memory adapter below is for local dev and the OSS demo only.
 */
export interface ChatStorage {
    createSession(session: ChatSession): Promise<void>;
    getSession(id: string): Promise<ChatSession | null>;
    /** Map an inbound transport thread back to its session. */
    getSessionByThread(threadId: string): Promise<ChatSession | null>;
    /**
     * Most recent thread id for a visitor email (case-insensitive), or null.
     * Lets the engine reuse one topic per customer instead of spawning a new one
     * each time they start a chat.
     */
    getThreadByEmail(email: string): Promise<string | null>;
    /**
     * Every session that has used a transport thread, any status, any order.
     *
     * Optional, and no schema change is needed (a plain `WHERE thread_id = ?`).
     * Threads are shared across a visitor's chats, so with this the engine can
     * (a) keep the topic title stable — it is always the title of the session that
     * CREATED the thread, never whatever a later visitor typed — and (b) leave a
     * thread unmarked while another chat on it is still active. Without it the
     * engine falls back to the current session's title and marks the thread as soon
     * as any one chat ends.
     */
    getThreadSessions?(threadId: string): Promise<ChatSession[]>;
    updateSession(id: string, patch: Partial<ChatSession>): Promise<void>;
    /**
     * Non-closed sessions whose visitor hasn't been seen since `beforeTs`
     * (using lastSeenAt, falling back to createdAt). Used to find disconnected
     * visitors who may have unseen replies to email.
     */
    getSessionsIdleSince(beforeTs: number): Promise<ChatSession[]>;
    /**
     * Sessions for an agent inbox, ordered by latest activity, newest first.
     * Activity is the last message's time, or the session's creation time when it
     * has none. Do NOT order by `updatedAt`: every widget poll changes it.
     *
     * Optional, and needs no schema change. Without it the inbox can't list chats.
     */
    listSessions?(opts: ListSessionsOptions): Promise<SessionPage>;
    appendMessage(message: ChatMessage): Promise<void>;
    getMessages(sessionId: string, opts?: {
        after?: number;
        roles?: ChatRole[];
    }): Promise<ChatMessage[]>;
}
/**
 * Reference adapter — keeps everything in process memory. Fine for `next dev`
 * on a single instance and for trying the OSS demo; do NOT use in production
 * (state is lost on restart and not shared across instances).
 */
export declare class InMemoryStorage implements ChatStorage {
    private sessions;
    private threadIndex;
    private messages;
    createSession(session: ChatSession): Promise<void>;
    getSession(id: string): Promise<ChatSession | null>;
    getSessionByThread(threadId: string): Promise<ChatSession | null>;
    getThreadByEmail(email: string): Promise<string | null>;
    getThreadSessions(threadId: string): Promise<ChatSession[]>;
    updateSession(id: string, patch: Partial<ChatSession>): Promise<void>;
    getSessionsIdleSince(beforeTs: number): Promise<ChatSession[]>;
    listSessions(opts: ListSessionsOptions): Promise<SessionPage>;
    appendMessage(message: ChatMessage): Promise<void>;
    getMessages(sessionId: string, opts?: {
        after?: number;
        roles?: ChatRole[];
    }): Promise<ChatMessage[]>;
}
