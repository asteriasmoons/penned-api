export type NodeJSON = {type:string; attrs?:Record<string,unknown>; content?:NodeJSON[]; text?:string; marks?:unknown[]};
export type Block = {id:string; type:string; parentBlockId:string|null; index:number; path:number[]};
export function indexBlocks(root:NodeJSON):Block[] {
  if(root.type!=='doc') throw new Error('invalid_document');
  const blocks:Block[]=[]; const seen=new Set<string>();
  const walk=(node:NodeJSON,path:number[],parent:string|null)=>{
    if(path.length>128) throw new Error('document_depth_limit');
    const id=node.attrs?.id;
    if(typeof id==='string' && id.length){
      if(seen.has(id)) throw new Error('duplicate_block_id');
      seen.add(id); blocks.push({id,type:node.type,parentBlockId:parent,index:path[path.length-1]??0,path}); parent=id;
    }
    (node.content??[]).forEach((child,i)=>walk(child,[...path,i],parent));
  };
  walk(root,[],null); return blocks;
}
export function replaceBlock(root:NodeJSON,id:string,replacement:NodeJSON,validate:(document:NodeJSON)=>void):NodeJSON {
  const block=indexBlocks(root).find(b=>b.id===id);
  if(!block || !block.path.length) throw new Error('block_not_found');
  if(replacement.type!==block.type || replacement.attrs?.id!==id) throw new Error('block_identity_changed');
  const next=structuredClone(root); let parent=next;
  for(const i of block.path.slice(0,-1)) parent=parent.content![i];
  parent.content![block.index]=structuredClone(replacement);
  indexBlocks(next); validate(next); return next;
}
