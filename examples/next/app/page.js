import { ChatWidget } from "@freewaretools/outercom/react"

export default function Home() {
  return (
    <main style={{ padding: 24 }}>
      <h1>outercom example</h1>
      <p>
        This page is the visitor&apos;s side. Open <a href="/inbox" target="_blank">the inbox</a> in
        another tab, then start a chat here and ask for a person.
      </p>
      <ChatWidget openOnReply />
    </main>
  )
}
