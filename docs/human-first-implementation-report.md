# Penned Documentation: Authored Activities and Public Publication Boundaries

This is a private implementation report. Do not publish this report, the source
projects, private review files or the entire backend build directory as a website.
The generated report appends the actual Create Document article at the end.

## The Methodology Changed

The old system walked internal request and response models, filled descriptions
from a property-name dictionary, and published nearly everything it found. Its
second revision changed that presentation into field groups and mobile cards but
still chose content primarily from those models. It also copied complete editor
definitions and internal operation metadata into downloads. That approach has
been removed from the public publishing path, not restyled again.

The new source is an editorial catalog of user activities. Each supported public
operation has its own written purpose, scenario, prerequisites, first request,
relevant result, useful options, necessary inputs, recovery guidance and related
activities. A separate authored navigation catalog decides which objectives
belong together, such as creating writing, keeping a daily journal, organizing
folders, managing tasks or running a prepared automation. Backend resource groups
no longer determine the primary navigation or page narrative.

Internal contracts are used to confirm that an operation is enabled, enforce the
existing permission selection, check supported fields and validate authored
examples. They do not decide which properties to publish, generate field prose,
construct the public narrative or determine the amount of documentation.

A missing activity, recovery instruction or objective assignment stops generation.
There is no fallback that turns a new endpoint or model into generic documentation.

## How Information Is Selected

The author decides what helps someone perform the activity or use its result.
Most readers reach a usable request after a brief purpose and prerequisite list.
Options are scenarios, not a recursive list of settings. Results show the useful
part of a coherent illustrative response, not every response variation.

Concise references contain only explicitly selected external inputs. A plain
optional value is a short sentence, not a screen-sized property card. Common
requirements are taught in shared guides and linked from activities. Concrete
IDs, dates, titles, choice values and task examples are explained in context.

For example, the Create Document lesson first creates My Daily Journal. It then
shows a subtitle, writing, folder placement, a nested page and a usable icon.
Applying appearance is a related saved-style activity, not an invitation to
publish the private appearance model. Content examples teach paragraphs, headings,
captions, formatting, links, lists, checklists, callouts, Grid Cards, toggles,
tables, code and separators. Attachments, nested pages and collections use their
supported workflows rather than invented content APIs.

## Incorrect and Generic Descriptions

The property-description fallback is no longer a public content source. Neither
similar data types nor matching names supply published descriptions or examples.

The previous enrichment routine also cloned shared schema objects while retaining
their shared identity: assigning the first description to a shared Boolean or
text object could make unrelated fields reuse it. The compatibility clone now
does not infer descriptions at all, and it breaks that shared-object aliasing.
The private model remains available for internal review; it is not a public guide.

The new material does not describe deleted, trashed, restored or isFavorite as
creation flags. Removal/restoration outcomes are explained for their own activity,
and isFavorite explicitly means the document's star. Modified-date filters refer
to last update time, not creation. Task occurrence IDs, accepted-request IDs,
shortcut run IDs and document IDs are obtained from the specific response that
produces them. dailyNoteDate uses a real YYYY-MM-DD example. The icon lesson uses
the actual doc.text default or an icon read from an existing document.

Review also corrected concrete old assumptions: task creation does not return a
current occurrence ID in its short confirmation; changing daily-note settings
does not create a made-up settings resource ID; webhook retries use the
subscription's revision, not a revision from the delivery list. Signed-upload
examples use a checksum paired with an explicitly described file rather than a
random digest unrelated to the example.

## Public and Private Are Separate

`dist/private-documentation/` contains the full internal catalog, source-grounded
review information, internal publication graph and publishing findings.
`dist/api/endpoint-contracts.json` and `dist/editor/registered-schema.json` remain
internal backend artifacts. No documentation route serves these locations.

Only `dist/documentation/` is a publishable documentation output tree. The
generator rebuilds that owned tree so obsolete files cannot survive regeneration.
Public output is constructed from explicit allowlists, not a copied internal
operation with a few fields removed. Every emitted text/JSON/HTML/JS/CSS file is
also checked for recognizable private definitions and inspector content.

