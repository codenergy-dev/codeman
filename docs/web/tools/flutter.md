---
title: Flutter
url: https://docs.flutter.dev
created_at: 2026-12-29T13:45:51-03:00
updated_at: 2026-12-29T13:45:51-03:00
---

# Flutter

How to record pages of Flutter's documentation, `docs.flutter.dev`, and how to read its releases.

- **Source.** Each page answers as Markdown with `.md` appended to its URL. The source may hold components of the site, such as `<PlatformsGrid>`: keep them, since their attributes carry the facts.
- **License.** The site's footer licenses it, except as otherwise noted, under the Creative Commons Attribution 4.0 International License, and code samples under the 3-Clause BSD License. Pages are copied in full, with `license: CC-BY-4.0`; the front matter's `url` is the attribution.
- **Title.** The source's first heading.
- **Releases.** `releases_<macos|linux|windows>.json` lists every release with its version, date, Dart version, architecture and SHA-256. It is data: record what the repository relies on in your own words, without `license`.
- **Advisories.** Flutter's vulnerabilities are published by `flutter/flutter` and `dart-lang/sdk`: see [GitHub security advisories](github-security-advisories.md).

```sh
curl -fsS https://docs.flutter.dev/reference/supported-platforms.md
curl -fsS https://storage.googleapis.com/flutter_infra_release/releases/releases_macos.json |
  jq -r '.releases[] | select(.channel == "stable") | [.version, .release_date, .dart_sdk_version, .dart_sdk_arch, .sha256] | @tsv' | head
```

Then follow [Fetch Markdown](fetch-markdown.md) from step 3.
