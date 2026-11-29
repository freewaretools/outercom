import type { ChatStorage, ListSessionsOptions, SessionPage } from "./storage";
import type { ChatTransport } from "./transport";
import type { AIProvider, ChatEvent, ChatMessage, ChatSession, ChatVisitor } from "./types";
export interface ChatEngineOptions {
    storage: ChatStorage;
    /**
     * Where agents are alerted and can reply (e.g. Telegram). Omit it to answer
     * chats only through {@link ChatEngine.agentReply} (the agent API / inbox).
     */
    transport?: ChatTransport;
    /**
     * Called as things happen to a chat, so a host can send its own alerts. Best
     * effort: not awaited, and a throw or rejection is logged and ignored.
     */
    onEvent?: (event: ChatEvent) => void | Promise<void>;
    /** Optional first-line AI. Omit (or pass `aiEnabled: false`) for human-only chat. */
    ai?: AIProvider;
    aiEnabled?: boolean;
    /** Builds the forum-topic title for a new chat. Default: "Name · email". */
    topicName?: (visitor: ChatVisitor) => string;
    /** Message shown to the visitor when a chat is escalated to a human. */
    escalationMessage?: string;
    /**
     * How long an escalated chat may sit with no agent reply before the AI picks
     * it back up, in ms. Guards against a visitor being stranded in silence when
     * nobody is watching the transport. Default: 10 minutes. Set `0` to disable
     * (an escalation then hands off permanently, as before).
     *
     * Only ever fires when *no* agent has replied in the session, so it can't cut
     * in on a human who is simply typing slowly.
     */
    aiResumeAfterMs?: number;
    /**
     * How recently a chat's visitor must have been seen (polled) for the chat to
     * count as still active when deciding whether ending one chat should mark the
     * shared topic finished. Chats are often left open in a tab, never closed, so
     * "not closed" alone would keep a topic looking active forever. Default: 10
     * minutes.
     */
    activeWithinMs?: number;
    /**
     * Optional hook to email/send a transcript. Called when a chat is closed and
     * when the visitor requests a copy. Host-provided (e.g. render + Resend) so
     * chatkit stays mailer-agnostic.
     */
    sendTranscript?: (session: ChatSession, messages: ChatMessage[]) => Promise<void>;
    /**
     * Optional hook to email a visitor replies they haven't seen. Called by
     * {@link flushUnseen} when they have disconnected, and straight away for a
     * reply to a closed chat (`session.status` is then `"closed"`). Throw if the
     * email wasn't sent. Host-provided.
     */
    sendReplyNotification?: (session: ChatSession, unseen: ChatMessage[]) => Promise<void>;
}
/**
 * Orchestrates a conversation across the storage, Telegram transport, and the
 * optional AI first-line. Transport-agnostic at heart — `transport` is the only
 * Telegram-specific dependency and sits behind a small surface.
 */