The website, search, readable Markdown, public catalogs, AI files, LLM files,
OpenAPI and Postman all use the same authored source and boundary. They no longer
include complete editor definitions, recursive model definitions, action
registries, private source paths, internal dependencies, scope rules, coverage
metadata, raw response models, private storage locations or proprietary settings
catalogs. Internal OpenAPI extensions are gone. Draft engineering exports are
kept outside the public tree. Foundation generation also places its older
blueprints under private-review rather than a publishable Connect directory.

This does not remove the externally necessary content structure: the guide shows
a finite working paragraph or checklist request because the existing API needs
that format. A configured file or shortcut definition can be passed through the
supported API without documenting its unrelated private internals. Actual API
responses and accepted behavior are unchanged.

## Downloads and Compatibility

- OpenAPI remains OpenAPI 3.1. It contains authored public request fields,
  examples, URLs, required headers and useful response information, not a copy
  of internal models. It is deliberately scoped, not an exhaustive validator.
- Postman remains Collection 2.1, with meaningful requests and instructions for
  obtaining each required value. Set your own key and item IDs before sending.
- AI/catalog JSON uses publication version 3. Its operations are curated public
  instructions; the raw `editor` and `actions` exports have been removed.
  `contentExamples` provides finite content recipes instead.
- Markdown and LLM files contain the authored guides and activity instructions,
  without appended internal contracts or duplicated schema material.
- The existing editor download URL and legacy filename remain usable, but now
  return public content examples. Consumers of the former private editor-registry
  shape must migrate; retaining that leak for compatibility would violate the
  requested publication boundary.
- Operation URLs/methods, connection-specific addresses, public endpoint behavior,
  authorization and execution are unchanged. The privacy removal changes the
  documentation payloads, not the API's stored data or execution contracts.

Old page addresses remain usable as activity pages or navigation aliases. The
main navigation uses authored objectives. Search omits duplicate alias pages.
Connection filtering still happens before the public projection; current grants
still control the playground and authorized downloads. The former launch-cookie,
key, origin and request-marker checks have not been weakened or replaced.

Existing downloaded copies and independently hosted old publications cannot be
retracted by local regeneration. Redeploy the reviewed server and replace any
separately hosted older documentation tree; never publish the entire build root.

## Reading on Mobile

Property cards and their repeated Type/Presence/Description/Example labels have
been removed from both markup and CSS. Instructional paragraphs, short lists,
useful headings and finite examples are the primary reading experience.
Optional language examples are grouped behind one Use another language control;
the first useful request is already in the lesson. Code scrolls in its own area,
while prose wraps within the article. Mobile section gaps and heading spacing
are tighter without changing Penned's palette, branding or theme controls.

The theme handler remains isolated to `button[data-theme-toggle]`. Existing search,
navigation, code-copy behavior, language preference and live playground controls
remain. The language fallback now also works for lessons whose appropriate first
example is JavaScript rather than cURL.

## Canonical Changes and Backend Mirrors

| Builder source | Backend mirror and responsibility |
| --- | --- |
| `templates/backend/documentation-activities.ts` | New `src/documentation-activities.ts`: individually authored operation lessons and selected inputs |
| `templates/backend/documentation-lessons.ts` | New `src/documentation-lessons.ts`: explicit objective membership and activity-specific recovery prose |
| `templates/backend/documentation-public.ts` | New `src/documentation-public.ts`: allowlisted public contracts, scope-aware lesson selection, tool exports and publication boundary checks |
| `templates/backend/documentation-publisher.ts` | `src/documentation-publisher.ts`: activity-first page graph, stable routes, goal indexes, links and human Markdown; removes schema-walking publication |
| `templates/backend/documentation-guides.ts` | `src/documentation-guides.ts`: rewritten practical setup, content, workflow, file, schedule, collection and help guides |
| `templates/backend/documentation-human.ts` | `src/documentation-human.ts`: finite content recipes, not editor-model interpretation |
| `templates/backend/documentation-examples.ts` | `src/documentation-examples.ts`: language examples from authored requests and actual example URL values; internal sampler stays private |
| `templates/backend/documentation-policy.ts` | `src/documentation-policy.ts`: existing permission filter retained; public render functions delegate to authored external contracts |
| `templates/backend/documentation-routes.ts` | `src/documentation-routes.ts`: private input path, curated downloads/native AI bundle, legacy editor URL returns content examples; execution checks retained |
| `templates/backend/documentation-website.ts` | `src/documentation-website.ts`: objective navigation, reading-oriented pages and no property-card renderer |
| `templates/backend/documentation-assets.ts` | `src/documentation-assets.ts`: removes card layout; compact reading spacing; independent code scrolling and language fallback |
| `templates/api/export-contracts.mjs` | `scripts/export-contracts.mjs`: separate private/public outputs, authored-example checks, whole-public-tree audit and actual article/report generation |
| `templates/api/preview-documentation.mjs` | `scripts/preview-documentation.mjs`: private inputs but only approved public routes/downloads |
| `engine/documentation.py` | Private foundation reviews; canonical modules/reports included in fresh generation |
| `engine/documentation_install.py` | Documentation-owned refresh and current handbook/README directions; no unrelated backend overwrite |
| `Docs/Documentation-Publishing.md` | `docs/documentation-publishing.md`: current maintenance architecture and regeneration procedure |
| `Docs/Human-First-Documentation.md` | `docs/human-first-documentation.md`: this private report template; generation embeds the actual article into `docs/human-first-implementation-report.md` |
| Builder `README.md` | Updated documentation-generation instructions; the installer updates only the backend README documentation paragraph |

