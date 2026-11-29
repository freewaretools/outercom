/**
 * The server half of an agent inbox. The browser talks only to this, using the
 * host's own staff login; it answers from engines in this app and/or from other
 * apps' agent APIs, whose secrets never leave the server.
 *
 * Same actions as the agent API (see agent.ts), plus:
 *  - `read`, `reply` and `close` take a `source` id;
 *  - `list` merges every source. Items carry `source`, and `sources` reports
 *    which of them answered. `nextCursor` covers all of them. `limit` is per
 *    source, and only each page is sorted: re-sort when combining pages.
 */
import { type AgentIdentity, type EngineResolver, type ReplyEmail } from "./agent";
interface BaseSource {
    /** Stable id, used in requests. */
    id: string;
    /** Shown to staff when there is more than one source. */
    label: string;
}
/** An engine running in this app. */
export interface LocalInboxSource extends BaseSource {
    engine: EngineResolver;
    /** See `AgentHandlerOptions.replyEmail`. */
    replyEmail?: ReplyEmail;
}
/** Another app's agent API, mounted with `createAgentHandler` + `bearerAuth`. */
export interface RemoteInboxSource extends BaseSource {
    url: string;
    /** Unset or blank: the source is reported as unconfigured and never called. */
    secret: string | undefined;
}
export type InboxSource = LocalInboxSource | RemoteInboxSource;
export interface InboxSourceState {
    id: string;
    label: string;
    ok: boolean;
    error?: string;
    replyEmail?: boolean;
}
export interface InboxHandlerOptions {
    /** The signed-in staff member, or null to refuse (401). Required. */
    authorize: (req: Request) => AgentIdentity | null | Promise<AgentIdentity | null>;
    sources: InboxSource[];
    /** The name the visitor sees on a reply. Default: `identity.name`, else "Support". */
    agentName?: (identity: AgentIdentity) => string;
    /**
     * Extra origins allowed to call the handler, e.g. "https://admin.example.com",
     * for a proxy that rewrites the Host header.
     */
    allowedOrigins?: string[];
    maxMessageLength?: number;
    /** How long to wait for a remote source. Default 10 s. */
    timeoutMs?: number;
    /** `fetch` override (tests, proxies). */
    fetch?: typeof fetch;
}
export declare function createInboxHandler(options: InboxHandlerOptions): (req: Request) => Promise<Response>;
export {};
