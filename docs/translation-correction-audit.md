# Penned Translation Correction Audit

## Status and Scope

Source implementation and canonical/backend integration completed December 4, 2026. This is a correction of the existing translation path, not a replacement API, editor, native app, authentication system, database or synchronization architecture.

No builds, typechecks, tests, native app launches, database migrations or production deployments were run. Documentation generators and authored sources were updated, but compiled website assets and downloadable artifacts have not been regenerated under the no-build restriction. Runtime behavior is not claimed as verified.

## Actual Implementation Evidence

The audit read the editor implementations in `penned-editor/src/`: `editor.js`, `grid-card.js`, `icon-callout.js`, `countdown-widget.js`, `tabs.js`, `week-strip.js`, `week-strip-settings.js`, `week-strip-model.js`, `list-grid.js`, `minimal-fields.js`, `inline-properties.js`, `inline-property-node.js`, `document-links.js`, `mermaid-diagram.js`, `text-color.js`, `checklist-appearance.js`, `information-card.js`, `mood-bar.js`, `calculator-widget.js`, and `divider.js`. Collection definitions and view configuration were also checked in `Vellix/Collections/CollectionModels.swift`, and the native private link route in `Vellix/Export/DocumentInternalLink.swift`. These projects were read only.

Backend execution was traced through the existing dispatcher, handler adapters, public codecs, document/block services, collections, tasks, ownership checks, operation receipts and authorization. The existing generated editor contract was used privately to validate stored structures, not as the public documentation model.

## Findings and Corrections

| Area | Confirmed discrepancy | Implemented correction/workflow |
| --- | --- | --- |
| Nested pages | Child creation recorded a parent relationship without inserting its Page block. | Public creation with `parentDocumentID` creates/populates the child and inserts its Page block in the same transaction. `operation.pageBlockID` and `parentRevision` identify the insertion. Read/edit/append use the child document ID. |
| Container insertion | Single-block insertion rejected a nested parent without a manually calculated index. | Public insertion appends to the selected container when index is omitted; explicit index still requires its document revision. Single and multiple blocks share the same atomic path. |
| Checklists | Public `markerStyle` described numbering formats, creating confusion with completion markers. | Checklist decoration remains in `appearance`, with the actual shape/completion/animation choices. Numbered lists publish `numberFormat`. The old numbering alias is accepted privately for compatibility, not advertised as checklist styling. |
| Icon Callouts | Public icon names, uploaded images and recoloring exposed app-only choices. | Those inputs are removed. Content, title, collapse and non-icon appearance settings remain writable. Existing icon attributes are retained and not published. |
| Grid Cards | Public icon selection was exposed; the generic callout encoder also had an unnecessary image mapping. | Removed icon inputs and the generic image mapping. No Grid Card upload field is exposed. Content/title/width/height/alignment and supported non-icon colors remain writable. |
| Countdowns | Public image and icon customization inputs were exposed. | Removed them. Keep date/time, title, visibility, enabled units, count-up/completion, width, border and non-icon colors. Preserve pre-existing in-app icon/image state without exposing it. |
| Tabs | Generic edits could reorder existing panels; empty-container deletion and active-tab fallback needed explicit behavior. | Create/read assigned IDs, append tabs or their content, rename/edit/remove by ID, and edit appearance. Existing panel order/parent cannot change through public writes. Removing the last tab removes its empty Tabs block. Ordinary removal of the active tab selects its next neighbor, or previous neighbor at the end. |
| Calendar blocks | Per-date workflows were undocumented; duplicate dates could be stored. | Create dated panels, find their assigned IDs, append/update/clear/remove their content, and configure actual settings. Reject duplicate dates. Selecting a previously absent date creates its empty panel. Removing the last piece of day content keeps an editable empty paragraph. |
| App-managed calendar content | Public mappings exposed native event identities and allowed updates. | Removed the mapping and example. Public views omit these nodes and their IDs, including legacy reads and operation receipts. Public content replacement retains existing app-managed nodes; modifying them or removing their containing content is rejected. |
| List Grids | Public proportions allowed 10-90 although the editor clamps 20-80. | Match 20-80; create rows with label/value, append/edit/remove rows by ID, edit appearance. Removing the last row removes the empty grid. |
| Minimal Records | Representation alone did not teach record/field editing, and setting ranges were generic. | Actual ranges; append/read/rename/edit/remove records and fields using returned IDs. Removing the last record removes the empty Records block. Records may have no fields, matching the real definition. |
| Property blocks | Options could accept fabricated IDs, reset omitted colors or retain removed selections. | Server assigns new option IDs, validates existing IDs, preserves omitted option colors and filters removed selections. Seven actual inline property types support assigning/clearing values and their settings. |
| Collections | Partial definition/view updates unnecessarily required repeating names/types; built-in title sorting was rejected. | Rename/configure definitions and views without resetting omitted configuration. Keep independent entry values/content, all eight actual collection field types, selection options, filters/sorts, gallery and kanban settings. Support `Title` as a human-readable built-in filter/sort target. |
| Collection ownership | The API did not check the native unique owning-document rule, and a supplied reference could claim an unrelated owner. | Reject a second collection definition for the same owner; resolve reference ownership automatically and reject a conflicting supplied owner, including older raw public write paths. The legacy-write ownership check is public-only. No existing records are deleted or merged. |
| View components | Callers could fabricate option/filter/sort/column IDs. | New components receive IDs automatically. A supplied ID must belong to that existing component; duplicate IDs are rejected. |
| Links | Metadata was retained incorrectly when changing the URL. | Changing a preview URL clears stale metadata unless replacement metadata is supplied. Read saved metadata and edit supported fields/layout. Inline links support the actual accepted public protocols. |
| Diagrams | The map did not enforce the editor's source restrictions. | Mermaid source/theme/display/appearance are supported; reject unsupported configuration directives and external resources. |
| Gradients | Broad color values and unnormalized directions did not match the editor. | Two valid endpoint colors and a finite angle, normalized as the editor does. Authored examples explain fixed endpoints and direction. |
| Other settings | Several sizes and colors accepted values the actual renderer would clamp or discard. | Corrected Tabs, Calendar, Records, Information Card, List Grid, widget border and calculator copy-button settings. |
| Existing backend fixes | The builder's validator lacked backend historical-snapshot, hard-break, inline-format and Mermaid-indexing corrections. | Incorporated those existing backend fixes into the template instead of overwriting them during regeneration. |

