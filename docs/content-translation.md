# Penned Public API Translation Layer

## Implementation and Verification Status

The public translation implementation is integrated into the canonical Builder
and the existing API. It covers document content, the current custom block
families, nested pages, templates, daily notes, collection content and values,
task schedules, attachment references and public documentation generation.

This describes implemented source, not a verified production release. No build,
typecheck, tests, native-app execution or deployment was performed for this
update. The generated website and compiled server require the existing backend
build before deployment. Release hashes have not been re-approved. Source review
and a clear coverage inventory do not establish runtime correctness.

Actions and Penned Shortcuts execution are excluded by request. Existing button
blocks can be retained without exposing or changing their automation definitions.
The editor, native persistence, editor bundle and synchronization implementation
are not changed by the API translation work.

## Connect Before Sending Requests

Every actual request requires the user's unique connection URL and a valid API
key authorized for that connection and Space. Append the operation path to the
complete connection URL from Penned, not to the documentation URL.

Send the secret in `Authorization: Bearer YOUR_API_KEY`. Never put it in the URL,
documentation, saved examples or downloadable bundles. All existing resource
permissions, account/key revocation checks and execution boundaries remain in
force. File references do not grant download permission.

## Create a Document in Apple Shortcuts

1. Add Get Contents of URL. Set its URL to your complete connection URL followed
   by `/v1/documents` and select POST.
2. Add Authorization with `Bearer ` followed by your actual key. Add Prefer with
   `return=minimal` to request a short confirmation.
3. Choose a JSON request body. Add `title` as Text, `format` as Text set to `text`,
   and `content` as Text containing your writing or an earlier action's variable.
4. Run the shortcut. Get Dictionary Value for `data`, then `id`, to use the new
   document in another request.

The JSON equivalent of those fields is:

```json
{
  "title": "My Daily Journal",
  "format": "text",
  "content": "Today I made time for a quiet walk."
}
```

Document subtitles and document icons are not part of the new creation contract.
Titles on a Grid Card, callout or widget are settings of that block,
not document metadata.

## Content Formats

- `text`: ordinary writing. Each newline creates a paragraph.
- `markdown`: headings, ordinary formatting, links, quotes, lists, checklists,
  tables, fenced code, diagrams and separators.
- `blocks`: an Array of public Penned block Dictionaries. No editor wrapper,
  internal attributes or registered definitions are needed.

Text and Markdown reads return `simplified: true`. They are for readable content,
not a full-fidelity backup. Markdown cannot express all Penned layouts, images,
colors or interactive state. Custom content is represented as readable writing;
use blocks for editing its structure and supported settings.

Raw HTML and automatic remote Markdown image imports are not accepted. Import or
upload a file through the existing attachment API and reference its returned ID.
Markdown named entities outside the explicitly supported basic/numeric forms
should be supplied as their actual characters.

## Content Operations

| Operation | Public behavior |
| --- | --- |
| POST `/v1/documents` | Create writing; optionally use folderID or parentDocumentID. |
| PATCH `/v1/documents/{id}` | Explicitly replace the body with revision, format and content; optional title/isFavorite. |
| GET `/v1/documents` and document/tree reads | Optional format returns public content. Existing metadata-only requests remain available. |
| POST `/v1/documents/{documentId}/blocks` | Append format/content or insert one block Dictionary. Several paragraphs use one document mutation. |
| PATCH `/v1/documents/{documentId}/blocks/{blockId}` | Edit only supplied block writing/settings, retaining omitted parts. |
| GET block list, tree and block reads | Optional format; blocks returns a public block Dictionary with its location. |
| POST block batch | revision and changes, with add/update/move/remove. Atomic by default; partial is limited to additions to distinct existing containers. |
| Existing block move/delete | Existing IDs and revision semantics remain in effect; move supports formatted readback. |
| PUT/PATCH daily note | Public content on creation or explicit replacement. Creation with content never overwrites an existing day. |
| Template create/update/read/blocks/tree | Public formats; contentRevision identifies the editable root document. |
| Existing duplicate, restore, template-instantiation and style-application writes | Existing behavior, with optional formatted readback. |
| Saved document version read | Optional public format instead of editor data. |
| Collection entry create/update/read | Ordinary field values and optional format/content for the entry document. |

Explicit positions require the existing revision. A default root append can infer
the current revision inside its locked transaction. parentID is a block container
ID; parentDocumentID is a document ID. They are not interchangeable.

Nested template/daily-note pages use the corresponding additional write grants.
Components remain limited to templates and eligible daily-note documents. Built-in
templates remain protected where the existing template editing contract requires
a personal copy. An existing page block references a real child document; it does
not silently create that document.

To copy a complete document and its related resources independently, use Duplicate
Document. Reusing a task, attachment, page or collection reference points at that
existing resource; it is not an instruction to clone it.

## Public Block Families

