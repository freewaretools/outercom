import type { InboxChatDetail } from "./agent";
import { type InboxFilter, type InboxItem } from "./inbox-state.js";
import type { InboxSourceState } from "./inbox-handler";
import type { ChatMessage } from "./types";
export interface UseInboxOptions {
    /** The inbox backend's URL. Default "/api/inbox". */
    apiBase?: string;
    /** How often to refresh while the tab is visible. Default 5 s. */
    pollIntervalMs?: number;
    /** How often to refresh while it is hidden. Default 30 s. */
    hiddenPollIntervalMs?: number;
    /** Prefix for what is kept in localStorage (read state, mute). */
    storageKey?: string;
}
export interface InboxConversation {
    chat: InboxChatDetail & {
        source: string;
    };
    messages: ChatMessage[];
    /** Whether a visitor who has left gets replies by email. */
    replyEmail: boolean;
}
export type NotificationState = "unsupported" | "default" | "granted" | "denied";
export declare function useInbox(options?: UseInboxOptions): {
    chats: InboxItem[];
    loaded: boolean;
    filter: InboxFilter;
    setFilter: import("react").Dispatch<import("react").SetStateAction<InboxFilter>>;
    sources: InboxSourceState[];
    sourceFilter: string | null;
    setSourceFilter: import("react").Dispatch<import("react").SetStateAction<string | null>>;
    needsReplyCount: number;
    /** Set when the inbox backend itself can't be reached. */
    error: string | null;
    hasMore: boolean;
    loadingMore: boolean;
    loadMore: () => Promise<void>;
    refresh: () => Promise<void>;
    selectedKey: string | null;
    select: (key: string | null) => void;
    conversation: InboxConversation | null;
    conversationError: string | null;
    sending: Record<string, boolean>;
    reply: (key: string, text: string) => Promise<string | null>;
    closeChat: (key: string, sendTranscript: boolean) => Promise<void>;
    isUnread: (chat: InboxItem) => boolean;
    muted: boolean;
    toggleMute: () => void;
    notifications: NotificationState;
    enableNotifications: () => Promise<void>;
    /** The server's idea of now, for "is the visitor still there?". */
    now: () => number;
};
export type InboxController = ReturnType<typeof useInbox>;
