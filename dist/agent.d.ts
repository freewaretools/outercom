/**
 * The agent API: how staff (or an inbox on another host) read and answer chats.
 *
 * One endpoint, `POST` with a JSON body naming an `action`. Session ids travel
 * in the body, never the URL: whoever holds one can read and write that chat as
 * the visitor, and URLs end up in access logs.
 *
 *   { action: "list",  status?, limit?, cursor? }
 *     → { items: InboxChat[], nextCursor?, replyEmail }
 *   { action: "read",  sessionId }
 *     → { chat: InboxChatDetail, messages: ChatMessage[], replyEmail }
 *   { action: "reply", sessionId, text }
 *     → { message: ChatMessage, mirrored: boolean | null }
 *   { action: "close", sessionId, sendTranscript? }
 *     → { ok: true }
 *
 * Errors are `{ error }` with 400, 401, 404, 405, 409 (closed), 415,
 * 501 (the storage adapter can't list) or 500.
 */
import { ChatEngine } from "./engine";
import type { SessionSummary } from "./storage";
import type { ChatMessage, ChatStatus, ChatVisitor } from "./types";
/** The signed-in staff member, as established by the host's `authorize`. */
export interface AgentIdentity {
    name?: string;
    [key: string]: unknown;
}
/** A chat as the inbox sees it (no transport ids or email bookkeeping). */
export interface InboxChatDetail {
    id: string;
    visitor: ChatVisitor;
    status: ChatStatus;
    createdAt: number;
    lastSeenAt?: number;
}
export interface InboxChat extends InboxChatDetail {
    lastMessage: ChatMessage | null;
    lastVisitorAt?: number;
    lastAgentAt?: number;
    needsReply: boolean;
}
export type EngineResolver = () => ChatEngine | Promise<ChatEngine>;
export interface AgentHandlerOptions {
    /**
     * Who is calling? Return null to refuse (401). Required: there is no
     * unauthenticated mode. For server-to-server use see {@link bearerAuth}.
     */
    authorize: (req: Request) => AgentIdentity | null | Promise<AgentIdentity | null>;
    /** The name the visitor sees on a reply. Default: `identity.name`, else "Support". */
    agentName?: (identity: AgentIdentity) => string;
    /**
     * Whether visitors who have left get replies by email. Default: whether the
     * engine has `sendReplyNotification`. Set it if the host emails them itself,
     * or has those emails switched off; a function is asked on each request. While
     * false, closing a chat doesn't email its unreceived replies either.
     */
    replyEmail?: ReplyEmail;
    /** Longest reply accepted. Default 4000. */
    maxMessageLength?: number;
}
export type ReplyEmail = boolean | (() => boolean | Promise<boolean>);
/** Header an inbox uses to tell a remote source who is replying. */
export declare const AGENT_NAME_HEADER = "x-outercom-agent";
export declare const STATUS_ERROR: string;
/**
 * Waiting on a person: handed to the team, and the visitor has written since the
 * last reply from a person. A chat the AI is handling is not waiting, including
 * one it picked back up after nobody answered an escalation.
 */
export declare function needsReply(s: SessionSummary): boolean;
/**
 * `authorize` for server-to-server calls: `Authorization: Bearer <secret>`.
 * Refuses everything when the secret is unset or blank. The caller is trusted to
 * name the staff member in the `x-outercom-agent` header.
 */
export declare function bearerAuth(secret: string | undefined): (req: Request) => Promise<AgentIdentity | null>;
/** Build the agent API for one engine. */
export declare function createAgentHandler(getEngine: EngineResolver, options: AgentHandlerOptions): (req: Request) => Promise<Response>;
export interface AgentActionContext {
    authorName?: string;
    replyEmail?: ReplyEmail;
    maxMessageLength?: number;
}
export interface AgentActionResult {
    status: number;
    data: Record<string, unknown>;
}
/**
 * Perform one agent API action against an engine. The caller has already
 * authenticated the request.
 */
export declare function runAgentAction(engine: ChatEngine, body: Record<string, unknown>, ctx?: AgentActionContext): Promise<AgentActionResult>;
export declare function isJson(req: Request): boolean;
/** Read a JSON object body, or null. */
export declare function readBody(req: Request): Promise<Record<string, unknown> | null>;
export declare function json(data: unknown, status?: number): Response;
export declare function clampLimit(raw: unknown): number;
/** undefined = no filter, null = invalid. */
export declare function parseStatus(raw: unknown): ChatStatus[] | undefined | null;
