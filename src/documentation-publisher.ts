import {operationStories} from './documentation-content.js';
import {guides,glossary,legacyGuides} from './documentation-guides.js';
import {contentRecipes} from './documentation-human.js';
import {contentWorkflows} from './documentation-content-workflows.js';
import {activityFor,authoredActivity,activityGroups,topicsFor,topicFor,examplesFor,publicInstructions,publicationIssues} from './documentation-public.js';
import type {DocOperation,Schema} from './documentation-policy.js';
export const slug=(value:string)=>value.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
export type Section={id:string;title:string;body:string};
export type Page={path:string;title:string;summary:string;category:string;sections:Section[];operationId?:string;group?:string;topic?:string;aliasOf?:string};
export type Publication={version:number;fingerprint:string;pages:Page[];coverage:{complete:boolean;operations:number;resources:number;pages:number;issues:{path?:string;operation?:string;issue:string}[];review:string};search:{path:string;title:string;category:string;summary:string;text:string}[]};
export const agentInstructions=publicInstructions;
// Internal export compatibility: clone without sharing the same mutable field
// description across unrelated properties. No inferred descriptions are added.
export function enrichSchema(schema:Schema|null|undefined){return schema?JSON.parse(JSON.stringify(schema)):schema;}
export const operationPath=(op:DocOperation)=>'reference/'+slug(op.group)+'/'+operationStories[op.operationId].slug;
const code=(language:string,value:any)=>'```'+language+'\n'+(typeof value==='string'?value:JSON.stringify(value,null,2))+'\n```';
const section=(id:string,title:string,body:string):Section=>({id,title,body});
function operationSections(op:DocOperation,items:DocOperation[]):Section[]{
 const a=activityFor(op),language=a.first.code?.language??(a.first.body!==undefined?'json':'http'),source=a.first.code?.source??(a.first.body!==undefined?a.first.body:op.method+' '+op.path+(a.first.query?'?'+new URLSearchParams(a.first.query):''));
 const permissions=[...op.requirements,...(op.extraRequirements??[])].map(r=>r.category+' '+r.action.replace('_',' and ')).join(', ');
 const needs=['Use your [connection URL and API key](/docs/getting-started).'+(op.connectionScoped===false?' For this activity, use the API host without /connections/... .':''),...(permissions?['Allow '+permissions+'.']:[]),...a.needs];
 if(op.group==='Shortcuts'&&op.idempotencyKey==='required')needs.push('Use the dedicated saved-shortcut execution instructions.');
 if(op.revisionHeader&&!a.first.code)needs.push('Set PENNED_REVISION to revision from the latest read of this saved shortcut.');
 const sections=[section('overview','What this does',a.goal),section('when-to-use-this-endpoint','When to use it',a.when),section('prerequisites','What you need',needs.map(n=>'- '+n).join('\n')),
  section('request-examples',a.first.title,a.first.explanation+(op.pathParameters?.length?'\n\nThe item IDs in this example are illustrative. Replace them with the values obtained in What you need.':'')+'\n\n'+code(language,source))];
 if(a.options.length)sections.push(section('request-body',a.id==='post_v1_documents'?'Customize your document':'Useful options',a.options.map(option=>'### '+option.title+'\n\n'+option.explanation+(option.body!==undefined?'\n\n'+code('json',option.body):option.query?'\n\n'+code('shell',examplesFor(op,option).cURL):'')).join('\n\n')));
 const result=a.result===null?'':('\n\nRelevant part of an illustrative result; your returned IDs and revisions will differ.\n\n'+code('json',a.result));
 sections.push(section('response-overview','What happens next',a.after+result));
 sections.push(section('error-handling','Common problems',a.problems.length?a.problems.map(p=>'- **'+p.code+'**: '+p.advice).join('\n'):a.help));
 const ownQueries=new Set(authoredActivity(op.operationId).queries.map(f=>f.name));
 const reference=[...a.inputs,...a.queries.filter(f=>ownQueries.has(f.name))];
 if(reference.length)sections.push(section('additional-reference','Useful request details',reference.map(f=>'- `'+f.name+'`'+(f.required?' (required)':' (optional)')+': '+f.description+(f.choices?' Choices: '+f.choices.map(v=>'`'+String(v)+'`').join(', ')+'.':'')).join('\n')));
 const related=a.related.flatMap(id=>{const next=items.find(o=>o.operationId===id);return next?['- ['+authoredActivity(id).title+'](/docs/'+operationPath(next)+')']:[];});
 if(op.operationId==='post_v1_documents')related.push('- [Write headings, lists and other content](/docs/guides/editor)','- [Choose an existing document style](/docs/guides/styles)');
 sections.push(section('related-operations','Continue your workflow',[...related,'- [Resolve a request problem](/docs/errors)'].join('\n')));
 return sections;
}
const commonProblems=[
 ['invalid_key','The key was not accepted','Use the complete current secret shown when creating the key, not its ID or masked prefix. Check the Authorization header and the connection URL. Replace or recreate the key in Penned if necessary.'],
 ['insufficient_permission','This key cannot do that activity','Compare the access listed under What you need with this key\'s permissions in Penned. Writing a document body also needs blocks write; inspecting it needs blocks read.'],
 ['resource_not_found','The selected item could not be found','Find the item again with this connection. Copy its actual ID, not its title or an ID from another Space. It may have been removed or be unavailable to this key.'],
 ['stale_revision','The item changed since you read it','Read the item again, review the intended change and use the newly returned revision. A block change uses its document\'s revision.'],
 ['stale_occurrence','The task instance changed','Read task occurrences again. Confirm that current.id is the instance you intend to change, then use that value.'],
 ['task_version_required','Choose the task instance you read','Copy occurrenceID or revision from Read task. Penned assigned these values; do not create a request key.'],
 ['tab_reordering_in_app_only','Change tab order in Penned','You can add, rename, fill and remove tabs through the API, but existing tabs keep their relative order. Reorder them in the app.'],
 ['in_app_content_only','This content is maintained in Penned','The API preserves app-managed content. Edit supported surrounding blocks individually instead of removing their containing section.'],
 ['icon_settings_in_app_only','Choose and customize this icon in Penned','Change the allowed text and appearance settings through the API without sending icon names, images or icon colors.'],
 ['duplicate_calendar_date','This Calendar already has that date','Find its existing date-panel ID in Read content and update or append to that panel. Do not add a second panel for the same date.'],
 ['document_already_has_collection','Choose another owning document','Each collection has its own owning document in Penned. Create or select a document that does not already own a collection; an existing collection can be referenced without creating another definition.'],
 ['invalid_request_schema','A request value was not accepted','Compare your request with the activity\'s working example. Check spelling, required values and JSON punctuation. Do not add fields from a different activity.'],
 ['rate_limit_exceeded','Requests are arriving too quickly','Wait for Retry-After when supplied and slow down. See Recover from a busy service.']
];
export function publishDocumentation(operations:DocOperation[],_permissions?:unknown,_editor?:unknown,options:{strictLinks?:boolean}={}):Publication{
 const items=operations.filter(o=>o.enabled),pages:Page[]=[],issues:Publication['coverage']['issues']=[];
 const add=(path:string,title:string,summary:string,category:string,sections:Section[],extras:Partial<Page>={})=>pages.push({path,title,summary,category,sections,...extras});
 const link=(op:DocOperation)=>'- ['+authoredActivity(op.operationId).title+'](/docs/'+operationPath(op)+') — '+authoredActivity(op.operationId).when;
 for(const guide of guides)add(guide.path,guide.title,guide.summary,guide.path.startsWith('guides/')?'Guides':'Start here',guide.sections.map(s=>section(s.id??slug(s.title),s.title,s.body)));
 const content=pages.find(p=>p.path==='guides/editor')!;
 content.sections.push(...contentRecipes.map(r=>section(r.id,r.title,r.explanation+'\n\n'+code('json',r.example))));
 content.sections.push(...contentWorkflows.map(w=>section(w.id,w.title,w.introduction+'\n\n'+w.steps.map((s,i)=>(i+1)+'. '+s.instruction+'\n\n'+s.method+' '+s.path+(s.body===undefined?'':'\n\n'+code('json',s.body))).join('\n\n'))));
 const groups=[...new Set(items.map(o=>o.group))];
 const objectives=topicsFor(items);
 for(const objective of objectives)add('activities/'+objective.id,objective.title,objective.intro,'Activities',[section('choose-an-activity','Choose what you want to do',objective.items.map(link).join('\n'))],{topic:objective.id});
 for(const group of groups){
  const guidance=activityGroups[group];if(!guidance){issues.push({path:group,issue:'Author an objective for this activity group'});continue;}
  const selected=items.filter(o=>o.group===group);
  add('reference/'+slug(group),guidance.title,guidance.intro,'Activities',[section('choose-an-activity','Choose what you want to do',selected.map(link).join('\n'))],{group,aliasOf:'activities/'+topicFor(selected[0].operationId).id});
  const existing=pages.find(p=>p.path==='guides/'+slug(group));
  if(existing)existing.sections.push(section('choose-an-activity','Choose an activity',selected.map(link).join('\n')));
  else add('guides/'+slug(group),guidance.title,guidance.intro,'Guides',[section('choose-an-activity','Choose an activity',selected.map(link).join('\n'))],{group});
 }
 for(const op of items){
  const a=authoredActivity(op.operationId);
  if(!a.goal||!a.when||!a.first.explanation||!a.after||!a.evidence.length)issues.push({operation:op.operationId,issue:'Activity needs an authored purpose, scenario, instructions, outcome and evidence'});
  add(operationPath(op),a.title,a.goal,'Activity',operationSections(op,items),{operationId:op.operationId,group:op.group,topic:topicFor(op.operationId).id});
 }
 add('errors','Resolve a request problem','Find a practical next step without repeating a failing request.','Help',commonProblems.map(([id,title,body])=>section(slug(id),title,'`'+id+'`\n\n'+body)).concat([section('more-help','Keep the useful details','Keep the activity, HTTP status and error.requestId for support. Do not share your secret key. A 202 response means wait for completion, not retry creation immediately.')]));
 add('glossary','Words used in these guides','Short explanations for the terms you need when sending a request.','Help',Object.entries(glossary).map(([title,body])=>section(slug(title),title,body)));
 add('exports','Use Penned with your tools','Save the guides or import the deliberately scoped public integration reference.','Help',[section('read-offline','Read offline','[Readable Markdown](/docs/exports/markdown) contains the same instructions and examples as the website.'),section('connect-a-tool','Connect a tool','[OpenAPI](/docs/exports/openapi) describes selected public request fields with practical examples. [Postman](/docs/exports/postman) provides requests with instructions for obtaining your own IDs. Neither includes private editor or service definitions.'),section('work-with-an-ai-assistant','Work with an AI assistant','Give an assistant the [public integration bundle](/docs/exports/agent) or [complete activity guide](/docs/exports/llms-full). These explain the supported activities, URLs, permissions, examples and useful results. [Content examples](/docs/exports/editor) show finite requests for writing and formatting, not editor definitions. Never include a real key in shared documentation.'),section('apple-shortcuts','Apple Shortcuts','The Getting started guide explains how to send a public API request with Get Contents of URL. Dedicated Apple Shortcuts instructions can also remain linked separately in navigation.')]);
 add('changelog','Documentation updates','What changed in this edition of the guides.','Help',[section('this-edition','This edition','Activities now start with an authored objective, working request and useful result. Public downloads follow the same information boundaries. No dated API release history is claimed here, and these documentation changes do not change API behavior.')]);
 const activityList=objectives.map(t=>'- ['+t.title+'](/docs/activities/'+t.id+') — '+t.intro).join('\n');
 add('reference','Choose an API activity','Start with what you want to accomplish, then follow its request and outcome.','Activities',[section('choose-an-activity','Choose an activity',activityList)]);
 add('guides','Learn a workflow','Understand the shared steps once, then use the activity that matches your goal.','Guides',[section('start-small','Start small','[Make your first request](/docs/getting-started) · [Create writing](/docs/guides/editor) · [Add a file](/docs/guides/attachments) · [Repeat a task](/docs/guides/task-schedules) · [Fill a collection](/docs/guides/collection-configuration)'),section('choose-a-goal','Choose a goal',activityList)]);
 add('tutorials','Follow a useful activity','Work through a small complete task before combining more requests.','Guides',[section('learn-by-doing','Learn by doing',items.filter(o=>['post_v1_documents','put_v1_daily_notes_date','post_v1_tasks_id_complete','post_v1_collections_id_entries','post_v1_attachments'].includes(o.operationId)).map(link).join('\n'))]);
 add('workflows','Put activities together','Use a result from one activity as the input to the next.','Guides',[section('capture-and-organize','Capture and organize writing','Find or create a folder. Create a document in it and retain the new document ID. Add writing, then choose a saved style if needed. Use the IDs returned by each activity, not its title.'),section('daily-routine','Prepare a daily routine','Choose a daily-note template once. Create or find the intended day\'s note, keep its document ID, and add your writing. A scheduled integration or Apple Shortcut can call this sequence; the API does not schedule an external workflow on your behalf.'),section('connect-the-next-step','Choose the next activity',activityList)]);
 add('','Penned API','Create writing, organize your Space and connect Penned to the tools you use.','Penned',[section('begin','Start with something useful','Make a journal, add a task, organize a folder or run a prepared automation. You do not need to study Penned\'s implementation to begin. [Connect Penned and make your first request](/docs/getting-started).'),section('choose-your-goal','What would you like to do?',activityList),section('learn-one-step','Learn one shared step','[Use your key safely](/docs/authentication) · [Choose permissions](/docs/permissions) · [Find the right item](/docs/concepts) · [Resolve a problem](/docs/errors)')]);
 const alias=(path:string,target:string)=>{if(pages.some(p=>p.path===path))return;const p=pages.find(p=>p.path===target);if(p)pages.push({...p,path,aliasOf:target});};
 alias('data-models','guides');alias('data-models/editor','guides/editor');alias('data-models/permissions','permissions');
 for(const group of groups)alias('data-models/'+slug(group),'reference/'+slug(group));
 for(const [old,target]of Object.entries(legacyGuides))alias(old,target);
 // Preserve previous guide bookmarks even in a scope without that category.
 for(const group of Object.keys(activityGroups))if(!pages.some(p=>p.path==='guides/'+slug(group)))add('guides/'+slug(group),activityGroups[group].title,activityGroups[group].intro,'Guides',[section('choose-access','Choose the access you need','This connection does not currently include these activities. Read [permissions](/docs/permissions) or browse the activities available to your key.')]);
 const paths=new Set(pages.map(p=>p.path));
 for(const p of pages){
  if(pages.filter(other=>other.path===p.path).length!==1)issues.push({path:p.path,issue:'Duplicate permanent address'});
  for(const s of p.sections){
   for(const issue of publicationIssues(s.body,p.path+'#'+s.id))issues.push({path:p.path,issue});
   s.body=s.body.replace(/\[([^\]]+)\]\(\/docs\/([^\s)#]+)(#[^\s)]*)?\)/g,(match,label,path,fragment)=>{
    if(path.startsWith('exports/'))return match;
    const target=pages.find(p=>p.path===path),anchor=fragment?.slice(1);
    if(!target||anchor&&!target.sections.some(s=>s.id===anchor)){
     if(options.strictLinks)issues.push({path:p.path,issue:'Fix this authored link: '+match});
     return label;
    }
    return match;
   });
  }
 }
 const preferred=['','getting-started','authentication','permissions','concepts','guides','reference'];
 pages.sort((a,b)=>{const ai=preferred.indexOf(a.path),bi=preferred.indexOf(b.path);return (ai<0?99:ai)-(bi<0?99:bi);});
 const search=pages.filter(p=>!p.aliasOf).flatMap(p=>[{path:p.path,title:p.title,category:p.category,summary:p.summary,text:p.sections.map(s=>s.title+' '+s.body).join(' ')},...p.sections.map(s=>({path:p.path+'#'+s.id,title:p.title+' / '+s.title,category:p.category,summary:s.body.replace(/```[\s\S]*?```/g,'').replace(/[`#*]/g,'').slice(0,240),text:s.title+' '+s.body}))]);
 return {version:3,fingerprint:'activity-guides-v3',pages,search,coverage:{complete:!issues.length,operations:items.length,resources:groups.length,pages:pages.length,issues,review:'Automated publishing checks are not a judgment of accuracy, usefulness or reading quality. Review the generated activity text and examples before approving publication.'}};
}
export function pageMarkdown(page:Page){return '# '+page.title+'\n\n'+(page.operationId?'':page.summary+'\n\n')+page.sections.map(s=>'## '+s.title+'\n\n'+s.body).join('\n\n')+'\n';}
export function publicationMarkdown(publication:Publication){return publication.pages.filter(p=>!p.aliasOf).map(pageMarkdown).join('\n---\n\n');}
