/** Browser behaviour shared by the widget, the inbox and the inbox alerts. */
import { useCallback, useEffect, useRef, useState } from "react";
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
/** Show "(2) " in front of the page title while `count` is above zero. */
export function useTitleCount(count) {
    useEffect(() => {
        if (count <= 0)
            return;
        const prefix = `(${count}) `;
        document.title = prefix + document.title;
        return () => {
            if (document.title.startsWith(prefix))
                document.title = document.title.slice(prefix.length);
        };
    }, [count]);
}
/**
 * The notification sound, once the page allows it: browsers only start audio
 * after a tap or key press, so this listens for one.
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
    return useCallback(() => {
        const ctx = audioRef.current;
        if (ctx?.state === "running")
            playBoop(ctx);
    }, []);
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
