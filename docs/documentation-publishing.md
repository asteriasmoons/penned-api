# Penned Documentation Publishing Engine

## Delivery Scope

The canonical engine lives in `penned-api-builder`. Its documentation-owned sources are integrated into `penned-api` using a narrowly scoped refresh command. The backend build publishes a populated website and exports from the actual route registry, handler validators, response contracts, permission catalog, registered editor schema and authored educational content.

The delivered registry has 116 enabled HTTP operations: 103 resource/metadata operations and 13 existing Penned Shortcut service operations. The deferred publication-state operation remains disabled. Private account, device, migration and synchronization protocols are not public documentation. Apple Shortcuts instructions remain a separate generator concern.

Generation currently produces 192 pages across 14 resource groups. Counts are derived, not hard-coded acceptance criteria. `dist/documentation/coverage.json` is authoritative for each regeneration.

No production deployment, Railway variable change, database reset, iOS build, test run or device interaction is performed by the documentation refresh or generator.

## Why Old Links Expired

Previously, opening Docs issued a 120-second launch ticket, redeemed it for a random `/docs/view/UUID` address and granted a browser cookie for 30 minutes. Every human-facing page required that browser session. Later launches deleted expired views. A bookmark therefore became an `invalid_documentation_session` JSON response even though the instructional content was not private.

That browser session is no longer the identity or lifetime of documentation content.

## Access Architecture

### Public instructional documentation

`/docs` and its guide/reference/model/tutorial/workflow/error pages require no cookie, ticket, native account session or integration key. A public page request does not query PostgreSQL. Public content contains contracts and illustrative placeholders, never private records, connection names or real credentials.

These addresses survive browser closure, app restart, deployment and expiry of a one-time handoff. They use normal server-rendered links and heading fragments, so bookmarks, multiple tabs and browser back/forward navigation work without a client routing session.

### Private connection context

New authenticated documentation addresses have this form:

```text
/docs/connections/CONNECTION_ID/keys/KEY_ID
/docs/connections/CONNECTION_ID/keys/KEY_ID/reference/documents/create
```

Connection and key IDs are non-secret identities, not bearer credentials. A separate random browser secret is hashed in `connect_doc_views` and kept in a Secure, HttpOnly, SameSite=Strict cookie scoped to that connection/key documentation path. The cookie is refreshed with a 400-day Max-Age during authorized visits. Browser retention limits and explicit cookie deletion are not bypassed.

The database browser identity is not rejected merely because an arbitrary documentation timer elapsed. Every private access still checks the current account, library, connection, key digest, Space and originating device. Key rotation, key/connection revocation, device revocation, account deactivation and Space archival still invalidate the corresponding private access. No API secret is stored in the URL or browser local storage.

One-time tickets still expire after 120 seconds and are consumed only once. They establish initial authentication and then redirect to the stable address. They do not control public reading. Unused expired handoffs can be cleaned up; authenticated views are not deleted by the old expiration cleanup.

If cookies have been cleared or authority has been revoked, the stable address remains a readable public-reference fallback with an explanation and recovery navigation. To restore private context, open Docs for that key in Penned again. This explicit handoff is necessary when the browser no longer possesses any valid credential; it is not an expired public documentation URL. Private downloads require valid context and offer an HTML recovery page if unavailable.

### Live execution

The existing resource playground keeps its separate execution path. It validates the Origin and request marker, rechecks browser/key authority, admits the selected key through existing usage/rate accounting, validates the operation and target parameters, and calls the same authorized dispatcher in the same locked transaction as before. It does not accept arbitrary URL forwarding. Binary responses remain download-only.

An old page cannot retain an operation after its grants are removed: execution checks current grants again. Persistent reading does not make a revoked key executable.

The Penned Shortcut HTTP service is not silently routed through the resource dispatcher. It retains its existing origin-level `/v1/shortcuts` and `/v1/shortcut-executions` addresses, `If-Match` revision headers, execution result semantics and native service authorization. Its pages provide accurate copyable HTTP examples rather than an unsupported playground adapter.

Public documentation registration is independent of `CONNECT_ENABLED`. `CONNECT_DOCS_ENABLED` still controls whether this deployment serves documentation. Playground and execution-worker flags still require Connect execution to be enabled. No flags are changed automatically.

## Permanent Routes

