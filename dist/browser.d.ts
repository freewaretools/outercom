/** Whether the tab is showing. True until the browser says otherwise. */
export declare function usePageVisible(): boolean;
/** Show "(2) " in front of the page title while `count` is above zero. */
export declare function useTitleCount(count: number): void;
/**
 * The notification sound, once the page allows it: browsers only start audio
 * after a tap or key press, so this listens for one.
 */
export declare function useBoop(): () => void;
/**
 * A desktop notification for each chat, while the tab is hidden and permission
 * has been given.
 */
export declare function showChatNotifications(chats: Array<{
    key: string;
    title: string;
    body?: string;
}>, onClick: (key: string) => void): void;