export declare class ChatEngine {
    private readonly storage;
    private readonly transport?;
    private readonly onEvent?;
    private readonly ai?;
    private readonly aiEnabled;
    private readonly topicName;
    private readonly escalationMessage;
    private readonly aiResumeAfterMs;
    private readonly activeWithinMs;
    /**
     * When each chat's widget last polled, on screen or not. `lastSeenAt` only
     * moves while the chat is being read, so on its own it would call a visitor
     * waiting with the panel shut gone. Per process: after a restart it refills.
     */
    private readonly polledAt;
    /** Threads already unlocked in this process — see {@link ensureThreadOpen}. */
    private readonly ensuredOpen;
    /** In-flight thread revivals, keyed by session id — see {@link reviveThread}. */
    private readonly reviving;
    private readonly sendTranscript?;
    private readonly sendReplyNotification?;
    constructor(opts: ChatEngineOptions);
    /** True when the engine can email visitors replies they missed (`flushUnseen`). */
    get hasReplyEmail(): boolean;
    /**
     * Chats for an agent inbox, most recent message first. Throws
     * {@link ChatListUnsupported} when the storage adapter has no `listSessions`.
     */
    listSessions(opts: ListSessionsOptions): Promise<SessionPage>;
    /**
     * One chat with all its messages, for an agent. Unlike {@link poll} it does
     * not mark the visitor as seen.
     */
    getConversation(sessionId: string): Promise<{
        session: ChatSession;
        messages: ChatMessage[];
    }>;
    /**
     * A reply from a person that didn't come through the transport (web inbox,
     * API). Takes the chat over from the AI and copies the reply into the
     * transport thread so that stays a complete record.
     *
     * `mirrored` is `null` when there is no thread to copy to, and `false` when
     * the copy failed or hadn't finished after 5 s (it may still arrive). Neither
     * affects delivery to the visitor.
     */
    agentReply(sessionId: string, text: string, opts?: {
        authorName?: string;
    }): Promise<{
        message: ChatMessage;
        mirrored: boolean | null;
    }>;
    /** Email the visitor a transcript on demand. Returns false if no mailer is wired. */
    emailTranscript(sessionId: string): Promise<boolean>;
    /**
     * Start a new chat: create the session, open a Telegram topic, and post the
     * captured visitor details. The pre-chat form has already collected name +
     * email (+ optional question) so a topic-per-chat is created up front.
     */
    startSession(visitor: ChatVisitor): Promise<{
        sessionId: string;
    }>;
    /**
     * Handle a visitor message: persist + mirror to Telegram, then (if the AI is
     * handling) generate a reply. Returns any new client-facing messages produced
     * synchronously (the AI reply / escalation note) so the widget can render
     * them immediately; async agent replies arrive via {@link poll}.
     */
    handleVisitorMessage(sessionId: string, text: string): Promise<{
        session: ChatSession;
        newMessages: ChatMessage[];
    }>;
    /**
     * Handle an inbound Telegram webhook update — a human agent replying in a
     * topic. Flips the session to `live` so the AI stays quiet, or closes it on
     * `/close`. Returns true if the update mapped to a known session.
     */
    handleWebhookUpdate(update: unknown): Promise<boolean>;
    /**
     * Poll for messages the visitor hasn't fetched yet, plus the live status. Also
     * records the visitor as "seen" now, which {@link flushUnseen} keys off.
     * Pass `seen: false` when the chat isn't on screen, so replies it fetches can
     * still be emailed. `history` includes the visitor's own messages, for a
     * widget that is showing the chat from scratch.
     */
    poll(sessionId: string, after?: number, opts?: {
        seen?: boolean;
        history?: boolean;
    }): Promise<{
        status: ChatSession["status"];
        messages: ChatMessage[];
    }>;
    /**
     * Email visitors who haven't had the chat on screen for >= thresholdMs the
     * agent/AI replies they never saw. Idempotent via `notifiedAt`. Call from a cron.
     * Returns how many sessions were emailed.
     */
    flushUnseen(thresholdMs: number): Promise<number>;
    /**
     * The visitor ended/reset the chat from their side. Post a notice into the
     * topic so agents know replies won't reach them, then close it. No transcript
     * email (the visitor chose to start over, not to wrap up).
     */
    abandonSession(sessionId: string): Promise<void>;
    /**
     * End a chat. Emails the transcript unless `sendTranscript: false` (e.g. when
     * an agent is tidying away a stale chat).
     *
     * When no transcript goes, staff replies a departed visitor never received are
     * emailed through `sendReplyNotification`, since {@link flushUnseen} skips
     * closed chats. `emailUnseen: false` stops that (a host with reply emails
     * switched off).
     */
    closeSession(sessionId: string, opts?: {
        sendTranscript?: boolean;
        emailUnseen?: boolean;
    }): Promise<void>;
    /** Find or create the transport thread for a new chat. Null if that failed. */
    private openThread;
    /** All sessions on a thread (empty when the storage adapter can't say). */
    private threadSessions;
    /**
     * The topic's canonical title: that of the session that CREATED the thread.
     * Titles are only ever set from this — never from whatever the current visitor
     * typed — so returning under a different name (or someone else typing a known
     * email) can't retitle a shared topic. `null` when the adapter can't say.
     */
    private titleFrom;
    private threadTitle;
    /** Is this (other) chat still in use? Recently seen, and not closed. */
    private isActive;
    /**
     * A chat ended: mark its thread finished — unless another chat on the same
     * (shared) thread is still active, in which case the thread stays open and
     * unmarked so agents don't skip a live conversation.
     */
    private finishThread;
    private markEnsuredOpen;
    /**
     * Unlock a thread once per process before relaying into it. A resumed chat
     * never goes through {@link startSession}, so a topic locked by an older
     * version (or by hand) would otherwise stay read-only to non-admin agents.
     * No name is passed: this only unlocks, it never retitles.
     */
    private ensureThreadOpen;
    private requireSession;
    /**
     * Hand an escalated chat back to the AI when no human ever picked it up.
     * Escalation is otherwise a one-way door: if the transport is misconfigured or
     * nobody is watching, the visitor sits in silence indefinitely.
     *
     * Mutates `session` in place so the caller's AI branch sees the new status.
     */
    private maybeResumeAi;
    /**
     * A chat is closing: email the staff replies its visitor left without getting.
     * `session` is as it was before closing.
     */
    private emailUndelivered;
    /**
     * Email a reply to a closed chat, waiting no longer than the transport copy
     * does. `"pending"`: the mailer is still working on it.
     */
    private emailClosedReply;
    /**
     * Is the AI out of this chat: has a person ever replied, or has it closed?
     * Call it immediately before writing on the AI's behalf.
     */
    private takenOver;
    /** Change a chat's status, re-reading it first so a closed chat stays closed. */
    private setStatusUnlessClosed;
    /** Tell the visitor a person is coming and hand the chat to the agents. */
    private escalate;
    private emit;
    private append;
    /**
     * Relay text into the session's transport thread, healing the thread if it has
     * been deleted upstream. Best-effort throughout: a transport that is down must
     * never break the visitor's conversation.
     *
     * Pass `revive: false` for terminal notices (the chat is ending) — resurrecting
     * a deleted topic just to announce a chat nobody saw is noise, not recovery.
     */
    private mirror;
    /**
     * Replace a deleted transport thread with a fresh one and persist it, so the
     * session (and, via `getThreadByEmail`, the visitor's next session) stops
     * pointing at the dead id.
     *
     * Concurrent messages share one in-flight revival — otherwise a visitor firing
     * off three messages at once would mint three topics.
     */
    private reviveThread;
}
export declare class ChatSessionClosed extends Error {
    readonly sessionId: string;
    constructor(sessionId: string);
}
export declare class ChatListUnsupported extends Error {
    constructor();
}
export declare class ChatSessionNotFound extends Error {
    readonly sessionId: string;
    constructor(sessionId: string);
}