| Address | Content |
| --- | --- |
| `/docs` | Homepage and entry points |
| `/docs/getting-started` | First request, connection/key setup and troubleshooting |
| `/docs/authentication` | Secrets, headers, rotation, revocation and documentation access |
| `/docs/permissions` | Explicit category modes, dependencies and conditional readback |
| `/docs/concepts` | Resource relationships and identity conventions |
| `/docs/guides` | Resource and implementation guides |
| `/docs/reference` | All enabled public operations |
| `/docs/reference/documents/create` | Individually authored endpoint page |
| `/docs/tutorials` | Complete request sequences with prerequisites and recovery |
| `/docs/workflows` | Multi-endpoint implementation recipes |
| `/docs/data-models` | Request/response, permission and editor models |
| `/docs/errors` | Source-traced codes and authored recovery guidance |
| `/docs/glossary` | Plain-language definitions with stable heading links |
| `/docs/faq` | Common integration questions |
| `/docs/changelog` | Actual current contract fingerprint and version information |
| `/docs/exports` | Download formats |

The same route suffixes work under an authorized connection/key base. Legacy `/docs/view/UUID` routes and their `/resource/SLUG`, `/guide/SLUG` and export suffixes remain recognized. Expired legacy context falls back to readable documentation rather than raw session JSON. Existing `/docs/key-contract?format=...` and native `docs-launch` / `ai-bundle` routes are preserved.

Endpoint slugs are authored independently of display titles. Change prose without changing slugs. If a route must intentionally change, preserve the old address with an explicit alias in the browsing resolver; do not recycle it for a different operation. Removed/disabled operations produce a navigable HTML unavailable page rather than an invented endpoint.

## Canonical Sources

| File in Builder | Responsibility |
| --- | --- |
| `templates/backend/documentation-content.ts` | Individual endpoint titles, stable slugs, overviews/use cases; resource models; field explanations; error recovery |
| `templates/backend/documentation-guides.ts` | Beginner guides, concepts, tutorials, workflow recipes, glossary and FAQ |
| `templates/backend/documentation-contract.ts` | Source-mapped response models and operation behavior/conditional grants; expanded task history and attachment descriptor models |
| `templates/backend/documentation-examples.ts` | cURL, raw HTTP, Swift, JavaScript, TypeScript, Python and shell examples; safe illustrative sampling |
| `templates/backend/documentation-human.ts` | Human-only field presentation, practical content catalog/recipes and guidance, separate from complete machine schemas |
| `templates/backend/documentation-publisher.ts` | Shared human page graph, cross-links, ordering, search index, coverage and readable Markdown; separate machine appendix |
| `templates/backend/documentation-website.ts` | Semantic server-rendered layout, navigation, breadcrumbs, table of contents, responsive property records, code controls and recovery pages; no schema explorer |
| `templates/backend/documentation-assets.ts` | Responsive design tokens, light/dark theme, accessible search, copy controls and persistent language preference |
| `templates/backend/documentation-policy.ts` | Permission-filtered operation/schema/examples; OpenAPI and Postman contracts |
| `templates/backend/documentation-service.ts` | One-time handoff, persistent private browser identity and current authority checks |
| `templates/backend/documentation-routes.ts` | Public pages/assets, private context, legacy routes, downloads, native bundle and secure resource playground |
| `templates/backend/documentation-playground-ui.ts` | Existing live request controls, reused rather than replaced |
| `templates/backend/documentation-playground-policy.ts` | Existing origin/marker/target validation, retained |
| `templates/documentation/playground.js` | Existing request execution, result formatting/copy/download controls, retained |
| `templates/documentation/brand.png` | Reused Penned bitmap branding |
| `templates/api/export-contracts.mjs` | Ingest actual validators/registry and produce all publication artifacts |
| `templates/api/documentation-source.mjs` | TypeScript declaration traversal for operation/shared service error paths |
| `templates/api/documentation-automation.mjs` | Ingest shared shortcut model interfaces; match all 13 actual registered service routes; validate practical definitions |
| `templates/api/preview-documentation.mjs` | Public-only local preview with no database or execution authority |
| `engine/documentation_install.py` | Documentation-only integration with a dry-run plan; leaves unrelated backend files intact |

