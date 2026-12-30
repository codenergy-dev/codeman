# Building the Mac app

How to build [the Mac app](mac-app.md) from a clone, run its tests and try it. Its first part is built: a window that says whether the vault is missing, locked or unlocked, with a button to lock it, and [the CLI of the app](mac-app.md#the-cli-of-the-app).

> [!WARNING]
> A development build is for false vaults only. [Nobody signs it](#what-a-development-build-does-differently), so do not put a real credential in it.

## Build it

You need a Mac with Xcode, Flutter 3.50.4 in `~/.flutter-3.50.4`, and this clone after `npm ci`. CocoaPods is not needed.

1. Run `node scripts/build-app.ts`. With Flutter elsewhere, add `--flutter <directory>`. Another version is refused.
2. Open `app/build/development/Codeman Development.app`.

The script then, in order:

1. builds the window with Flutter, for both processors;
2. bundles the core from `src/operator/app/`, with the build's identifiers written in it;
3. puts in [Node.js](#nodejs) and the CLI's entry, each processor's part signed with its own entitlements;
4. signs the app, reads every signature back, and fails if an entitlement is not exactly the one of [the table](mac-app.md#the-entitlements).

An app that Xcode or `flutter run` builds has no core, and says so in its window.

## The two builds

| | Development | Release |
| --- | --- | --- |
| Command | `node scripts/build-app.ts` | The same, with `--identity`, `--team` and `--profile` |
| Name | Codeman Development | Codeman |
| Bundle identifier | `dev.codenergy.codeman.development` | `dev.codenergy.codeman` |
| Signed by | Nobody (ad hoc) | The team |
| The socket | The app's own container, in `Data/run/` | The container of the team's group |

- **They never meet.** The identifiers differ, so each has its own container and vault, and neither reaches the other's.
- **A release takes all three options,** and the script refuses only some of them. `--identity` is the name of a signing identity in the keychain, `--team` the team's identifier, and `--profile` the provisioning profile's file.
- **No release was built yet.** It needs [the maintainer's Apple account](mac-app-trials.md#with-the-maintainers-apple-account), and the profile may ask for entitlements that the table does not have.

### What a development build does differently

Each difference is because a system rule needs a team:

| Difference | Why |
| --- | --- |
| No `application-groups`. The socket is in the app's container, where a user's short name fits 22 bytes instead of 36 | Without a team, the system gave the group's path, and refused to write there |
| The CLI's entry has `temporary-exception.sbpl`, with one rule: it may connect to that socket | It has no group in common with the app. The exception [is not documented](../web/apple/app-sandbox-temporary-exception-entitlements.md), and a release never has it |
| No `keychain-access-groups`, so no Touch ID | It needs a provisioning profile |
| The app's own program has no hardened runtime. Node.js and the CLI's entry have it | With it, a program loads only [libraries of its own team](../web/apple/disable-library-validation-entitlement.md), and Flutter's are signed by nobody |

## Node.js

The app has Node.js 24.24.0, the official binary for each processor, joined in one file. The script downloads both from [nodejs.org](../web/nodejs/index-of-dist-v24-24-0.md), and unpacks them only when their SHA-256 is the one in `src/app-build/nodejs.ts`. The archives stay in `app/build/node/`, outside git.

To change the version:

1. Read the release's notes, and record its pages in `docs/web/`.
2. Change the version and the two digests in `src/app-build/nodejs.ts`, and the version on this page.
3. [Try the app](#try-it) again on both processors, since [its entitlements may stop being enough](mac-app.md#what-the-entitlements-rely-on).

## Test it

| Command | What it tests |
| --- | --- |
| `node --test "src/operator/**/*.test.ts" "src/app-build/*.test.ts"` | The core, its child process, the entitlements and the bundle, without the app |
| `flutter analyze` and `flutter test`, in `app/` | The window |
| `node scripts/try-app.ts` | The built app, as below |

### Try it

`scripts/try-app.ts` opens the development build and checks [its processes, its broker and its CLI](mac-app-trials.md). It takes about 20 seconds, during which the app opens and closes many times.

- It makes a false vault in the development build's container, and deletes it with the log at the end. It does not start if a vault is there, or if the app is open.
- It ends the app by a crash once, and starts its Node.js where it cannot run. So macOS may show a message, and keeps a report of each in `~/Library/Logs/DiagnosticReports`.
- Two containers stay in `~/Library/Containers`, `dev.codenergy.codeman.development` and the same with `.cli`. Only the Finder can delete them.

What needs a hand: [sleep](mac-app-trials.md#on-any-mac), and closing the last window, which quits the app.

## The Flutter project

- **No package from pub.dev,** by [decision 11](../plans/2026-12-29-operate-codeman-from-an-app-and-a-cli.md#11-adding-flutter). `pubspec.lock` lists only what Flutter's SDK itself brings. The rules of the analyzer are written in `analysis_options.yaml`.
- **Only `widgets.dart`.** Flutter 3.50 [deprecated its own Material and Cupertino](../web/flutter/migrate-to-standalone-material-ui-and-cupertino-ui-packages.md) in favor of packages on pub.dev.
- **What Xcode builds alone** has the development identifier. Only the script gives a release its own.
