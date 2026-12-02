# Human-First Documentation Implementation Report

## Publishing Standard

The website teaches developers how to use Penned. It does not display the
editor's implementation schema, even behind expandable controls. Complete
technical definitions belong in machine-readable downloads, not in instructional
pages, search results or the readable Markdown reference.

This is a presentation change. It does not change accepted requests, validators,
response contracts, supported content, authentication or API execution.

## What Changed

### Human-facing content

- Removed the endpoint schema explorer, recursive property inspectors and raw
  JSON Schema panels. They are not merely collapsed or hidden with CSS.
- Replaced recursive schema-to-table rendering with a separate human field
  projection. A formatted document or content block is explained as one meaningful
  value with a practical content example, not as hundreds of implementation rows.
- Kept useful API fields, required/optional information, types, accepted choices,
  limits, defaults and scalar examples. Short business objects, such as pagination,
  recurrence and batch-edit options, receive bounded, purpose-specific field groups.
- Stopped showing raw query schemas. Query fields now explain their meaning,
  supported choices, constraints and omission behavior.
- Replaced `/docs/data-models/editor` with a supported-content catalog. Its existing
  URL still works, but it no longer displays the registered editor definitions.
- Updated content, error and block-operation explanations to refer to practical
  requests and useful settings rather than telling readers to study editor internals.
- Added six finite content recipes: headings/captions, text formatting/links,
  lists/checklists, callouts/Grid Cards/toggles, tables, and code/separators.
  Additional guidance covers new versus existing block IDs, safe replacement,
  attachments, nested documents, collections and configured custom blocks/widgets.
- Classified all 56 currently registered content types as user-facing content or
  supporting structure. All eight registered text formats have guidance. A new
  type or format needs an explicit publishing decision rather than a schema dump.
- Retained permanent page routes and existing guide fragments when changing their
  visible headings. Old endpoint inspector fragments now land at the request
  fields; there is no inspector there.

### Machine-readable contracts

OpenAPI, registered editor definitions, endpoint contracts, catalog and Postman
exports are still generated from the original authoritative sources. The human
field projection never feeds a validator or machine contract exporter.

`agent-contract.json` retains complete operations, request/response definitions,
editor definitions and OpenAPI. Resource AI files retain complete operations.
`llms-full.txt` now explicitly appends the full request/response contracts and
registered editor definitions instead of relying on human pages to carry them.
The runtime full-AI download does the same **after** existing permission filtering;
the editor appendix is omitted when that connection lacks block access.

The readable `reference.md` and resource Markdown use the human presentation.
Machine files remain available through the existing download routes. The Downloads
page distinguishes readable guides from integration files; ordinary readers do
not need to open those files to follow a content recipe.

### Responsive property presentation

One shared Markdown table renderer covers request/response fields, parameters,
headers, permissions, errors and content catalogs across the platform.

On a narrow viewport or a content column of 660 pixels or less, each row becomes
a compact vertical property record. Field names lead the record; small type and
presence fields can share a row; descriptions and examples use its full width.
Every cell carries a visible mobile label derived from its column heading.
Table roles and column headings remain available to assistive technology.

The old minimum column widths no longer apply to these tables. Long values wrap
within their own cell. Code examples keep their own horizontal scrolling rather
than forcing the entire page sideways. Theme colors and existing typography,
spacing conventions, navigation and code controls are reused.

## Canonical Files and Integrated Mirrors

| Canonical Builder file | Backend mirror / reason |
| --- | --- |
| `templates/backend/documentation-human.ts` | New `src/documentation-human.ts`: human-only field projection, content catalog, formatting, recipes and practical explanations; separate from machine schemas |
| `templates/backend/documentation-publisher.ts` | `src/documentation-publisher.ts`: use human fields throughout endpoint/model pages, preserve route fragments, generate useful content pages and separate the machine appendix |
| `templates/backend/documentation-website.ts` | `src/documentation-website.ts`: remove schema inspectors; shared semantic table cells with mobile labels; expandable business field groups |
| `templates/backend/documentation-assets.ts` | `src/documentation-assets.ts`: compact responsive records and independently scrollable code; existing client JavaScript remains unchanged |
| `templates/backend/documentation-guides.ts` | `src/documentation-guides.ts`: practical content guidance and beginner-friendly references; optional stable section IDs |
| `templates/backend/documentation-routes.ts` | `src/documentation-routes.ts`: append complete contracts only to the existing full-AI text download; no authorization, route registration or execution changes |
| `templates/api/export-contracts.mjs` | `scripts/export-contracts.mjs`: full machine appendix, recipe validation and website publishing checks |
| `engine/documentation_install.py` | Refresh the new report along with existing documentation-owned sources |
| `engine/documentation.py` | Include this report in fresh generated backends |
| `Docs/Documentation-Publishing.md` | `docs/documentation-publishing.md`: update architecture and human-first maintenance rules |
| `Docs/Human-First-Documentation.md` | `docs/human-first-documentation.md`: this implementation report and deployment instructions |

