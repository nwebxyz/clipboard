# @clipboard/proto — contracts

The **source of truth for every API and every stored data shape** in clipboard.now. All communication between
clients (web, mobile) and services uses ConnectRPC with the messages defined here, and every database document
(PostgreSQL or MongoDB) and cached value (Redis) is a Protobuf message defined here too.

TypeScript code is generated into [`@clipboard/proto-gen`](../proto-gen/CLAUDE.md). Never hand-edit generated
code; change the `.proto` and regenerate.

## Commands

```sh
yarn workspace @clipboard/proto lint       # buf lint (runs in CI)
yarn workspace @clipboard/proto breaking   # buf breaking against origin/main or main (runs in CI on PRs)
yarn codegen                               # from repo root: regenerate packages/proto-gen/src/gen
```

## Layout

```
packages/proto/
  buf.yaml               lint + breaking config (every lint exception is explained there)
  buf.gen.yaml           codegen: protoc-gen-es (v2), target=ts → ../proto-gen/src/gen
  scripts/buf.sh         runs buf, or skips while there are no .proto files
  clipboard/
    <domain>/v1/*.proto  package clipboard.<domain>.v1
    account/v1/account.proto
    device/v1/device.proto, errors.proto, presence.proto, public_service.proto, auth_service.proto
    clipboard/v1/clipboard.proto, errors.proto, public_service.proto
    stream/v1/stream.proto, errors.proto, public_service.proto
```

`lint` and `codegen` skip only while the package has no `.proto` files (`scripts/buf.sh`); `breaking` skips while
`main` has none.

Domains (create the rest when their feature is built, not before):

| Domain      | Owns                                                                             |
| ----------- | -------------------------------------------------------------------------------- |
| `account`   | Logged-in user, tier                                                             |
| `device`    | Registered devices, device info (type, OS, client, name), signing keys, presence |
| `clipboard` | Clipboards, members, invites, code and link join requests, approval, events      |
| `stream`    | The one live stream per tab: presence, clipboard and item events                 |
| `item`      | Items (file / text / image / secret), wrapped keys, upload and download URLs     |

A domain's database records live in that domain (e.g. the `DeviceRecord` record is in `device/v1/device.proto`).

## Rules

### 1. Proto3 only

Every file starts with `syntax = "proto3";`. No proto2, no editions.

### 2. Mark nullable fields with `optional`

Use `optional` whenever "not set" must be distinguishable from the zero value (`""`, `0`, `false`). This is
encouraged by default for scalar fields that can be absent.

```protobuf
message UpdateDeviceRequest {
  string id = 1;
  optional string name = 2;   // correct: absent (keep the name) ≠ empty string
}
```

Message-typed fields already have presence; don't add `optional` to them.

### 3. Avoid shared files; use Google well-known types

Each domain is self-contained. Don't create a `common` package for convenience: a little duplication between
domains beats coupling every domain to one shared file. Importing another domain is allowed only when you
really reuse its entity (e.g. `transfer` referencing `device.v1.Device`), not for small helpers.

Write a type from another package with a leading dot (`.clipboard.device.v1.DeviceInfo`). Because one package
is `clipboard.clipboard.v1`, a bare `clipboard.device.v1.DeviceInfo` resolves `clipboard` to that package and
doesn't compile.

Google's well-known types are standard and always allowed — prefer them:

- `google.protobuf.Timestamp` for every date-time
- `google.protobuf.Duration` for durations (lifetimes, TTLs)

```protobuf
import "google/protobuf/timestamp.proto";

message UploadUrl {
  google.protobuf.Timestamp expires_at = 5;   // correct
  int64 expires_at_ms = 6;                    // wrong: use Timestamp
}
```

### 4. Package and file naming

