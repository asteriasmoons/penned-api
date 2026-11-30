# Connect Release Configuration

## Activated Routes

The production Connect release registers 103 implemented external operations in
`src/api/routes.json`, with the same operations enabled in
`src/auth/policies.json`. Existing key authentication, Space boundaries,
category permissions, rate limits, idempotency and revision checks are unchanged.
The seven native-only operations and the publication-read operation requiring
the missing publishing authority bridge remain disabled.

Route activation is an explicitly reviewed production release configuration.
The Builder's review output intentionally starts with routes disabled. When
applying regenerated backend files, preserve the reviewed route/policy pairs;
do not indiscriminately enable new operations or native-only routes. Rebuild
and run the Connect release tests before approving new release hashes.

## Railway Variables

Both services must match `deployment/profiles.json`'s `connect` profile.
In particular, `NATIVE_MIGRATION_ENABLED=false` does not disable native sync;
`NATIVE_SYNC_ENABLED` remains true. Do not disable worker flags to bypass the
profile or startup checks.

The API service additionally requires:

```env
CONNECT_DOCS_ORIGIN=https://api.penned.im
CONNECT_API_ORIGIN=https://api.penned.im
```

These are HTTPS origins without a `/docs` path. Documentation is served by the
API under `/docs/`; the private worker does not serve it.

## Verification And Deployment

Run `npm test` with disposable test database configuration. The Connect release
tests check nonempty registration, matching policies, eligible async operations,
generated documentation, complete native/Connect route registration and rejection
of anonymous requests to every enabled external operation.

After reviewing every changed release input, refresh the complete SHA-256 map
in `deployment/release-approval.json` using `requiredReleaseFiles` from
`scripts/release-integrity.mjs`. Record the actual verification results, then run
`npm run deploy:check:artifacts` and `node scripts/verify-ci.mjs`. Commit and push
the approved files to the connected branch. A code change requires a fresh build,
not a redeployment of an older image.

Confirm both new deployment IDs reach `SUCCESS`, the API's `/health` and `/ready`
return 200, and worker startup and job logs are healthy. An old deployment
remaining online does not prove the new release succeeded. Keep the API's
approved migration pre-deploy and the worker's read-only schema check enabled.
