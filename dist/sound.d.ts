/** The notification sound shared by the widget and the inbox. No asset to bundle. */
/**
 * The widget's notification sound: a soft two-tone "boop" on a running
 * AudioContext. Exported so a host can play the same sound for its own
 * prompts (e.g. a teaser card) instead of copying it. Browsers only start an
 * AudioContext after the visitor has interacted with the page, so check
 * `ctx.state === "running"` first.
 */
export declare function playBoop(ctx: AudioContext): void;