## Public Editing Contract

New public blocks omit `id`. Existing blocks use an ID obtained from ordinary content reads. The same rule applies to options and view components: omission creates a new component; a returned ID targets an existing one. Resources continue using the existing server ID allocator and database transaction boundaries.

`POST /v1/documents/{documentId}/blocks` accepts a block Dictionary or format/content. `parentID` selects an existing container; no index means append. The result includes created IDs, including nested components, in `operation.blockIDs` and `createdBlocks`, even when a short acknowledgement is requested. Read the block tree with `format=blocks` to select a named tab, dated panel, row, record or field. `PATCH .../blocks/{blockId}` changes only supplied writing/settings. `DELETE` removes that component subject to its actual container rules. A full supplied children/rows/tabs/days/records/options list is an explicit replacement list; omitted lists stay intact.

Properties, collection definitions and entry values remain distinct. Inline properties have seven kinds; collection definitions additionally support email. New collection entries can include text/Markdown/blocks, and their document IDs work with ordinary content editing. A field definition update does not overwrite entry values. Existing destructive-change confirmation remains required where a field change invalidates values.

## Retry Protection

- The public dispatcher no longer requires a caller-supplied retry header. Existing optional client headers remain compatible.
- Requests targeting a document/resource revision, occurrence or upload receipt derive an internal key from that existing version and complete request. The original scoped receipt is replayed for an identical retry, with the existing permission fingerprint checks.
- Task completion history prevents repeating an outcome for the same occurrence, including legacy histories where an omitted outcome means completed. A conflicting outcome is rejected. Reopening and rescheduling retain their occurrence/version safeguards.
- Current-task convenience requests require the revision read by the caller, not a generated key. This prevents a retry from silently selecting the next recurring instance. Explicit occurrence IDs are assigned by Penned and retrieved normally.
- New synchronous intentions receive server-owned operation receipts in the existing operation table. They commit with the mutation. Their request record stores a body fingerprint rather than another plaintext copy of submitted content or secrets. Existing asynchronous work retains its original operation ID and transaction/lease handling.
- The playground manages its retry identity internally and does not display a key-generation control. An unchanged interrupted attempt reuses its identity; a successful submission or changed request starts a new intention.
- Two independently submitted creations with identical writing remain two creations. No time-window or body-only deduplication hides a deliberate second request. A server cannot infer whether completely indistinguishable new HTTP requests were intended as retries. Inspect creation receipts/results rather than claiming a universal exactly-once guarantee.

