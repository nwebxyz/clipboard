# @clipboard/e2e — smoke tests

> Status: built. The happy suites, `disk` and `s3`, run as the last stage of CI.

## Purpose

Checks the whole product the way people use it: anonymous people in real Chromium tabs, against the built web app,
the API, Redis and real storage. Unit and integration tests check the parts; these check that the parts work
together, end to end and encrypted, on each storage driver.

## Owns

- `tests/happy/`: what someone does on a normal day (start a clipboard, join, approve or reject, send files, text and
  secrets, send back, delete, remove a member, close, Extend). Runs on every push to `main`, and on a pull request
  with the `smoke-tests` label.
- `src/`: `Person` (one browser context, so one anonymous device; finds things by labels, button names and card
  text), the `people(n)` fixture (it names them "Person 1" to "Person n": two drawn fruit names clash 1 time in 44),
  test files with a plaintext marker, the storage inspectors, and the UI's messages.
- `env/<suite>.env`: the API's settings for each suite, read by `node --env-file`, and by the tests through
  `loadServerConfig`, so they and the API agree.
- `compose.yml`: what the suites run against, apart from the API and the web app: Redis, and RustFS for `s3`.
- `scripts/setup-s3.ts`: sets up the `s3` suite's bucket the way [docs/items.md](../docs/items.md#setting-up-a-bucket)
  tells operators to.
- The runner is [`.ci/scripts/smoke.sh`](../.ci/scripts/smoke.sh); see [.ci/CLAUDE.md](../.ci/CLAUDE.md).

There's **no GCS suite**. The GCS driver has its unit tests, and the browser side of a bucket (signed URLs, CORS,
uploading parts straight to it) is the same as for S3, which the `s3` suite covers. A fake GCS server would need the
XML multipart API the driver uses, which the usual fakes don't have. A check against a real bucket is a follow-up.

## Must not

- Use the demo (`VITE_API_URL=mock`). `page.spec.ts` fails if the page shows the demo label.
- Share ports or a compose project with the development stack: the smoke tests use `clipboard-smoke` and ports
  16379 (Redis), 19000 (RustFS), 18080 (API) and 15173 (web), so a run leaves a running dev stack alone.
- Hold real credentials. The RustFS keys are throwaway values for a local container.
- Depend on one test's leftovers in another. Tests run one at a time against one API, and earlier tests' clipboards
  may still be open, so a test looks only at its own clipboard (in storage too: by its clipboard ID).
- Wait out real lifetimes. Extend is checked by the countdown going back to the full idle time, not by waiting
  10 minutes.

## May depend on

`@clipboard/config` (its server entry, to read the suite's env as the API does), `@playwright/test`, and
`@aws-sdk/client-s3` for the S3 inspector and bucket setup. Not the apps' or the API's source: the tests drive the
built app through the browser, as people do.

## Commands

```sh
.ci/scripts/smoke.sh                      # disk, then s3 (needs Docker)
.ci/scripts/smoke.sh disk                 # one suite
.ci/scripts/smoke.sh disk -- -g "Extend"  # Playwright arguments after --
yarn workspace @clipboard/e2e typecheck   # also part of yarn typecheck
```

`SMOKE_TESTS` (a glob under `tests/`, default `happy/**/*.spec.ts`) picks the test files. After a failure, the HTML
report is in `e2e/playwright-report/<suite>`, traces and screenshots in `e2e/test-results/<suite>`, and the API's and
web app's logs in `e2e/.logs`.

## Env vars

Read by the tests, set by `smoke.sh`; none of them are the product's:

| Variable         | Meaning                                            |
| ---------------- | -------------------------------------------------- |
| `SMOKE_ENV_FILE` | The suite's env file (default `e2e/env/disk.env`)  |
| `SMOKE_WEB_URL`  | In the env file: where the built web app is served |
| `SMOKE_TESTS`    | Which test files to run, as a glob under `tests/`  |

## Conventions

- Find things as a person does: by label, button name or visible text. A CSS class only where the page has nothing
  better (the check code's `.sid`, the countdown).
- Every download is compared to its source by SHA-256, and stored blobs are searched for the files' plaintext marker.
- A new test needs to have failed once: break the step it checks (skip the click, compare the wrong file) and see it
  fail before you trust it.
- One worker and no retries: a flaky smoke test is a bug, in the test or the product.
