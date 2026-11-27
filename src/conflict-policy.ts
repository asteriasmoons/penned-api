import {AccessError} from './auth/authorization.js';
// UTC instants, never device-local civil dates. Server caps future clock skew.
// A matching causal base is not a competing write, even when the device clock is slow.
export function normalizeEditTime(value:string,serverNow:string):string{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))throw new AccessError(422,'invalid_edit_timestamp');
 const n=Date.parse(value),now=Date.parse(serverNow);
 if(!Number.isFinite(n)||!Number.isFinite(now))throw new AccessError(422,'invalid_edit_timestamp');
 return new Date(Math.min(n,now)).toISOString();
}
export function compareVersions(incoming:string,current:string):number{
 return Math.sign(Date.parse(incoming)-Date.parse(current));
}
export function chooseConflictOutcome(input:{incoming:string;current:string;stale:boolean;deleted:boolean}):'incoming'|'current'{
 if(input.deleted)return 'current';
 if(!input.stale)return 'incoming';
 return compareVersions(input.incoming,input.current)>0?'incoming':'current';
}
// These are semantic contradictions, not transport failures, access errors or malformed requests.
export const automaticConflictCodes=new Set(['sync_target_missing','sync_target_deleted','sync_dependency_target_missing','sync_dependency_superseded','space_identity_exists','native_identity_already_used','stale_occurrence','task_block_unavailable','shared_task_update_required','task_reference_mismatch','daily_note_collision','restore_parent_first','last_active_space','choose_default_space_first','space_requires_resource_retirement','shared_collection_reference_requires_removal','shared_attachment_reference_requires_reconciliation','attachment_reference_outside_mutable_scope','collection_value_confirmation_required','last_collection_view','sync_record_constraint_conflict','attachment_identity_already_used','attachment_path_already_used','attachment_not_found','document_not_found','folder_not_found','task_not_found','template_not_found','calendar_note_not_found','snapshot_not_found','style_not_found','entry_not_found','view_not_found','collection_not_found','stale_revision','cyclic_document_move','cyclic_folder_move','cyclic_block_move','invalid_block_position','block_not_found','block_identity_changed','attachment_object_missing','attachment_document_mismatch','document_unavailable','parent_unavailable','template_unavailable','template_parent_mismatch','invalid_attachment_reference','shared_task_cross_space','shared_task_scope_mismatch','purge_reference_requires_reconciliation','template_root_requires_template_deletion','space_archived','choose_daily_note_template','view_field_mismatch','invalid_kanban_membership']);
