# Penned Documentation Publishing

## Source of Truth

Public documentation is authored around activities in the canonical
`penned-api-builder` project. Internal schemas establish what is supported, not
what should be published. Read `Docs/Human-First-Documentation.md` for the private
implementation report and deployment procedure. Backend generation appends the
actual Create Document article into `docs/human-first-implementation-report.md`.

## Write a Lesson, Not a Property Catalog

`documentation-activities.ts` selects the goal, scenario, prerequisites, first
request, useful options, necessary inputs and meaningful result for every public
operation. `documentation-lessons.ts` explicitly groups those activities by user
objective and supplies specific recovery guidance. A new operation is not
published until it has those editorial decisions.

`documentation-guides.ts` teaches shared steps once: connection setup, keys,
permissions, finding the right item, updating an item just read, longer lists,
files, task schedules, collection values, prepared shortcuts and notifications.
`documentation-human.ts` provides finite content recipes. It must not contain or
interpret the complete registered editor definitions.

`documentation-publisher.ts` composes lessons into readable pages, objective
indexes, search and Markdown. The old schema walker and property-card system are
not part of publishing. The renderer preserves Penned branding, navigation,
theme preference and code controls while prioritizing ordinary reading.

## One Public Boundary for Every Format

`documentation-public.ts` constructs deliberately scoped external operations,
OpenAPI, Postman and AI inputs from explicit editorial selections. Never spread
an internal operation or action registry into a downloadable object. The website,
search index, Markdown, catalogs, AI JSON and LLM files share this standard.

`dist/documentation/` is the only publishable documentation output tree.
`dist/private-documentation/`, `dist/api/endpoint-contracts.json`, registered editor
definitions, source evidence, foundation private-review and native engineering
runbooks must remain private. The exporter audits every emitted public text file;
reviewing only the linked formats is insufficient. No documentation route serves
the private tree or accepts a filesystem path.

The legacy editor download returns content examples, not private definitions.
Publication JSON is version 3. OpenAPI remains 3.1, Postman remains Collection 2.1,
and public operation URLs/methods are unchanged. Do not restore removed internal
fields for compatibility. Consumers relying on them must use the scoped public
examples instead.

## Access and Execution

General documentation remains readable at permanent `/docs/...` addresses.
Connection-specific pages retain `/docs/connections/CONNECTION_ID/keys/KEY_ID/...`
and existing legacy aliases. Browser access recovery, key revocation and resource
permission checks are retained. Reading does not authorize execution.

The runtime reads its complete internal catalog privately, applies the existing
permission filter, then constructs public content. Playground origin, request
marker, usage admission and authorized-dispatch checks remain unchanged. The
native AI bundle uses the same scoped public projection as other downloads.

## Refresh and Generate

```shell
cd /Users/asteriasmoons/Desktop/penned-api-builder
python3 builder.py refresh-documentation penned
python3 builder.py refresh-documentation penned --apply
cd /Users/asteriasmoons/Desktop/penned-api
npm run docs:generate
npm run docs:preview
```

The installer copies documentation-owned modules/scripts and the private
handbooks. It does not overwrite API handlers, validators, auth, data, native
editor interactions or deployment configuration. The backend generation command
compiles the backend and publishes documentation; it does not run tests or build
iOS. The preview is public-only and does not query a database or execute requests.

## Review Before Release

Read the actual generated articles and their requests. Review
`dist/private-documentation/quality.json` for structural and boundary findings.
Its status is not a score for accuracy, instructional quality, completeness or
mobile usability. There is no schema-coverage target for public documentation.
If a lesson is confusing, change the canonical lesson, not generated HTML.

Preserve existing stable page paths and useful fragments when changing headings.
The old resource/model addresses are retained as activity navigation aliases.
New navigation is explicitly objective-based rather than inferred from schemas.
The theme click listener targets `button[data-theme-toggle]`, never the root
`data-theme` attribute. Language selection, copy behavior and search remain.

Use the deployment commands and existing release-approval process in the private
implementation report. A generated publication is not authorization to deploy,
run production requests or rewrite approval hashes.
