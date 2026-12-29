---
title: "NIST Special Publication 800-38D: Recommendation for Block Cipher Modes of Operation: Galois/Counter Mode (GCM) and GMAC"
url: https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-38d.pdf
created_at: 2026-12-29T14:26:39-03:00
updated_at: 2026-12-29T14:26:39-03:00
tool: docs/web/tools/fetch-markdown.md
---

# NIST Special Publication 800-38D: Recommendation for Block Cipher Modes of Operation: Galois/Counter Mode (GCM) and GMAC

A PDF, in Codeman's words: only the rules for the nonce, which it calls the IV.

- **Uniqueness.** The same key must never encrypt twice with the same nonce. A repeat breaks the authentication as well as the secrecy (section 8, appendix A).
- **Random nonces.** A nonce may come from an approved random generator, with at least 96 random bits (section 8.2.2).
- **Limit.** With random nonces, one key encrypts at most 2^32 times, counting every program that uses the key (section 8.3).
