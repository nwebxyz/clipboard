# @clipboard/e2e

> Status: built — the happy suites (`disk`, `s3`), run as the last stage of CI.

Smoke tests for clipboard.now: anonymous people in real Chromium tabs, against the built web app, the API, Redis and
real storage (a local folder, or an S3-compatible bucket on RustFS). Every file sent is checked byte for byte, and
storage is checked to hold only ciphertext.

```sh
.ci/scripts/smoke.sh          # needs Docker: disk, then s3
.ci/scripts/smoke.sh disk     # one suite
```

CI runs them on every push to `main`, and on a pull request with the `smoke-tests` label.

See [CLAUDE.md](./CLAUDE.md) for what this package owns and its rules.
