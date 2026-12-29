---
title: "node: doc/api/cli.md at ce7aaf1"
url: https://github.com/nodejs/node/blob/ce7aaf1cee78b8cf0ce17364260535c418d3ed26/doc/api/cli.md
created_at: 2026-12-29T14:26:08-03:00
updated_at: 2026-12-29T14:26:08-03:00
tool: docs/web/tools/github-repositories.md
---

# node: doc/api/cli.md at ce7aaf1

Node.js's command-line docs at the commit of the tag `v24.22.1`, in Codeman's words: the file is over 30 KB. Only what can change or expose a running process is recorded. The options that choose the CA store are in the [page at v24.21.0](node-doc-api-cli-md-at-955266b.md).

- **`NODE_OPTIONS`:** command-line options read from the environment before those of the command line. Among the allowed ones are `--require`, `--import` and `--experimental-loader`, which load code; `--inspect` and its variants; `--tls-keylog`, `--openssl-config`, `--use-env-proxy`, `--use-openssl-ca` and `--use-system-ca`; and the `--report-*`, `--heap-prof` and `--heapsnapshot-signal` families, which write files ("`NODE_OPTIONS=options...`").
- **`--disable-sigusr1`:** stable since v24.8.0. Without it, sending `SIGUSR1` to a Node.js process starts a debugging session ("`--disable-sigusr1`", "`--inspect-port`").
- **`--permission`:** stable. It restricts the file system, child processes, worker threads, native addons, WASI and OpenSSL's STORE loaders, each given back by its `--allow-*` option ("`--permission`").
- **`NODE_TLS_REJECT_UNAUTHORIZED=0`:** turns certificate validation off ("`NODE_TLS_REJECT_UNAUTHORIZED=value`").
- **`NODE_USE_ENV_PROXY=1`** and `--use-env-proxy`: send requests through the proxy that `HTTP_PROXY` and `HTTPS_PROXY` name ("`NODE_USE_ENV_PROXY=1`").
- **`NODE_USE_SYSTEM_CA=1`:** trusts the system's CA store too ("`NODE_USE_SYSTEM_CA=1`").
- **`--tls-keylog=file`:** writes TLS key material to a file, with which the traffic can be decrypted ("`--tls-keylog=file`").
- **`NODE_PATH`:** adds directories to the module search path ("`NODE_PATH=path[:…]`").
- **`NODE_V8_COVERAGE=dir`:** writes coverage and source maps to a directory, and passes itself on to child processes ("`NODE_V8_COVERAGE=dir`").
- **`OPENSSL_CONF`:** the OpenSSL configuration file read at start, unless `--openssl-config` names one ("`--openssl-config=file`").
