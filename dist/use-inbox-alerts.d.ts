export interface UseInboxAlertsOptions {
    /** The inbox backend's URL. Default "/api/inbox". */
    apiBase?: string;
    /** How often to check, whether or not the tab is showing. Default 15 s. */
    pollIntervalMs?: number;
    /** The inbox screen's `storageKey`, so muting it mutes these too. */
    storageKey?: string;
    /**
     * Make a noise, notify and count in the tab title. Turn off where the inbox
     * screen is showing, which does its own. Default true.
     */
    alert?: boolean;
    /** A desktop notification was clicked: take staff to the inbox. */
    onOpen?: (chatKey: string) => void;
}
/** @returns how many chats are waiting for a person. */
export declare function useInboxAlerts(options?: UseInboxAlertsOptions): number;
