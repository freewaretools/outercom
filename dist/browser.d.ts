import { type InboxItem } from "./inbox-state.js";
/** Whether the tab is showing. True until the browser says otherwise. */
export declare function usePageVisible(): boolean;
/** Is someone likely looking: the tab showing, in the window being used. */
export declare function isAttended(): boolean;
/** {@link isAttended}, kept up to date. */
export declare function usePageAttended(): boolean;
/** Show "(2) " in front of the page title while `count` is above zero. */
export declare function useTitleCount(count: number): void;
/**
 * The notification sound, once the page allows it: browsers only start audio
 * after a tap or key press, so this listens for one. `claim` is asked only when
 * this tab can play it, and returning false keeps it quiet.
 */
export declare function useBoop(): (claim?: () => boolean) => void;
/**
 * One sound per waiting chat across every open tab: true if one of these hasn't
 * been sounded yet, and records them all as sounded.
 */
export declare function claimSound(storageKey: string, chats: InboxItem[]): boolean;
/**
 * A desktop notification for each chat, while the tab is hidden and permission
 * has been given.
 */
export declare function showChatNotifications(chats: Array<{
    key: string;
    title: string;
    body?: string;
}>, onClick: (key: string) => void): void;
