import { createInboxRoutes } from "@freewaretools/outercom/next"
import { engines } from "../../../lib/chat"

export const { POST } = createInboxRoutes({
  // DEMO ONLY: there is no login here, so everyone is refused outside `next dev`.
  // In your app, return the signed-in staff member, or null.
  authorize: () => (process.env.NODE_ENV === "development" ? { name: "Demo agent" } : null),
  sources: [
    { id: "website", label: "Website", engine: async () => (await engines()).website },
    { id: "shop", label: "Shop", engine: async () => (await engines()).shop },
  ],
})