`engine/documentation.py` still ingests the specification blueprint and keeps private native runbooks separate. Exact live documentation is published only after implemented handler validators and release-controlled registrations exist. Foundation generation must not claim a draft operation is enabled. `engine/backend.py` and `engine/api.py` carry the documentation dependencies, scripts and assets into fresh generated projects. `builder.py` exposes the refresh command.

The generated backend mirrors the `documentation-*.ts` files into `src/`, scripts into `scripts/`, and the asset into `src/api/`. Do not edit only those mirrors: future refreshes deliberately replace documentation-owned mirrors with canonical files.

`README.md` in each project links to this handbook. Backend `package.json` adds the documentation generation/preview commands and brand-asset copy while preserving its existing build steps; `package-lock.json` records the pinned Lucide dependency. The handbook itself is mirrored to backend `docs/documentation-publishing.md`. These are documentation integration changes, not replacements of the action or synchronization engines.

Two existing backend integration lines are changed narrowly: `src/server.ts` registers documentation separately from execution, and `src/infrastructure-policy.ts` separates the documentation gate from live execution gates. The refresh command checks their expected forms and refuses unknown upstream forms rather than replacing entire files. Existing additions to those files are preserved.

## Regenerate and Apply Updates

From the Builder, inspect the integration plan first:

```shell
cd /Users/asteriasmoons/Desktop/penned-api-builder
python3 builder.py refresh-documentation penned
```

Apply documentation-owned updates:

```shell
python3 builder.py refresh-documentation penned --apply
```

Then generate from the implemented backend:

```shell
cd /Users/asteriasmoons/Desktop/penned-api
npm install
npm run docs:generate
```

`npm install` is needed only when dependency/package-lock changes require it. The added visual dependency is pinned `lucide-static`; the existing `marked` renderer is reused. `docs:generate` invokes the existing backend TypeScript build and artifact export. It does not run `npm test`, Xcode, native builds or device commands. This is a backend compilation/generation command, not an iOS build.

Generation fails when required documentation coverage is incomplete. Read:

```text
dist/documentation/coverage.json
dist/documentation/coverage.md
```

Do not weaken the coverage condition to publish missing material. Add the required canonical explanations or correct the actual contract mapping, refresh, and regenerate.

For a local, read-only website:

```shell
npm run docs:preview
```

The server binds only to `127.0.0.1`, defaults to port 4325, and advances to another available port if needed. It serves generated public material and exports, never private connection context or API execution. The printed URL is the current preview address. It does not require PostgreSQL or real credentials.

The documentation-only refresh does not replace `src/api/routes.json`, handlers, auth policies, native sync code, action implementations, migrations or deployment approval files. Use the existing release process for production. If the release gate requires new file hashes, review/verify the actual changed release files and regenerate the approval manifest through that process; do not bypass it or reuse stale hashes. Nothing here pushes or redeploys automatically.

## Generated Artifacts

| Artifact under `dist/documentation/` | Contents |
| --- | --- |
| `site.json` | Shared publication graph and search content |
| `coverage.json` / `coverage.md` | Operation/resource/page counts and explicit gaps |
| `website/docs/**/index.html` | Fully populated, server-rendered public pages |
| `website/docs/reference.css`, `site.js`, `brand.png` | Generated website assets |
| `website/docs/search-index.json` | Category/endpoint/property/guide/error/glossary search |
| `openapi.json` | Enabled public OpenAPI 3.1 contract |
| `postman.collection.json` | Enabled operations, readable names and safe credential variables |
| `reference.md` | Consolidated educational/reference material |
| `resources/*.md` | Resource-specific full references |
| `guides/**/index.md` | Generated guides, tutorials and workflows |
| `AGENT_INSTRUCTIONS.md`, `agent-contract.json` | Safe AI instructions, full enabled contracts, examples, educational context, editor schema and existing backend-capable action definitions |
| `llms.txt`, `llms-full.txt` | Discovery index and consolidated AI reference |
| `editor-schema.json` | Actual registered editor definitions |
| `openapi.draft.json`, `postman.draft.json`, `review.json` | Clearly separated review/deferred definitions, not public execution promises |

`dist/api/endpoint-contracts.json` remains the resource-validator export. The documentation catalog additionally includes the separately registered shortcut service. An unresolved disabled publishing-state model can appear in the draft review report without making it a live public endpoint; the enabled coverage report must remain complete.

