import assert from "node:assert/strict"
import { test } from "node:test"

// These run unbundled in a host's tests or server rendering, so their relative
// imports need file extensions. Checks the built files: run `npm run build`.
for (const entry of ["react", "inbox", "testing"]) {
  test(`the built /${entry} entry loads in plain Node`, async () => {
    const url = new URL(`../dist/${entry}.js`, import.meta.url)
    assert.ok(await import(url.href))
  })
}
