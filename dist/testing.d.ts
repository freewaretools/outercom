/**
 * Conformance check for a {@link ChatStorage} adapter. Run it from your test
 * suite against a **test** database; it writes rows and does not delete them.
 *
 *   import { checkChatStorage } from "@freewaretools/outercom/testing"
 *   test("chat storage", () => checkChatStorage(new PrismaChatStorage()))
 *
 * Rejects with the first thing that is wrong. No test framework needed. It makes
 * no assumption about whether the adapter keeps the engine's timestamps or sets
 * its own.
 */
import type { ChatStorage } from "./storage";
export declare function checkChatStorage(storage: ChatStorage): Promise<void>;
