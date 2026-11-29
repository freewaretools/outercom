import { createChatRoutes } from "@freewaretools/outercom/next"
import { engines } from "./chat"

/** The visitor-facing routes the widget calls. */
export const routes = createChatRoutes(async () => (await engines()).website)
