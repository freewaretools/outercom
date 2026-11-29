/**
 * chatkit widget — a self-contained floating chat box.
 *
 * No CSS framework dependency: styling is inline + a small injected <style> for
 * the keyframes, themeable via the `accentColor` prop. Drop it into any React
 * app and point `apiBase` at the routes created with `chatkit/next`.
 */
import { type ReactNode } from "react";
import { playBoop } from "./sound.js";
export { playBoop };
export interface ChatWidgetProps {
    /** Base path for the chat API routes. Default "/api/chat". */
    apiBase?: string;
    title?: string;
    subtitle?: string;
    /** Optional first assistant bubble shown before any reply arrives. */
    greeting?: string;
    accentColor?: string;
    /** Text on the launcher pill (default "Live Chat"). */
    launcherLabel?: string;
    /**
     * Launcher pill look: "accent" (filled with accentColor, default) or "light"
     * (white fill, black rim + text) for visibility on busy/dark pages.
     */
    launcherVariant?: "accent" | "light";
    /** Label shown on the AI's chat bubbles (default "Assistant"). Set to your brand. */
    aiLabel?: string;
    position?: "bottom-right" | "bottom-left";
    pollIntervalMs?: number;
    /** localStorage key for resuming a session across reloads. */
    storageKey?: string;
    /**
     * If set, the widget fetches `{ enabled, greeting }` from this URL on mount
     * and only renders when `enabled` is true. Lets the host gate + configure the
     * widget at request time, instead of baking on/off into a static build.
     */
    configUrl?: string;
    /**
     * Pre-known visitor (e.g. a logged-in user). When set, the pre-chat form is
     * skipped and a session auto-starts when the panel opens. For trust, also have
     * the server derive identity (see createChatRoutes `resolveVisitor`) — this
     * value is for display/convenience.
     */
    visitor?: {
        name: string;
        email: string;
    };
    /** Hide the floating launcher pill — host controls visibility via `open`. */
    hideLauncher?: boolean;
    /** Controlled open state. Provide with `onOpenChange` to drive from a menu, etc. */
    open?: boolean;
    /** Called when the widget requests open/close (e.g. its header close button). */
    onOpenChange?: (open: boolean) => void;
    /**
     * Called when the unread state changes (a reply arrived while the panel was
     * closed, or the panel opened and cleared it). Lets a host surface a badge
     * elsewhere — e.g. on a menu item — when the launcher is hidden.
     */
    onUnreadChange?: (unread: boolean) => void;
    /**
     * Open the panel when a person replies, including a reply that arrived while
     * the page was closed, and count unseen replies in the tab title. It never
     * moves the keyboard focus. Default false.
     */
    openOnReply?: boolean;
    /**
     * Pick up the signed-in visitor's open chat, wherever it was started. Checked
     * on load, when the panel opens and on coming back to the tab. Needs
     * `visitor`, and `resolveVisitor` + `resumeSession` on the chat routes.
     */
    resume?: boolean;
    /** Your own strip under the messages, e.g. an offer to turn notifications on. */
    notice?: ReactNode;
    /**
     * Called once when a NEW chat starts: after the visitor has submitted the
     * pre-chat form (or a known `visitor` auto-started) and the server has
     * created the session. Not called when a prior session is resumed from
     * localStorage, so a returning visitor isn't counted twice. Carries no
     * name/email, so a host can forward it to analytics without PII.
     */
    onChatStarted?: (info: {
        sessionId: string;
    }) => void;
}
/**
 * Whether the visitor muted notifications in the chat panel. Pass the same
 * `storageKey` the widget uses (default "chatkit:session").
 */
export declare function isChatMuted(storageKey?: string): boolean;
export declare function ChatWidget({ apiBase, title: titleProp, subtitle: subtitleProp, greeting: greetingProp, accentColor: accentColorProp, launcherLabel: launcherLabelProp, launcherVariant, aiLabel: aiLabelProp, position: positionProp, pollIntervalMs, storageKey, configUrl, visitor: visitorProp, hideLauncher, open: controlledOpen, onOpenChange, onUnreadChange, openOnReply, resume, notice, onChatStarted, }: ChatWidgetProps): import("react").JSX.Element | null;