- Directory `clipboard/<domain>/v1/`, package `clipboard.<domain>.v1`.
- Each domain has up to two services, split by who may call them: `Public<Domain>Service` (anyone, logged in
  or not) and `Auth<Domain>Service` (logged-in users only), e.g. `PublicClipboardService`, `AuthDeviceService`.
  Put them in `public_service.proto` and `auth_service.proto`. Never mix public and authenticated RPCs in one
  service; the API mounts and checks them by this split (see
  [services/api/CLAUDE.md](../../services/api/CLAUDE.md#authentication)).
- Fields are `lower_snake_case`.

### 5. Enums

Values are prefixed with the enum name in `UPPER_SNAKE_CASE` (proto3 enum values are package-scoped, so
unprefixed values collide). When the zero value means "unknown/empty", suffix it `_UNKNOWN`, never
`_UNSPECIFIED`. A meaningful first member is fine as zero.

```protobuf
enum Type {
  TYPE_UNKNOWN = 0;    // correct
  TYPE_DESKTOP = 1;
  TYPE_MOBILE = 2;
}

enum Type {
  DESKTOP = 0;         // wrong: no prefix (buf lint fails)
}
```

### 6. Nested types

Don't repeat the parent's name, and nest a type in the message that directly uses it.

```protobuf
message DeviceInfo {
  enum Type { TYPE_UNKNOWN = 0; TYPE_DESKTOP = 1; }   // correct: DeviceInfo.Type
  enum DeviceType { ... }                             // wrong: repeats parent name
}
```

### 7. RPC naming

| Kind                    | RPC                     | Request                       | Response                 |
| ----------------------- | ----------------------- | ----------------------------- | ------------------------ |
| List                    | `Get<Items>`            | `<Items>Request`              | `<Items>Response`        |
| Single item by id       | `Get<Item>`             | `<Item>Request` (`string id`) | `<Item>` (entity itself) |
| Single item, custom out | `Get<Item>`             | `<Item>Request`               | `<Item>Response`         |
| Mutations               | `Create/Update/Delete…` | `<Verb><Item>Request`         | entity or small response |

- Never prefix message names with `Get` — the verb belongs to the RPC.
- There is no shared `Id` message: single-item RPCs take a small request message of their own domain.
- Filter fields are `repeated` wherever multi-select makes sense (`repeated DeviceInfo.Type types`).

### 8. Stored entities

- Every database record and Redis value is a message here. The one exception is plain counters and indexes of
  IDs: a rate-limit counter, a per-IP stream count, a set or sorted set of IDs (such as the blob expiry index).
  Those stay plain Redis numbers and sets, and the doc that adds one says what it holds.
- Stored entities that users create or change carry `google.protobuf.Timestamp created_at` and `updated_at`.
- Expiring items carry `google.protobuf.Timestamp expires_at`.
- **How a message is stored** in the database (PostgreSQL or MongoDB): fields named as in the proto (snake_case);
  the message's `id` is the primary key in PostgreSQL and `_id` in MongoDB; `google.protobuf.Timestamp` fields are
  native dates (`timestamptz`, BSON date); enums are stored by value name (`tier: "TIER_PAID"`). Systems outside
  this repo that write a record (the payments system writes `User.tier`) use the same form.

### 9. ConnectRPC, not REST

- Do **not** add `google.api.http` annotations; ConnectRPC serves every RPC over HTTP already.
- Browsers support unary and server-streaming only. Never design a flow that needs bidi or client streaming
  from the web app; use a server-streaming subscription plus unary sends.

### 10. Compatibility

- Never reuse or renumber a field number; `reserved` removed numbers and names.
- `buf breaking` runs in CI against `main`. A breaking change needs a new `v2` package, not an edit.
- **Until the first release only**, a breaking change may be made in place when the PR says why and carries the
  `proto-breaking-allowed` label, which lets the check pass while still listing what breaks (see [.ci/CLAUDE.md](../../.ci/CLAUDE.md)).
  Nothing is built on the contracts yet, so a removed field or enum value is deleted, not `reserved`, and the
  numbers after it may close the gap.

### 11. Errors the client acts on

When a client must react differently to errors with the same code, the domain defines `<Domain>Error` with a
nested `Reason` enum in `<domain>/v1/errors.proto`. The API attaches it as a ConnectRPC error detail, and clients
switch on the reason, never on the message text. A bare `resource_exhausted` without a detail always means "rate
limited", in every domain: the person retries what they asked for, and the tab sends its own background steps again
later.

Refusals the operator turns on for the whole API (a blocked IP, anonymous creation switched off) aren't any
domain's: they use the shared `clipboard.access.v1.AccessError`, which any RPC may return and clients handle in one
place before any domain error.

```protobuf
message DeviceError {
  Reason reason = 1;
  enum Reason {
    REASON_UNKNOWN = 0;
    REASON_DEVICE_LIMIT = 1;   // resource_exhausted: the account has too many devices
  }
}
```

### 12. The caller is never a field

No request carries the caller's own user ID or device ID. The API gets the user from the login token and the
device from the `x-device-secret` header (see [docs/devices.md](../../docs/devices.md)). The ID of a **target**
device (one to rename, remove or invite) is a normal field, even when it's the caller's own.
