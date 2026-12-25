# @clipboard/web

> Status: built. It runs against `services/api`, or on its own on the in-tab demo.

The clipboard.now web app (React + Vite). Deployed to Cloudflare Pages for the hosted version, or served from the `web` Docker target when self-hosting.

See [CLAUDE.md](./CLAUDE.md) for details and rules.

## Running it

From the repository root (Node 26 has no Yarn built in: see the [quick start](../../README.md#quick-start)):

```sh
yarn install
yarn codegen                                           # once, and after the contracts change
yarn workspace @clipboard/web dev                      # the demo, on http://localhost:5173
yarn workspace @clipboard/web test
VITE_API_URL=mock yarn workspace @clipboard/web build  # the demo as static files, in dist/
```

A build needs `VITE_API_URL`: the API's URL, a path on the page's own origin (`/`), or `mock`. See
[configuration](../../docs/configuration.md).

## The demo

With `VITE_API_URL=mock` (or unset, in `vite` dev), the app runs on an in-tab mock of the API and its storage
(`src/mock/`), with fake devices that join, invite and send: nothing leaves the tab. A build with a URL or a path
doesn't include it.

### What happens in it

The page is logged in as Sam, or logged out with `?user=anonymous`. The fake devices do this:

| When                              | What happens                                                                                                          |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| The page opens, logged in         | It's in Sam's iPhone's clipboard (a photo and a link) by itself. Work MacBook's clipboard waits: its owner is offline |
| You start a clipboard, logged in  | Sam's iPhone joins by itself. Home PC asks to join as a new device, for _Trust & accept_                              |
| You start a clipboard, logged out | Lychee asks to join with the code after 4 s                                                                           |
| You invite Kiwi (On this network) | Kiwi accepts after 2 s. Once you _Let in_, it downloads what you sent and sends back a text and a file                |
| You invite Plum (On this network) | Plum declines after 2 s, then invites you to its own clipboard                                                        |
| You type `ABC-000`                | Papaya's clipboard, where your request keeps waiting                                                                  |
| `ABC-001`                         | A clipboard that has closed                                                                                           |
| `ABC-002`                         | A full clipboard                                                                                                      |
| `ABC-003`                         | No clipboard with that code                                                                                           |
| Any other code                    | Papaya's clipboard, with a file, a secret and a big upload on its way. Papaya lets you in after 2 s                   |

More URL parameters, which combine (`/?user=anonymous&idle=2m`):

- `?idle=2m` and `?life=5m` set a clipboard's idle time and its lifetime, so it gets to "Closing soon" without a
  long wait: a whole number of `s`, `m` or `h`, up to a day.
- `?network=busy` takes this network as holding as many streams as it may, so the page shows the network busy.

The demo keeps its device in IndexedDB, apart from a real one, so a reload keeps it. Everything else starts again.

### What the mock leaves out

The mock follows the [docs](../../docs) but leaves these out on purpose:

- **No rate limits.**
- **No code cool-down that runs out:** a code that closed or was replaced stays closed for good, where the API
  gives it out again after `CLIPBOARD_CODE_COOLDOWN`. `ABC-001` is a scripted closed code.
- **No merging of fast events:** every change goes out at once, where the API sends at most one snapshot per
  second per stream.
- **No presence expiry and no pings:** a device is online exactly while its stream is open.
- **No second tab:** each tab runs a mock of its own, so tabs never see each other.
- **Small upload parts,** each taking a moment, so progress bars move.
- **Closed clipboards are never forgotten.**
- **Same network means the exact IP:** invites (and "On this network") don't group IPv6 addresses by `/64`.
- **Device records are checked only in the device calls**, not on every call.
- **The stream limit only through its URL parameter** (`?network=busy`).