## Deliberately Unsupported

- Icon selection, uploads and icon recoloring for Icon Callouts, Grid Cards and Countdowns: explicitly restricted to in-app behavior. Legacy native icon data is preserved, not exposed or removed.
- Public device-calendar event data and operations: explicitly excluded, with preservation guards around existing content.
- Tab reordering: explicitly restricted to the app, including generic move/batch/replacement paths involving existing panel IDs.
- Arbitrary gradient stops/radial gradients: the actual text renderer supports two endpoints and an angle only.
- Automatic link metadata fetching/refresh: no such backend service exists in the inspected API. Callers may supply metadata and retrieve saved metadata.
- Private `penned:` inline links: the native private route exists, but the actual editor hyperlink handler does not accept that scheme. No unsupported clickable-link capability is claimed. Nested Page blocks remain supported.
- Server-side diagram rendering and calculator expression execution are not introduced. Mermaid source and calculator settings/state are document content rendered by Penned.

## Documentation and Exports

The existing publisher consumes authored recipes plus `documentation-content-workflows.ts`, with real route methods, paths, request bodies and Apple Shortcuts value types. Workflows cover creation, ID retrieval, append/edit/removal, settings and references, rather than just listing accepted fields. The same content feeds website pages/search, Markdown, AI/LLM bundles and the existing content-guide download. OpenAPI describes the deliberately scoped public block input, not the registered editor schema. A local schema identifier keeps recursive public block references scoped correctly. No internal editor definitions are added to external files.

Site CSS, theme scripts, layout, navigation, permanent URL/authentication mechanisms and permission filtering are unchanged. The only playground control change removes user-facing retry-key management; execution/copy/download features remain.

## Canonical Files and Mirrors

Every TypeScript source listed here has its corresponding backend mirror under `penned-api/src/`, with API files under `src/api/`:

- `templates/backend/public-content.ts`, `public-content-custom.ts`, new `public-content-boundaries.ts`: public inputs, mapping, preservation and public-only restrictions.
- `templates/api/content-translation.ts`, `content-references.ts`, `resource-translation.ts`, `routes.ts`: complete editing workflows, resource references, automatic receipts and response IDs.
- `templates/backend/resource-content.ts`, `resource-documents.ts`, `resource-tasks.ts`, `resource-collections.ts`: existing service integration and narrowly scoped domain corrections.
- `templates/backend/documentation-translation.ts`, `documentation-activities.ts`, `documentation-guides.ts`, `documentation-human.ts`, `documentation-public.ts`, `documentation-publisher.ts`, `documentation-examples.ts`, `documentation-lessons.ts`, `documentation-content.ts`, new `documentation-content-workflows.ts`, `documentation-playground-ui.ts`: authored instructional content and existing export publishing.
- `templates/documentation/playground.js` mirrors to `src/api/playground.js`: internal browser retry identity.
- `templates/api/export-contracts.mjs` mirrors to `scripts/export-contracts.mjs`: generated operation metadata no longer declares a required caller retry header for content/resource routes.
- `engine/content_translation_install.py` and `engine/api.py`: preserve all corrected files during targeted integration and future generation.
- `Docs/Content-Translation.md` mirrors to `penned-api/docs/content-translation.md`. This report mirrors to `docs/translation-correction-audit.md`.

Pre-existing unrelated handler/server changes, native synchronization sources, authorization, database migrations, production flags and release approvals were not replaced.

## Applying and Publishing

Source synchronization, already performed, does not build or deploy:

```sh
cd /Users/asteriasmoons/Desktop/penned-api-builder
python3 builder.py refresh-content-translation penned --apply
```

The same command without `--apply` lists differences. After the source integration, it reported an empty changes list. `git diff --check` in the backend passed. These are source checks, not runtime validation.

When builds are permitted, the existing documentation command compiles the updated backend and regenerates all existing website/export artifacts together:

```sh
cd /Users/asteriasmoons/Desktop/penned-api
npm run docs:generate
```

That command was not run here. Existing Railway deployment/release approval procedures remain unchanged; do not deploy stale compiled artifacts or bypass release checks.

Public-only execution context uses Node's documented `AsyncLocalStorage.run` semantics: https://nodejs.org/api/async_context.html#asynclocalstoragerunstore-callback-args . Embedded public request-schema references use the JSON Schema `$id` rule: https://json-schema.org/understanding-json-schema/structuring#id .
