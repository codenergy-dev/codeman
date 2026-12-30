---
title: Apple Developer
url: https://developer.apple.com/documentation
created_at: 2026-12-29T13:45:51-03:00
updated_at: 2026-12-30T15:19:19-03:00
---

# Apple Developer

How to record pages of Apple's developer documentation, `developer.apple.com/documentation`.

- **Source.** A page has no Markdown source, and its HTML needs JavaScript. Its content is JSON, at `https://developer.apple.com/tutorials/data/documentation/<path>.json`, where `<path>` is the page's path after `/documentation/`. The title is `metadata.title`, and the text is in `primaryContentSections`.
- **License.** The documentation does not allow redistribution. Record it in your own words, without `license`: only what the repository relies on.
- **Title.** `metadata.title`.

```sh
curl -fsS https://developer.apple.com/tutorials/data/documentation/security/notarizing-macos-software-before-distribution.json |
  jq -r '.metadata.title, (.primaryContentSections[].content[]? | .. | .text? // empty)'
```

The [App Review Guidelines](../apple/app-review-guidelines.md) are outside the documentation: their text is in the HTML of `https://developer.apple.com/app-store/review/guidelines/`, and the title is that of the page. The same license rule applies.

The documentation archive, under `developer.apple.com/library/archive/`, is plain HTML too, and its title is that of the page. The same license rule applies.

Then follow [Fetch Markdown](fetch-markdown.md) from step 3, for a page in your own words.