| Family | Main public fields |
| --- | --- |
| Paragraph, caption, heading | text or richText; alignment/indent/font; heading level and optional label styling. |
| Bulleted/numbered list | items containing writing and optional children; start/numberFormat for numbering, separate from checklist appearance. |
| Checklist | items, checked/crossed, appearance; optional existing taskID. Scheduled task changes use the task operations. |
| Quote and callout | text or children, colors and layout; source link and attachment ID where applicable. |
| Icon Callout and Grid Card | title, non-icon colors, writing/children and actual layout settings; icon selection and customization stay in-app and existing icons are preserved. Grid Cards have no image setting. |
| Toggle | summary writing or leadingBlock, children and open. |
| Table | rows of Text or cell Dictionaries, spans, widths, colors, text styles, formulas and number formatting. |
| Divider and page break | style/color; uploaded image or supported photo attribution for Washi Tape. |
| Page and collection | IDs of existing authorized resources. |
| Mood Bar | mood name or numeric value, width, background/bar/border/button colors and borderWidth. |
| Countdown | targetDate, title, visibility toggles, completion behavior, width and non-icon colors; no public images or icon selection. |
| Calculator | width, display, grouped button settings, sound, haptics and visible calculation/value. |
| Tabs | tabs with names and children, activeTabID, header/container/tab appearance. |
| Calendar block | days with dates and children, selectedDate and native appearance. |
| List Grid | label/value rows with optional rich writing and row styles. |
| Minimal records | records with titles and named fields. |
| Information Card | title, description, label and body children, with native appearance/visibility options. |
| Property | kind, name, ordinary value, options and relevant formatting/range choices. |
| Tags and link previews | Named tags in richText; public link URLs, preview details and layout. |
| Diagram | source, theme, display and appearance within the supported renderer limits. |
| Template components | rating, slider, singleSelect or multiSelect with label, range/choices and value. |

Rows, cells, list items and named component parts also have public representations
for targeted block-tree editing. Ordinary callers use the simpler grouped fields
above; Penned constructs their required parts. Empty supported containers receive
valid empty editable content. Read-only formula results are saved results, not a
promise that an API write has freshly recalculated the table.

Rich text supports bold, italic, underline, strike, inline code, links, solid and
gradient text color, highlighting, font family/size, vertical alignment and tags.
Choose either text or richText for a piece of writing. IDs are not required for
new blocks; Penned allocates them during the accepted write.

## Resource Inputs and Responses

Use `representation=public` for task, attachment, folder, tag and collection reads.
This returns selected resource information rather than internal storage objects.
Existing default responses remain compatible with existing clients.

Tasks accept schedule with an ISO at value, remind and optional repeat choices.
Repeat choices use frequency, every, weekday names and an IANA timeZone. Optional
startsAt, local time, dayOfMonth and monthOfYear preserve advanced repeat choices
without requiring numeric timestamps. The API derives the internal timing values.
Complete, skip, reopen and remove tracking accept the existing occurrenceID
returned by a task read. Alternatively supply current:true and revision from the
task read. Schedule changes take occurrenceID or revision too. No caller-generated
retry key is required. Server-owned receipts replay an identical versioned request;
completion history also prevents applying the same outcome twice to an occurrence.

Collection fields use name and type, with relevant options and number/date
settings. Selection options can be names; Penned assigns IDs. Entry fields pair
a field name/ID with an ordinary text, number, Boolean, selection or date value.
null clears a collection value. Ambiguous names are rejected. Views use type,
fields, filters, sorts, gallery options, named columns and entry assignments.
Existing incompatible-value confirmation behavior remains enforced.

Attachments use attachmentID for file blocks and imageID for Washi Tape dividers.
The API resolves IDs to its existing attachment representation and storage behind
the authorization boundary. Public reads never return storage paths. Referencing
an unchanged attachment does not require an unrelated new attachment mutation.

## Preservation, Security and Retry Behavior

The December 2026 correction audit is recorded in `Docs/Translation-Correction-Audit.md`.
Executable source changes, not a new editor or sync layer, implement the corrections.
The authored site and downloadable guide now share complete workflows for nested
pages, Tabs, calendar dates, List Grids, records, properties, collections, links,
diagrams, gradient text and resource references.

Public execution is scoped by the existing HTTP dispatcher. Native synchronization
uses the same resource services without the public-only restrictions. Protected
in-app calendar content is omitted from public reads and retained during public
content replacement; API mutations cannot alter or remove it. Existing in-app icon
settings are retained, including through legacy block replacement.

Every new component receives its ID in Penned. A newly created public block must
omit id; a supplied id must identify existing content in that document. New options,
filters, sorts and view columns likewise receive IDs automatically. Creation results
return new block IDs even with a short acknowledgment; normal content reads return
the labeled structure for selecting a particular component.

Nested document creation accepts parentDocumentID, format and content and inserts
the corresponding Page block in the parent transaction. The response operation
includes pageBlockID and parentRevision. A Page block references an existing child
document; it does not itself manufacture a document. Collection creation already
inserts its collection block. Collection entries remain independent document resources.

