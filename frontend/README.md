# Tax Tracker frontend

The React app calculates federal tax and withholding locally. See the [project README](../README.md) for setup, product scope, and the Cloudflare release command.

- `src/lib/calculations` owns tax, withholding, projections, and pay-period decisions. Those functions take explicit inputs and have no browser storage or transport effects.
- `src/lib/storage` owns IndexedDB, record validation, CSV ingestion, and backup restore.
- `src/lib/api/client.ts` connects screens to the local storage and calculation functions. It does not send calculation requests.
- `e2e` checks the built app via the Cloudflare local runtime using disposable browser profiles.