Generated pages, search and exports are replaced under `dist/documentation/`.
The example article is generated at `dist/documentation/examples/create-document.md`
from the same Page object used for the website. No generated HTML was patched.

## What Checks Establish, and What They Do Not

Backend TypeScript compilation and documentation generation have been performed.
Publishing checks verify that authored requests are accepted by the existing
request validators, finite content examples are accepted by the existing content
validator, each enabled operation has an authored lesson/objective/recovery,
links resolve and the complete public output tree respects the boundary.

Those are publishing safeguards, not proof that prose is useful, every example
has run with live records, mobile rendering is correct or the release is approved.
This report includes the real article so its reading quality can be evaluated.
No tests, iOS builds, device operations, production requests, database changes or
deployments were performed. Physical-device and deployed interaction remain
unconfirmed. API handlers, validators, execution authorization, data storage,
native interactions and synchronization implementations were left unchanged.

## Maintain This Standard

1. Author a lesson for a new public operation in `documentation-activities.ts`.
   Choose a real goal, first request, result and only useful external fields.
2. Assign it explicitly to an objective and write recovery guidance in
   `documentation-lessons.ts`; do not infer those from route or property names.
3. Cite and review the actual behavior privately. Contracts confirm examples and
   supported inputs; they do not automatically create public content.
4. Add a finite content recipe when it helps someone create a supported result.
   Do not publish a registered definition or recursively document its attributes.
5. Refresh the backend, regenerate, read the actual article and review tool
   downloads. Do not approve a release merely because machine checks passed.

## Exact Regeneration and Deployment Commands

Review and apply only documentation-owned changes:

```shell
cd /Users/asteriasmoons/Desktop/penned-api-builder
python3 builder.py refresh-documentation penned
python3 builder.py refresh-documentation penned --apply
cd /Users/asteriasmoons/Desktop/penned-api
npm run docs:generate
npm run docs:preview
```

Read this generated implementation report and the Create Document article before
deployment. The private publishing findings are in
`dist/private-documentation/quality.json`, not a public coverage download.

The existing release gate requires reviewed hashes for the changed source files.
It has not been disabled or silently re-approved. To prepare, without changing
approval, the exact current hash map for the release maintainer:

```shell
node --input-type=module <<'NODE'
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {requiredReleaseFiles} from './scripts/release-integrity.mjs';
const hashes=Object.fromEntries(requiredReleaseFiles(process.cwd()).map(path=>[
  path,createHash('sha256').update(readFileSync(path)).digest('hex')
]));
writeFileSync('/tmp/penned-docs-release-hashes.json',JSON.stringify(hashes,null,2)+'\n');
NODE
```

Only after actual release review, update `deployment/release-approval.json` with
the reviewed map and accurate approval metadata through the existing process.
Do not claim tests ran when they did not. Verify the approved artifact:

```shell
npm run deploy:check:artifacts
```

Then either push the specifically reviewed files on the existing GitHub deployment
branch, or upload from the already linked Penned API Railway project:

```shell
railway status
railway up --service penned-api --environment production
```

