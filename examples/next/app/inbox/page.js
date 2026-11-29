"use client"

import { Inbox } from "@freewaretools/outercom/inbox"

export default function InboxPage() {
  return (
    <main style={{ height: "100dvh" }}>
      <Inbox
        renderContext={(chat) => (
          <>
            <strong>Visitor details</strong>
            <p>Started {new Date(chat.createdAt).toLocaleString()}</p>
            <p>Your app can show the customer&apos;s account or orders here.</p>
          </>
        )}
      />
    </main>
  )
}
