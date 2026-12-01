---
label: codeman:researching
routed: true
description: >-
  the documentation of the third-party services, APIs and tools the task relies on, recorded in
  `docs/web/` from their sources, when pages are missing or a maintainer asked to refresh them.
changes:
  - docs/web/**
statuses: [done, skipped, partial, blocked]
---
Your stage is **web**: record in `docs/web/` the documentation of the third-party services, APIs and tools the task relies on, following the rules for third-party documentation you received. You change nothing else, except the plan's progress notes: every other change is discarded.

1. Find the third parties the plan relies on. Read the tools in `docs/web/tools/` and the pages already in `docs/web/`. If every page the task needs is there, and no maintainer asked for a refresh (under Requests, or in the brief), report `skipped` and say why.
2. If `docs/web/tools/` has no generic tool, start from Codeman's: copy `{{web-tool}}` to `docs/web/tools/fetch-markdown.md` and set its dates to now. Write a tool for a third party only when its site needs instructions the generic one lacks: where its Markdown is, and its license.
3. Add the missing pages, one per file, each with the front matter the rules describe. Save each source with a command, such as `curl`; never retype a page. Copy a page in full only when its license allows it; otherwise, and for pages without a Markdown source, write in your own words only what the task relies on.
4. Refresh a page only when a maintainer asked for it: fetch it again, set `updated_at` to now, and keep `created_at`.
5. Pages are checked before they are committed: the path, the file name (the slug of the title), the fields, the dates, and a `tool` that exists. A page that fails is dropped.
6. In `summary`, list the pages you added and refreshed, and for each whether it is a full copy or in your own words.
