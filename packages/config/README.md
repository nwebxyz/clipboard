# @clipboard/config

> Status: partly built — typed defaults (tier table, clipboard, item, presence and device limits), the browser's values and the contracts' bounds. The env schema comes with the API.

Typed configuration for clipboard.now: tier limits, clipboard timing and feature flags (such as login on/off), with their documented defaults. Where the open-source default and the suggested hosted value differ (the tier table and devices per account), the typed defaults hold the suggested hosted values, named `SUGGESTED_HOSTED_*`; the open-source defaults (items of up to 10 GB, other limits unlimited except one clipboard at a time for anonymous users) come with the env schema.

```sh
yarn workspace @clipboard/config test
yarn workspace @clipboard/config typecheck
```

See [CLAUDE.md](./CLAUDE.md) for what this package owns and its rules.
