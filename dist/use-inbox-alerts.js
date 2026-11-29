"use client";
/**
 * Tell staff about waiting chats from any page of the host app, without the
 * inbox screen being open: a count, a sound, the tab title and, once
 * permission has been given, desktop notifications.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { claimSound, showChatNotifications, useBoop, useTitleCount } from "./browser.js";
import { chatKey, newlyWaiting } from "./inbox-state.js";
const REQUEST_TIMEOUT_MS = 20_000;
/** @returns how many chats are waiting for a person. */
export function useInboxAlerts(options = {}) {
    const { apiBase = "/api/inbox", pollIntervalMs = 15_000, storageKey = "outercom:inbox", alert = true, onOpen, } = options;
    const [count, setCount] = useState(0);
    const boop = useBoop();
    const alertRef = useRef(alert);
    alertRef.current = alert;
    const onOpenRef = useRef(onOpen);
    onOpenRef.current = onOpen;
    const alertedRef = useRef(new Map());
    /** Sources that have answered once: their chats can be news from then on. */
    const knownRef = useRef(new Set());
    const check = useCallback(async () => {
        const res = await fetch(apiBase, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "list", status: ["live"], limit: 200 }),
            cache: "no-store",
            redirect: "manual",
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        // Signed out: stop asking; the next page load starts again.
        if (res.status === 401 || res.status === 403 || res.type === "opaqueredirect")
            return false;
        if (!res.ok)
            return true;
        const data = (await res.json());
        const items = data.items ?? [];
        const known = knownRef.current;
        const news = newlyWaiting(alertedRef.current, items).filter((c) => known.has(c.source));
        for (const s of data.sources ?? [])
            if (s.ok)
                known.add(s.id);
        const waiting = items.filter((c) => c.needsReply).length;
        // With a source unreachable the count can only be short, so don't lower it.
        const partial = data.sources?.some((s) => !s.ok) ?? false;
        setCount((last) => (partial ? Math.max(last, waiting) : waiting));
        if (!alertRef.current || news.length === 0)
            return true;
        let muted = false;
        try {
            muted = localStorage.getItem(`${storageKey}:muted`) === "1";
        }
        catch {
            /* storage blocked */
        }
        if (!muted)
            boop(() => claimSound(storageKey, news));
        showChatNotifications(news.map((c) => ({ key: chatKey(c), title: c.visitor.name, body: c.lastMessage?.text })), (key) => onOpenRef.current?.(key));
        return true;
    }, [apiBase, storageKey, boop]);
    useEffect(() => {
        let stopped = false;
        let timer;
        const tick = async () => {
            let again = true;
            try {
                again = await check();
            }
            catch {
                /* keep the last count; the next check tries again */
            }
            if (!stopped && again)
                timer = setTimeout(tick, pollIntervalMs);
        };
        void tick();
        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, [check, pollIntervalMs]);
    useTitleCount(alert ? count : 0);
    return count;
}
