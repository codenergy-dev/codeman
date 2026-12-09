---
title: PyTorch
url: https://download.pytorch.org/whl/
created_at: 2026-12-08T21:00:22-03:00
updated_at: 2026-12-08T21:00:22-03:00
---

# PyTorch

How to record PyTorch's wheel index, `download.pytorch.org/whl`, from which pods download torch's CPU and CUDA builds.

- **Source.** The index is a PEP 503 "simple" repository: `https://download.pytorch.org/whl/<package>/` lists every build of a package, and `https://download.pytorch.org/whl/<variant>/<package>/` the builds of one variant, such as `cpu` or `cu132`. Each link carries the file's SHA-256 in its `#sha256=` fragment, `data-core-metadata` (the SHA-256 of the wheel's metadata, served at the file's URL with `.metadata` appended) and `data-upload-time`. Read a wheel's `Requires-Dist` from that metadata file, never by downloading the wheel.
- **License.** The index's pages are data that PyTorch's release tooling writes, and a wheel's metadata is its maintainers' word. Record them in your own words, without `license`: the builds, hashes, dates and dependencies the repository relies on, each naming the link or field it comes from.
- **Title and URL.** The package and its version, such as "torch 2.15.0 on PyTorch's index"; the package's index page as `url`.

```sh
curl -fsS "https://download.pytorch.org/whl/torch/" | grep -o 'torch-2\.15\.0%2B[a-z0-9.]*-cp312-cp312-manylinux_2_28_x86_64\.whl#sha256=[0-9a-f]*'
curl -fsS "https://download-r2.pytorch.org/whl/cpu/torch-2.15.0%2Bcpu-cp312-cp312-manylinux_2_28_x86_64.whl.metadata" | grep '^Requires-Dist'
```

Then follow [Fetch Markdown](fetch-markdown.md) from step 3, for a page in your own words.
