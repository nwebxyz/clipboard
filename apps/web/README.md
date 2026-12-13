# @clipboard/web

> Status: planned — not implemented yet.

The clipboard.now web app (React + Vite). Deployed to Cloudflare Pages for the hosted version, or served from the `web` Docker target when self-hosting.

See [CLAUDE.md](./CLAUDE.md) for details and rules.

## The demo

With `VITE_API_URL=mock` (or unset, in `vite` dev), the app runs on an in-tab mock of the API and its storage
(`src/mock/`), with fake devices that join, invite and send: nothing leaves the tab. A build with a URL or a path
doesn't include it.

### What the mock leaves out

The mock follows the [docs](../../docs) but leaves these out on purpose:

- **No rate limits.**
- **No code cool-down that runs out:** a code that closed or was replaced stays closed for good, where the API
  gives it out again after `CLIPBOARD_CODE_COOLDOWN`. `ABC-001` is a scripted closed code.
- **No merging of fast events:** every change goes out at once, where the API sends at most one snapshot per
  second per stream.
- **No presence expiry:** a device is online exactly while its stream is open.
- **No second tab:** each tab runs a mock of its own, so tabs never see each other.
- **Small upload parts,** each taking a moment, so progress bars move.
- **Closed clipboards are never forgotten.**
- **Same network means the exact IP:** invites (and "On this network") don't group IPv6 addresses by `/64`.
- **Device records are checked only in the device calls**, not on every call.
- **The stream limit only through its URL parameter** (`?network=busy`).
