---
title: Model Context Protocol
url: https://modelcontextprotocol.io
created_at: 2026-12-04T14:40:54-03:00
updated_at: 2026-12-04T14:40:54-03:00
---

# Model Context Protocol

How to record pages of the Model Context Protocol's specification, `modelcontextprotocol.io/specification`.

- **Source.** Each page answers as Markdown with `.md` appended to its URL, such as `https://modelcontextprotocol.io/specification/2025-11-25/server/tools.md`. The site's `llms.txt` lists every page.
- **Version.** The specification is versioned by date, in the URL. Record the version Codeman implements, and give its date in the page's URL, never `latest`.
- **License.** The `LICENSE` of [modelcontextprotocol/modelcontextprotocol](https://github.com/modelcontextprotocol/modelcontextprotocol) licenses the specification under Apache-2.0, and contributions not relicensed yet under MIT. Pages are copied in full, with `license: Apache-2.0 AND MIT`.
- **Title.** The page's first heading, such as "Tools". The `.md` answer starts with a note on the documentation index, then that heading; the copy keeps it as served.

```sh
curl -fsS "https://modelcontextprotocol.io/specification/2025-11-25/server/tools.md"
```

Then follow [Fetch Markdown](fetch-markdown.md) from step 3.