Generated `dist/documentation/` contains the rebuilt pages, search index, readable
Markdown, coverage report and machine exports. Do not manually edit those outputs.

## Preservation and Verification

Backend documentation compilation and generation completed with **116 enabled
operations, 14 resource groups, 192 pages and zero coverage issues**. The separate
draft report still identifies the intentionally disabled publication-state
operation; this does not represent a missing enabled endpoint.

The generated HTML and human page graph were inspected for recursive editor rows,
raw `$ref` / `$defs` / `$schema` definitions and removed inspector panels; none
remain. Every generated table cell has its responsive label. These publishing
conditions are now checked during generation, not only in this report. Content
recipes are passed through the existing content validator on cloned examples;
generated block IDs are discarded so example output stays deterministic.

SHA-256 comparisons confirmed these generated files were byte-for-byte unchanged:

- `dist/documentation/catalog.json`
- `dist/documentation/openapi.json`
- `dist/documentation/editor-schema.json`
- `dist/documentation/postman.collection.json`
- `dist/api/endpoint-contracts.json`

The API handlers, request behavior, content validator, authorization, permission
catalog, documentation filtering, access/session service and playground controls
were also unchanged. The website client JavaScript remains unchanged, including
the isolated `button[data-theme-toggle]` handler and persistent language choice.

No tests, iOS builds, device interaction, production deployment, database changes,
release-approval changes or Railway variable changes were performed. Responsive
behavior is implemented in shared markup/CSS; visual behavior on physical phones,
tablets and deployed browsers remains unconfirmed in this no-tests delivery.

## Regenerate and Review

```shell
cd /Users/asteriasmoons/Desktop/penned-api-builder
python3 builder.py refresh-documentation penned
python3 builder.py refresh-documentation penned --apply

cd /Users/asteriasmoons/Desktop/penned-api
npm run docs:generate
npm run docs:preview
```

`docs:generate` compiles the backend and regenerates documentation; it does not
run tests or build iOS. `docs:preview` serves a public, read-only local site without
database access or live execution. Check `dist/documentation/coverage.json` and
review the changed sources before release.

## Deploy the Reviewed Documentation

This change does not need a new database migration, URL, secret, feature flag or
worker configuration. The existing `penned-api` service serves the pages. Worker
execution code was not changed and a worker deployment is not required for this
documentation update.

**Release approval is still required.** The existing approval file hashes release
sources and must cover the new `src/documentation-human.ts` plus changed source
and script bytes. It was intentionally not rewritten or marked approved by this
implementation. A generation pass is not production-release approval.

To prepare the exact hash map for review without changing approval:

```shell
cd /Users/asteriasmoons/Desktop/penned-api
node --input-type=module <<'NODE'
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {requiredReleaseFiles} from './scripts/release-integrity.mjs';
const hashes=Object.fromEntries(requiredReleaseFiles(process.cwd()).map(path=>[
  path,createHash('sha256').update(readFileSync(path)).digest('hex')
]));
writeFileSync('/tmp/penned-docs-release-hashes.json',JSON.stringify(hashes,null,2)+'\n');
console.log('Review candidate: /tmp/penned-docs-release-hashes.json');
NODE
```

After the release maintainer has reviewed/approved the release under the existing
process, update `deployment/release-approval.json` with those exact reviewed
hashes and the actual approved release metadata. Do not reuse stale hashes,
disable the gate, or claim tests ran when they did not. Then:

```shell
npm run deploy:check:artifacts
```

Commit only the reviewed documentation sources, scripts, reports and approval
update, then push the existing deployment branch if using the current GitHub
integration. Do not stage unrelated work. Alternatively, from the already linked
Railway project, explicitly target the existing service:

```shell
railway up --service penned-api --environment production
```

The command uploads local source and deploys it; it is **not** executed by this
documentation task. Do not use `--new` or create another project/service. Railway's
existing pre-deploy command still verifies approval bytes and deployed environment
flags. Leave those flags and the worker settings unchanged for this update.
See [Railway's deployment command reference](https://docs.railway.com/cli/up).

After deployment, confirm `/docs`, an existing bookmark, the content guide, the
Create Document reference, mobile property records, theme preference, downloads
and an appropriately scoped connection page through the normal release review.

## Extending the Human Publisher

Add useful field explanations or content recipes to `documentation-human.ts`
and guide prose to `documentation-guides.ts`. Keep stable page paths and section
IDs when changing titles. New block types must be classified and given practical
guidance; do not solve missing guidance by expanding their definitions into tables.
Business fields may expose meaningful constraints and examples, but editor
attributes, marks and child structures must not be recursively enumerated.

Update the real contracts only when actual API behavior is intentionally changing,
not to make the website shorter. Machine exporters continue to use complete
authoritative definitions. Refresh the backend mirrors, regenerate and review the
coverage report whenever publishing behavior changes.