Confirm the project shown by `railway status` before uploading. Do not create a new
project or service. This targets the existing API service; no worker configuration,
feature flags, secrets or new migrations are needed for this documentation update.
The existing Railway pre-deploy checks remain required. Command syntax follows
[Railway's CLI reference](https://docs.railway.com/cli/up).

These deployment commands were documented, not executed. Review current and
bookmarked pages, scoped downloads, the playground, theme preference and mobile
reading during normal release acceptance. Do not publish private review folders.

## Actual Generated Create Document Article

The following is inserted by the exporter from the actual article, not a manually
written proposal. The rendered website adds its normal navigation, optional
language controls and authorized playground around this same instructional text.

# Create a document

## What this does

Create a new editable document in your connected Penned Space. Start with a title, then add content or choose where the document belongs.

## When to use it

Save a journal entry, collect meeting notes, or capture information from another app.

## What you need

- Use your [connection URL and API key](/docs/getting-started).
- Allow documents write.

## Create your first document

Send this request to your connection URL followed by /v1/documents. POST means create. Replace the example title with the title you want. The Prefer header asks for a short confirmation, so the example also works with a write-only key.

```shell
curl -X POST "$PENNED_API_BASE/v1/documents" \
  -H "Authorization: Bearer $PENNED_API_KEY" \
  -H "Prefer: return=minimal" \
  -H "Content-Type: application/json" \
  --data '{"title":"My Daily Journal"}'
```

## Customize your document

### Give it a subtitle

Add subtitle to the creation request when a short description would help distinguish the document.

```json
{
  "title": "My Daily Journal",
  "subtitle": "Thoughts and reflections"
}
```

### Start with writing

Add tipTapJSON to create the document with a paragraph. This also needs blocks write permission. Change the text inside text; the surrounding structure makes it editable content in Penned.

```json
{
  "title": "My Daily Journal",
  "tipTapJSON": {
    "type": "doc",
    "content": [
      {
        "type": "paragraph",
        "content": [
          {
            "type": "text",
            "text": "Today I made time for a quiet walk."
          }
        ]
      }
    ]
  }
}
```

### Put it in a folder

First list folders and copy the id of Journals. Use that real value instead of the illustrative folder-journals ID below.

```json
{
  "title": "My Daily Journal",
  "folderID": "folder-journals"
}
```

### Create a nested page

First find the parent document and copy its id. parentDocumentID makes the new document a page inside that document. Use the real parent ID instead of document-life-planner.

```json
{
  "title": "My Daily Journal",
  "parentDocumentID": "document-life-planner"
}
```

### Choose an icon

doc.text is the standard document symbol. You can also reuse an icon value returned when reading one of your existing documents. Omit icon to use the default, or send null for no icon.

```json
{
  "title": "My Daily Journal",
  "icon": "doc.text"
}
```

## What happens next

The document has been created in the connected Space. With no destination specified, it is a top-level document. Keep data.id: use it to read the document, add content or move it later. The example below is an illustrative confirmation; your document ID will be different. Open the same Space in Penned to find your new document.

Relevant part of an illustrative result; your returned IDs and revisions will differ.

```json
{
  "data": {
    "status": "success",
    "id": "document-journal",
    "revision": "1"
  }
}
```

## Common problems

- **insufficient_permission**: Allow documents write. If you included content, also allow blocks write. To choose an existing folder or parent, use a key that can find that destination.
- **resource_not_found**: Check that the folder or parent ID came from this connected Space. A title such as Journals is not a folder ID.

## Useful request details

- `title` (optional): The title people will see in Penned.
- `subtitle` (optional): A short line below the document title. Send null to remove it.
- `icon` (optional): Use doc.text for the standard document symbol, reuse an icon returned by an existing document, or send null for no icon. Omit it to keep the default or existing icon.
- `folderID` (optional): Copy id from List folders to place this document in that folder.
- `parentDocumentID` (optional): Copy id from Find documents to create a nested page inside that document.
- `tipTapJSON` (optional): The content to put in the document. Use the complete paragraph, heading, list or other example in the content guide. A replacement must include the content you want to keep.

## Continue your workflow

- [Find documents](/docs/reference/documents/list)
- [Add content to a document](/docs/reference/blocks/insert)
- [Apply a document style](/docs/reference/styles/apply)
- [Move a document](/docs/reference/documents/move)
- [Write headings, lists and other content](/docs/guides/editor)
- [Choose an existing document style](/docs/guides/styles)
- [Resolve a request problem](/docs/errors)

