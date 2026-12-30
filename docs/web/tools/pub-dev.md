---
title: pub.dev
url: https://pub.dev
created_at: 2026-12-30T16:40:04-03:00
updated_at: 2026-12-30T16:40:04-03:00
---

# pub.dev

How to record a version of a package from pub.dev, the registry of Dart and Flutter.

- **Source.** The site's API, in JSON, for the version, its date, its digest and its publisher. The README, the dependencies and the license are in the package's archive, which `flutter pub get` leaves in `~/.pub-cache/hosted/pub.dev/<name>-<version>/` after it checks the digest.
- **License.** The API's text has none, so record it in your own words, without `license`. A README may be copied when the license in its archive allows it.
- **Title.** The package's name and version, such as "material_ui 1.14.0". The `url` is that version's page.
- **Digest.** Compare `archive_sha256` with the one in `app/pubspec.lock`.
- **Advisories.** pub.dev shows those of GitHub. Ask [OSV.dev](osv-dev.md) too, whose ecosystem for it is `Pub`.

```sh
curl -fsS "https://pub.dev/api/packages/material_ui/versions/1.14.0"
curl -fsS "https://pub.dev/api/packages/material_ui/publisher"
```

Then follow [Fetch Markdown](fetch-markdown.md) from step 3.
