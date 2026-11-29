# Example: widget and inbox in Next.js

No Telegram, database or API key needed. From the repository root:

```bash
npm install && npm run build
```

```bash
cd examples/next && npm install && npm run dev
```

Then open http://127.0.0.1:3210 (the visitor's side) and
http://127.0.0.1:3210/inbox (the staff side).

The chats are held in memory, and the inbox has no login: it only answers under
`next dev`. After changing the package, run `npm run build` at the root and
`npm install` here again.
