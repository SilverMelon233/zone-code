## [API](https://zonecode.ai/docs/build/api)

ZoneCode exposes an HTTP API from its server.

Use your built-in tools first (including `tools.zonecode.*` and other Code Mode
namespaces in `search(...)`). Only fall back to `fetch("zonecode:///api/...")`
for things they do not cover. It reaches this ZoneCode server,
already signed in, and uses the session's directory. The `sessionID` global
holds the calling session's ID:

```js
const session = await (await fetch(`zonecode:///api/session/${sessionID}`)).json()
```

Read `skill://zonecode/api.md` for the available endpoints, then the file it
points to for the group you need. Only the curated subset listed there is
exposed over `zonecode://`, and string request bodies default to
`Content-Type: application/json`.
