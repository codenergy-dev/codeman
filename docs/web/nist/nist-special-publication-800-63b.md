---
title: "NIST Special Publication 800-63B"
url: https://pages.nist.gov/800-63-4/sp800-63b.html
created_at: 2026-12-29T14:26:39-03:00
updated_at: 2026-12-29T14:26:39-03:00
tool: docs/web/tools/fetch-markdown.md
---

# NIST Special Publication 800-63B

Revision 4 of NIST's guidelines on authentication, in Codeman's words: only the rules for passwords.

- **Length.** A password that is the only factor has at least 15 characters. A maximum, if any, is at least 64. Each Unicode code point counts as one character ("Password Verifiers").
- **No composition rules**, such as a digit or a symbol, no periodic change, and no hint ("Password Verifiers").
- **Unicode.** Normalize with NFC before hashing ("Password Verifiers").
- **Blocklist.** Refuse common, expected or leaked passwords, the service's own name among them, and say why. A very large list adds little ("Password Verifiers").
- **Password managers.** Allow them, and pasting ("Password Verifiers").
- **Offline guessing** calls for passwords far stronger than those that only resist guessing online ("Strength of Passwords", "Length").
