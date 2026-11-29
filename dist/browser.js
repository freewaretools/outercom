/** Browser behaviour shared by the widget, the inbox and the inbox alerts. */
import { useCallback, useEffect, useRef, useState } from "react";
import { recordSounded } from "./inbox-state.js";
import { playBoop } from "./sound.js";
/** Whether the tab is showing. True until the browser says otherwise. */
export function usePageVisible() {
    const [visible, setVisible] = useState(true);
    useEffect(() => {
        const update = () => setVisible(!document.hidden);
        update();
        document.addEventListener("visibilitychange", update);
        return () => document.removeEventListener("visibilitychange", update);
    }, []);
    return visible;
}
/** Is someone likely looking: the tab showing, in the window being used. */
export function isAttended() {
    return !document.hidden && document.hasFocus();
}
/** {@link isAttended}, kept up to date. */
export function usePageAttended() {
    const [attended, setAttended] = useState(true);
    useEffect(() => {
        const update = () => setAttended(isAttended());
        update();
        const events = ["focus", "blur"];
        events.forEach((e) => window.addEventListener(e, update));
        document.addEventListener("visibilitychange", update);
        return () => {
            events.forEach((e) => window.removeEventListener(e, update));
            document.removeEventListener("visibilitychange", update);
        };
    }, []);
    return attended;
}
/** Show "(2) " in front of the page title while `count` is above zero. */
export function useTitleCount(count) {
    useEffect(() => {
        if (count <= 0)
            return;
        const prefix = `(${count}) `;
        // Not on top of another count: two of these would otherwise take turns.
        const apply = () => {
            if (!/^\(\d+\) /.test(document.title))
                document.title = prefix + document.title;
        };
        apply();
        // A client-side router replaces the title on each page.
        const observer = new MutationObserver(apply);
        observer.observe(document.head, { subtree: true, childList: true, characterData: true });
        return () => {
            observer.disconnect();
            if (document.title.startsWith(prefix))
                document.title = document.title.slice(prefix.length);
        };
    }, [count]);
}
/**
 * The notification sound, once the page allows it: browsers only start audio
 * after a tap or key press, so this listens for one. `claim` is asked only when
 * this tab can play it, and returning false keeps it quiet.
 */
export function useBoop() {
    const audioRef = useRef(null);
    useEffect(() => {
        const arm = () => {
            try {
                audioRef.current ??= new AudioContext();
                if (audioRef.current.state === "suspended")
                    void audioRef.current.resume();
            }
            catch {
                /* no audio */
            }
        };
        window.addEventListener("pointerdown", arm);
        window.addEventListener("keydown", arm);
        return () => {
            window.removeEventListener("pointerdown", arm);
            window.removeEventListener("keydown", arm);
        };
    }, []);
    return useCallback((claim) => {
        const ctx = audioRef.current;
        if (ctx?.state === "running" && (claim?.() ?? true))
            playBoop(ctx);
    }, []);
}
/**
 * One sound per waiting chat across every open tab: true if one of these hasn't
 * been sounded yet, and records them all as sounded.
 */
export function claimSound(storageKey, chats) {
    try {
        const key = `${storageKey}:sounded`;
        const { fresh, record } = recordSounded(localStorage.getItem(key), chats);
        localStorage.setItem(key, record);
        return fresh;
    }
    catch {
        return true; // storage blocked: each tab sounds for itself
    }
}
/**
 * A desktop notification for each chat, while the tab is hidden and permission
 * has been given.
 */
export function showChatNotifications(chats, onClick) {
    if (!document.hidden || typeof Notification === "undefined")
        return;
    if (Notification.permission !== "granted")
        return;
    for (const chat of chats) {
        try {
            const note = new Notification(chat.title, {
                body: chat.body?.slice(0, 140),
                // One per chat, replaced as it grows.
                tag: chat.key,
            });
            note.onclick = () => {
                window.focus();
                onClick(chat.key);
                note.close();
            };
        }
        catch {
            /* some browsers only allow notifications from a service worker */
        }
    }
}
