/**
 * A ready-made inbox for answering chats. Point `apiBase` at a backend made with
 * `createInboxHandler`. No CSS framework: it brings its own small stylesheet,
 * themed with `--oc-*` variables.
 */
import { type CSSProperties, type ReactNode } from "react";
import { type InboxFilter, type InboxItem } from "./inbox-state.js";
import { useInbox, type InboxController, type InboxConversation, type UseInboxOptions } from "./use-inbox.js";
export { useInbox };
export { useInboxAlerts, type UseInboxAlertsOptions } from "./use-inbox-alerts.js";
export type { InboxController, InboxConversation, UseInboxOptions, InboxItem, InboxFilter };
export type { NotificationState } from "./use-inbox.js";
export interface InboxProps extends UseInboxOptions {
    /** "auto" follows the operating system. Default "auto". */
    theme?: "auto" | "light" | "dark";
    accentColor?: string;
    /** Label on the AI's messages. Default "Assistant". */
    aiLabel?: string;
    /** Prefix the page title with the number of chats waiting. Default true. */
    titleCount?: boolean;
    /** Your own details about the visitor, shown beside the conversation. */
    renderContext?: (chat: InboxConversation["chat"]) => ReactNode;
    /** The inbox fills its parent, which should have a height. */
    className?: string;
    style?: CSSProperties;
}
export declare function Inbox({ theme, accentColor, aiLabel, titleCount, renderContext, className, style, ...options }: InboxProps): import("react").JSX.Element;
