// Pure policy. No database connection or object deletion is performed here.
export type RetentionRow={id:string;status:string;completed_at:Date|string|null;object_count:string|number|null;manifest_key:string|null};
export function retentionCandidates(rows:RetentionRow[],now:number,days:number,freshnessHours:number){
 if(!Number.isFinite(now)||!Number.isInteger(days)||days<1||days>3650||!Number.isInteger(freshnessHours)||freshnessHours<1)throw new Error('Invalid backup retention configuration');
 const at=(row:RetentionRow)=>row.completed_at===null?NaN:new Date(row.completed_at).getTime();
 const verified=rows.filter(r=>r.status==='verified'&&Number.isFinite(at(r))&&at(r)<=now).sort((a,b)=>at(b)-at(a)||a.id.localeCompare(b.id));
 const newest=verified[0];
 if(!newest||now-at(newest)>freshnessHours*3600000)return [];
 return rows.filter(r=>r.id!==newest.id&&['verified','pruning'].includes(r.status)&&Number.isFinite(at(r))&&at(r)<at(newest)&&at(r)<now-days*86400000);
}
export function* backupKeys(row:RetentionRow):Generator<string>{
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(row.id))throw new Error('Invalid backup identity');
 const root='penned-backup/v1/'+row.id+'/';
 const count=Number(row.object_count);
 if(row.manifest_key!==root+'complete.json'||row.object_count===null||!Number.isSafeInteger(count)||count<0||count>1000000)throw new Error('Invalid backup inventory');
 // Remove completion marker first so an interrupted cleanup cannot advertise a recoverable set.
 yield root+'complete.json';yield root+'database.bin';yield root+'manifest.bin';
 for(let i=0;i<count;i++)yield root+'assets/'+String(i);
}
