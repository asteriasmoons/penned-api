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

## Document Actions And Native Sync

Document actions execute on the server; the native sync feed imports their
results into the app. A successful action response does not prove that the
device has imported the resulting document. Pending native record uploads run
before downloads, so a rejected upload can prevent the new document appearing.

The backend registered editor schema must follow the shipped editor's actual
schema. Checklist appearance is persisted as `checklistAppearance` on both
`taskList` and `taskItem`, including null defaults. These registered attributes
must not be discarded or treated as unknown. The Builder's existing
`templates/editor/export-schema.cjs` extracts them from the editor bundle;
verify that its SHA-256 matches the native shipped bundle. Preserve the
backend's existing hard-break compatibility and automation-button overrides
when applying an incremental schema update.

`tests/action-document-sync.test.mjs` reproduces Create Document while an
unrelated native checklist update is pending, then commits that update, pulls
the created document and acknowledges the feed. Unknown, unregistered
attributes must still be rejected. Do not delete the outbox or loosen generic
content validation to work around schema drift.
