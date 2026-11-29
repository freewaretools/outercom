/** The notification sound shared by the widget and the inbox. No asset to bundle. */
/**
 * The widget's notification sound: a soft two-tone "boop" on a running
 * AudioContext. Exported so a host can play the same sound for its own
 * prompts (e.g. a teaser card) instead of copying it. Browsers only start an
 * AudioContext after the visitor has interacted with the page, so check
 * `ctx.state === "running"` first.
 */
export function playBoop(ctx) {
    const now = ctx.currentTime;
    [660, 880].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const t = now + i * 0.11;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.14, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.12);
    });
}
