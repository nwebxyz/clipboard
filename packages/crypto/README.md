# @clipboard/crypto

> Status: built — the item envelope, key wrapping, key pairs, check code, device IDs and signatures, on WebCrypto alone. The trusted devices list and key storage aren't this package's: each app keeps its own.

End-to-end encryption for clipboard.now, shared by every client. The server and storage only ever see ciphertext.

The exact bytes are in the [wire format](../../docs/transfer-protocol.md#wire-format-and-test-vectors). Every client must pass the test vectors in [`vectors/v1.json`](./vectors/v1.json).

```sh
yarn workspace @clipboard/crypto test      # includes the test vectors
yarn workspace @clipboard/crypto vectors   # makes vectors/v1.json again (only to add vectors)
```

See [CLAUDE.md](./CLAUDE.md) for what this package owns and its rules.