For a genuinely new creation without an existing version or occurrence, a second
POST remains a new intention. Identical writing is not used to collapse intentional
duplicates. Follow accepted asynchronous operation receipts and inspect interrupted
creations before submitting another. Browser playground retries are tracked internally
without exposing a key-generation control. No universal exactly-once guarantee is
claimed for indistinguishable, separately submitted creation requests.

- Translation runs after existing connection/key authorization and retry lookup.
- Request parsing never allocates random block or option IDs.
- Existing document services still validate the complete result, permissions,
  referenced resources, ownership, revision and document relationships.
- Existing autosave/native synchronization observes the same persisted changes;
  the translation layer does not introduce another database or sync system.
- Targeted edits preserve omitted content/settings. Existing wrapper identities,
  calculator state and unchanged references are retained.
- Public names never grant access to another Space or an ambiguous resource.
- Conversion/readback errors never expose source definitions or storage paths.
- Minimal and write-only acknowledgments retain their existing security behavior.
- A successful write with an unrepresentable optional readback returns safe
  metadata and contentAvailable:false rather than rolling back solely to render it.

## Documentation and Exports

The canonical activity lessons, guides and content recipes now teach the public
formats. Apple Shortcuts setup and JSON field examples are primary; executable
language examples remain secondary. Existing appearance, navigation, permanent
routes, access recovery, search, playground, theme and exports are retained.

OpenAPI, Postman, Markdown, AI/LLM bundles and content examples use the same
intentionally authored public content. Registered editor definitions, storage
models and service contracts remain private. Publishing refuses recognizable
private editor fields. An internal mapping inventory makes newly introduced
editor types require an explicit translation decision during regeneration; it
does not certify runtime behavior or editorial quality.

## Regenerate and Apply

Inspect the scoped update:

```shell
cd /Users/asteriasmoons/Desktop/penned-api-builder
python3 builder.py refresh-content-translation penned
```

Apply canonical translation and documentation sources:

```shell
python3 builder.py refresh-content-translation penned --apply
```

These commands do not build, test, migrate, approve or deploy. The source mirrors
are already applied by this implementation. Full backend generation and API/docs
generation also include their translation dependencies.

After separately allowing verification, the existing backend commands are:

```shell
cd /Users/asteriasmoons/Desktop/penned-api
npm run build
npm run docs:preview
```

build compiles the backend and regenerates public documentation; it has not been
run here. Production still requires genuine verification, reviewed release hashes,
the existing release gate and the connected Railway deployment workflow. Do not
blindly refresh approval hashes or redeploy an old image to publish this source.

## Changed Source Files

| Canonical Builder source | API mirror and reason |
| --- | --- |
| templates/backend/public-content.ts | src/public-content.ts: base public contract, formats, preservation and mapping inventory. |
| templates/backend/public-content-custom.ts | src/public-content-custom.ts: custom components, public choices/settings and compound-block conversion. |
| templates/api/content-translation.ts | src/api/content-translation.ts: document, nested page, daily-note, template, history and batch adapters. |
| templates/api/content-references.ts | src/api/content-references.ts: authorized attachment, image, task and collection reference resolution. |
| templates/api/resource-translation.ts | src/api/resource-translation.ts: task schedules, collection inputs/values and selected resource responses. |
| templates/api/handlers.ts | src/api/handlers.ts: install adapters and declare conditional retry-key policy. |
| templates/api/routes.ts | src/api/routes.ts: enforce that conditional policy inside the existing retry boundary. |
| templates/backend/server.ts | src/server.ts: safe, actionable public conversion errors. |
| templates/backend/documentation-translation.ts | src/documentation-translation.ts: authored public operation lessons and guides. |
| templates/backend/documentation-activities.ts | src/documentation-activities.ts: apply public lessons and support accurately typed public inputs. |
| templates/backend/documentation-guides.ts | src/documentation-guides.ts: connect the revised authored guides. |
| templates/backend/documentation-human.ts | src/documentation-human.ts: public content recipes instead of editor examples. |
| templates/backend/documentation-public.ts | src/documentation-public.ts: public exports, mixed content types, retry headers and private-field publication checks. |
| templates/backend/documentation-publisher.ts | src/documentation-publisher.ts: practical JSON/HTTP request examples ahead of executable language samples. |
| templates/backend/documentation-examples.ts | src/documentation-examples.ts: correct request-key handling in language examples. |
| templates/backend/documentation-lessons.ts | src/documentation-lessons.ts: recovery guidance consistent with partial edits and named values. |
| templates/api/export-contracts.mjs | scripts/export-contracts.mjs: use public examples and private translation-coverage reporting. |
| engine/api.py | Include translation modules/dependencies in API generation. |
| engine/documentation.py | Include public-content dependencies in documentation generation. |
| engine/content_translation_install.py | Guarded scoped source integration. |
| engine/documentation_install.py | Keep documentation refresh and translation dependencies aligned. |
| builder.py | Expose the scoped refresh command. |
| README.md | Link the integrated workflow rather than the initial-slice status. |
| Docs/Content-Translation.md | docs/content-translation.md: this implementation and usage handbook. |

No editor or native source is modified by this continuation. The earlier Mac
switch correction remains a separate, already-completed source edit.
