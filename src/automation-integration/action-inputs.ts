import type {PoolClient} from 'pg';
import type {ResourceScope} from '../resource-scope.js';
import {documentRow,folderRow} from '../resource-scope.js';
import {rowRevision} from '../api/behavior.js';
import {attachmentRevision} from '../attachment-policy.js';
import {taskRow} from '../resource-tasks.js';
import {attachmentRow} from '../attachment-service.js';

// Missing concurrency tokens are resolved inside the existing authorized action
// transaction. Explicit tokens from saved shortcuts are never replaced.
export async function resolveActionInputs(db:PoolClient,scope:ResourceScope,operation:string,params:Record<string,string>,body:Record<string,any>){
 if(operation==='post_v1_tasks'&&body.documentID&&body.revision===undefined)body.revision=String((await documentRow(db,scope,body.documentID)).revision);
 if(operation.includes('_v1_tasks_')&&params.id&&body.occurrenceID===undefined&&!operation.startsWith('get_'))body.occurrenceID=(await taskRow(db,scope,params.id)).metadataJSON.occurrenceID;
 if(operation==='patch_v1_tasks_id'&&body.config?.scheduledAt===null){if(body.config.reminderEnabled===undefined)body.config.reminderEnabled=false;if(body.config.recurrence===undefined)body.config.recurrence=null;}
 if(operation==='post_v1_templates_id_instantiate'&&body.appendToID&&body.appendRevision===undefined)body.appendRevision=String((await documentRow(db,scope,body.appendToID)).revision);
 if(operation==='delete_v1_attachments_id'&&body.revision===undefined)body.revision=attachmentRevision(await attachmentRow(db,scope,params.id,false,true));
 if(['patch_v1_folders_id','delete_v1_folders_id','post_v1_folders_id_move'].includes(operation)&&body.revision===undefined)body.revision=rowRevision(await folderRow(db,scope,params.id));
 if(['post_v1_documents_id_move','post_v1_folders_id_move','post_v1_documents_documentId_blocks_blockId_move'].includes(operation)&&body.parentID===undefined)body.parentID=null;
 if(operation==='post_v1_documents_id_move'&&body.folderID===undefined)body.folderID=null;
 if(operation==='patch_v1_documents_documentId_blocks_blockId'&&body.node&&typeof body.node==='object'&&!body.node.attrs?.id)body.node={...body.node,attrs:{...body.node.attrs,id:params.blockId}};
 if(operation==='post_v1_documents_documentId_blocks'&&body.parentID&&body.index===undefined){const destination:Record<string,any>={...body,documentID:params.documentId};await resolveDomainInputs(db,scope,destination);body.index=destination.index;}
}

export async function resolveDomainInputs(db:PoolClient,scope:ResourceScope,body:Record<string,any>){
 if(!body.parentID||body.index!==undefined||!body.documentID)return;
 const document=await documentRow(db,scope,body.documentID);
 let parent:any;
 const visit=(node:any)=>{if(node.attrs?.id===body.parentID)parent=node;for(const child of node.content??[])visit(child);};
 visit(document.tipTapJSON);
 if(parent)body.index=parent.content?.length??0;
}
