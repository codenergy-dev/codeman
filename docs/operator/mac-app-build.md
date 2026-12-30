# Building the Mac app

How to build [the Mac app](mac-app.md) from a clone, run its tests and try it. [What it has so far](mac-app.md#the-window) is the window's shell, the Vault and Appearance screens, the Integrations screen, which only reads, and [the CLI of the app](mac-app.md#the-cli-of-the-app).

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
| `node scripts/app-screens.ts` | [How the screens look](#see-the-screens), by images for a person to read |
| `node scripts/app-accessibility.ts` | [That no page crashes](#walk-the-app-with-the-accessibility-on) with the system's accessibility on |
| `node scripts/try-app.ts` | The built app, [its processes and its CLI](#try-it) |

### See the screens

`node scripts/app-screens.ts` writes images of the app in `app/build/screens/`, outside git, in about 2 minutes. No window opens, and macOS asks for no permission.

1. Run it, with a part of a walk's name to see only some, such as `node scripts/app-screens.ts pt-BR-dark`.
2. Open `app/build/screens/index.html`, or the `sheet.png` of each walk, which has all its steps in one image.

- **What it shows.** Tests in `app/screens/` build the real widgets with a [false core](../../app/test/support/false_core.dart), then tap, type and press keys as a person would. Each step is an image, in both languages, light and dark, each theme, the smallest window and the largest text. The walk of a flow goes back from its second page to the first. For the Integrations screen, [invented reports](../../app/test/support/false_report.dart) have 1, 5 and 200 repositories, 3 organizations, and each state.
- **What fails it.** Text that is cut, or a widget that does not fit. Nothing compares the images with earlier ones: whoever changes a screen looks at them.
- **What it does not show.** The window's title bar, the Mac's own drawing of text, and VoiceOver. Look at those in [the built app](#build-it).

> [!IMPORTANT]
> No code of the app may export what its window shows, since the window can show what a person keeps to themselves. The images come only from Flutter's test tool, which no build has. A test looks for such code in `app/lib/` and `app/macos/`.

### Walk the app with the accessibility on

`node scripts/app-accessibility.ts` presses the buttons of every page in a real window, as it is with a screen reader on, and fails if the app crashes. [That crash](mac-app.md#a-field-is-never-disabled) is one that `flutter test` cannot see. It takes about 2 minutes: one to build, and one with a window that opens, works by itself and closes.

- **It never touches the app or a vault.** It builds a copy in a temporary directory, with another identifier and without the core, the sandbox and the broker, and deletes it at the end. No account or permission is needed.
- **What it walks.** `app/accessibility/walk.dart` goes through the flows of the Vault screen, with wrong and right passwords, and the Integrations screen: a check that is stopped, one that ends, diagram, list, the page of each unit, a vault that locks under a page and under a check, and a check that unlocks it first. The core and the reports are false.
- **What fails it.** A crash, an error in Dart, a button that is not there, the accessibility not being on, or 3 minutes. It prints the last buttons pressed.
- **What it does not show.** [What VoiceOver says](mac-app-trials.md#on-any-mac). It reads no name, and presses by code instead of by the keyboard.

Whoever adds a page adds it to the walk. No build of the app has any of this: a build starts at `app/lib/main.dart`, and the change that turns the accessibility on is made only in the copy.

> [!NOTE]
> After a crash, macOS keeps a report in `~/Library/Logs/DiagnosticReports`, and may show a message.

### Try it

`scripts/try-app.ts` opens the development build and checks [its processes, its broker and its CLI](mac-app.md#what-the-trials-of-the-base-showed). It takes about 40 seconds, during which the app opens and closes many times.

- It makes a false vault in the development build's container, and deletes it with the log at the end. It does not start if a vault is there, or if the app is open.
- It creates a vault, types a wrong password, unlocks and changes the password in the app's own child process. Nothing outside the app can drive its window, so a copy of the app gets a small program in the window's place, `app/macos/Trial/main.swift`. The rest of the copy is the app's, in the same sandbox.
- It ends the app by a crash once, and starts its Node.js where it cannot run. So macOS may show a message, and keeps a report of each in `~/Library/Logs/DiagnosticReports`.
- Two containers stay in `~/Library/Containers`, `dev.codenergy.codeman.development` and the same with `.cli`. Only the Finder can delete them.

What needs a hand: a password typed in the real window, and [sleep](mac-app-trials.md#on-any-mac).

## The Flutter project

- **One package from pub.dev,** `material_ui`, at an exact version. Flutter 3.50 [deprecated its own Material](../web/flutter/migrate-to-standalone-material-ui-and-cupertino-ui-packages.md) in its favor. `pubspec.lock` pins the two that it brings. [Their audit](../development/dependencies.md#the-mac-app) comes before any change. The rules of the analyzer are written in `analysis_options.yaml`.
- **Files shared with the core.** `sentences.json` and `catalogue.json`, in `app/assets/`, are links to the ones in `src/operator/` and `src/operator/doctor/`. The build puts a copy of each in the app.
- **What Xcode builds alone** has the development identifier. Only the script gives a release its own.

### The fonts

Both are files in `app/fonts/`, with their licenses, which the build adds to the app's list of licenses.

| File | What it is |
| --- | --- |
| `LibreFranklin.ttf` | Libre Franklin, as [Google Fonts has it](../web/google-fonts/fonts-ofl-librefranklin-at-e2332cf.md), under another file name |
| `MaterialSymbols.ttf` | A part of [Material Symbols](../web/google-fonts/material-design-icons-readme-md-at-10ecc14.md), outlined, with only the icons that `app/lib/symbols.dart` names |

To add an icon:

1. Find it in [Google's list](https://fonts.google.com/icons), and add its name and code to `app/lib/symbols.dart`.
2. Run `node scripts/app-symbols.ts`. It downloads the whole font at a pinned commit, checks its SHA-256, and cuts it with `font-subset`, the tool that Flutter has for this. The same icons always give the same bytes.

A test fails when the file and the list differ.
