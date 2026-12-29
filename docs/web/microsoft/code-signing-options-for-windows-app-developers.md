---
title: "Code signing options for Windows app developers"
url: https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options
created_at: 2026-12-29T13:46:40-03:00
updated_at: 2026-12-29T13:46:40-03:00
tool: docs/web/tools/fetch-markdown.md
---

# Code signing options for Windows app developers

Microsoft's page, updated on 2026-11-10, in Codeman's words: only what choosing how to distribute a Windows app relies on.

| Option ("Comparison at a glance") | Cost | Who can use it | SmartScreen |
| --- | --- | --- | --- |
| Microsoft Store, as MSIX: the Store signs it | Free | Worldwide | No warning |
| Microsoft Store, as MSI or EXE: the publisher signs it | A certificate of a trusted authority | Worldwide | No prompt when installed by the Store |
| Azure Artifact Signing, outside the Store | About US$ 9.99 per month | Organizations in the USA, Canada, the EU and the UK; individuals in the USA and Canada | Warns until the publisher has a reputation |
| OV certificate, outside the Store | US$ 150 to 300 per year | Worldwide | Warns until the publisher has a reputation |
| EV certificate, outside the Store | US$ 400 or more per year | Worldwide | As OV, since 2024 |
| No signature | Free | — | Strong block |