Runtime connection-scoped downloads are assembled from the same graph after current grants filter operations, conditional request/response properties, practical examples, related operations and available readback. The native AI bundle retains its baseURL/permissions/operations/OpenAPI/editor structure and adds comprehensive context. It never inserts a secret. A write-only key does not receive protected document body data in a readback schema.

The generated HTML tree is a public publication artifact. The integrated backend remains the supported server for clean routes, authenticated context and execution. Do not upload private runbooks or a connection-specific downloaded bundle as public site assets.

## Extend the Engine

### Add or change an operation

1. Implement and register the actual operation through the existing canonical API machinery. Do not enable an endpoint solely to improve documentation counts.
2. Add an individual `operationStories` entry with a permanent slug, meaningful purpose and specific use case.
3. Ensure the validator exports its actual schema, query metadata and permission requirements. Add/update its source-mapped response model.
4. Add field explanations for every new nested public property. A generic conversion of an identifier into words is not a sufficient explanation.
5. Review conditional grants, readback, revisions, idempotency, async eligibility, transport and omitted-property behavior.
6. Provide practical coherent examples. The generator validates illustrative mutation bodies with the real handler validator. Domain authorization, record existence and ownership still require the caller's own data.
7. Add authored recovery text for new source-traced error codes. Dynamic downstream errors still need appropriate explicit mapping; source tracing is not proof that every possible provider/network failure is statically enumerable.
8. Refresh and regenerate; inspect coverage, links, navigation and exports.

The shortcut service adapter compares its documented method/path list with the actual tuple registry and fails on drift. Its model schemas derive from the shared TypeScript interfaces; actual saved-sequence validation also checks example definitions against the action registry. This prevents silently adding a service route without reference coverage.

### Add a guide or workflow

Use structured guide sections or a recipe with prerequisites, actual operation IDs, an explanation of the value passed to each next step, and recovery. Recipes disappear from a connection-scoped publication if the required operations are unavailable. Never manufacture an endpoint to complete a tutorial.

### Change design or components

Change the shared renderer/assets rather than generated HTML. Navigation, code examples, method badges, responsive property records, errors and downloads use the same components. Use Lucide icons and existing Penned branding. Language/theme preferences are the only values persisted by the website in local storage; credentials are not stored there.

The human website must not expose implementation schemas, including through expandable inspectors. Formatted content is a meaningful API value with practical recipes, not a recursively expanded table of editor properties. Complete definitions remain in OpenAPI, editor integration files and AI bundles. The full AI text export explicitly appends machine contracts; readable Markdown and search use only human content. The implementation report, file map, publishing rules and release/deployment commands are in Builder `Docs/Human-First-Documentation.md`, mirrored to backend `docs/human-first-documentation.md`.

The root element's `data-theme` stores the active palette. The theme button uses a separate `data-theme-toggle` marker, and its click listener targets `button[data-theme-toggle]` explicitly. Never attach the toggle through a bare `[data-theme]` selector after initializing the root palette: that selects `<html>` and makes bubbled page clicks toggle the entire site's theme. Ordinary content, navigation, search and code-copy clicks must not change the selected palette.

### Integrate dedicated Apple Shortcuts documentation

The website context exposes an independent `shortcutsURL` navigation slot. A dedicated generator can supply its own address there without adding Apple Shortcuts instructions to this site's page graph or AI bundle. The existing Penned Shortcut HTTP operations are a different implemented API surface and remain documented here.

## Coverage and Honest Validation Limits

Coverage checks all enabled operation entries, individual enrichment, resource guides, request/path/query/response descriptions (including nested references), response mappings, validator-accepted examples, seven example formats, permissions, authored source-traced errors, unique routes/headings and internal documentation links. Navigation is generated from that same page graph and enabled operation list.

A zero-gap report proves these generation invariants, not runtime correctness, legal revocation behavior in a deployed database, visual quality on every device, keyboard/screen-reader behavior or a successful production migration. TypeScript compilation is not an end-to-end test. No automated tests were run for this delivery because of the existing no-tests instruction. Production/browser/device authorization and visual interaction remain unconfirmed until explicitly checked through the normal release process.

No existing API key, resource grant, connection URL, action implementation, native selection/scrolling/drag interaction, hold duration, document formatting, autosave or synchronization implementation was intentionally changed. The unrelated pre-existing sync-route work and its test file were left untouched.
