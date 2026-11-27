import {Temporal} from '@js-temporal/polyfill';
import {AccessError} from './auth/authorization.js';
export type RepeatRule={frequency:'daily'|'weekdays'|'weekly'|'monthly'|'yearly';interval:number;weekdays:number[];hour:number;minute:number;timeZoneID:string;anchor:number;anchorDay?:number|null;anchorMonth?:number|null};
const int=(x:unknown,min:number,max:number)=>typeof x==='number'&&Number.isInteger(x)&&x>=min&&x<=max;
const instant=(seconds:number)=>Temporal.Instant.fromEpochMilliseconds(Math.round(seconds*1000));
export function validateRule(r:RepeatRule){
 if(!r||!['daily','weekdays','weekly','monthly','yearly'].includes(r.frequency)||!int(r.interval,1,365)||!int(r.hour,0,23)||!int(r.minute,0,59)||!Number.isFinite(r.anchor)||!Array.isArray(r.weekdays)||r.weekdays.some(v=>!int(v,1,7))||r.frequency==='weekdays'&&r.interval!==1||r.anchorDay!=null&&!int(r.anchorDay,1,31)||r.anchorMonth!=null&&!int(r.anchorMonth,1,12))throw new AccessError(422,'invalid_task_schedule');
 try{instant(r.anchor).toZonedDateTimeISO(r.timeZoneID);}catch{throw new AccessError(422,'invalid_time_zone');}return r;
}
function timed(day:Temporal.PlainDate,r:RepeatRule){
 // Foundation Calendar.nextDate(.nextTime, .first): choose first occurrence of repeated wall time, first valid minute after a DST gap.
 let time=day.toPlainDateTime({hour:r.hour,minute:r.minute});
 for(let i=0;i<=1440&&time.toPlainDate().equals(day);i++,time=time.add({minutes:1})){
  const z=time.toZonedDateTime(r.timeZoneID,{disambiguation:'earlier'});
  if(z.toPlainDateTime().equals(time))return z.epochMilliseconds/1000;
 }
 throw new AccessError(422,'invalid_task_schedule');
}
const foundationDay=(day:Temporal.PlainDate)=>day.dayOfWeek%7+1;
const monday=(day:Temporal.PlainDate)=>day.subtract({days:day.dayOfWeek-1});
export function nextOccurrence(rule:RepeatRule,scheduled:number){
 const r=validateRule(rule);if(!Number.isFinite(scheduled))throw new AccessError(422,'invalid_task_schedule');
 const day=instant(scheduled).toZonedDateTimeISO(r.timeZoneID).toPlainDate(),anchor=instant(r.anchor).toZonedDateTimeISO(r.timeZoneID).toPlainDate();
 if(r.frequency==='daily')return timed(day.add({days:r.interval}),r);
 if(r.frequency==='weekdays'||r.frequency==='weekly'){
  const days=r.frequency==='weekdays'?[2,3,4,5,6]:r.weekdays.length?r.weekdays:[foundationDay(anchor)];
  for(let i=1;i<=r.interval*7+7;i++){const candidate=day.add({days:i});if(!days.includes(foundationDay(candidate)))continue;
   if(r.frequency==='weekly'&&(monday(anchor).until(monday(candidate),{largestUnit:'day'}).days/7)%r.interval!==0)continue;
   return timed(candidate,r);
  }
  throw new AccessError(422,'invalid_task_schedule');
 }
 let month=day.with({day:1}).add(r.frequency==='monthly'?{months:r.interval}:{years:r.interval});
 if(r.frequency==='yearly')month=month.with({month:r.anchorMonth??anchor.month});
 return timed(month.with({day:Math.min(r.anchorDay??anchor.day,month.daysInMonth)}),r);
}
export function isFutureOccurrence(r:RepeatRule,current:number,requested:number){
 if(!Number.isFinite(requested)||requested<=current)return false;
 // Bound work to prevent untrusted recurrence requests from exhausting the server.
 let next=current;
 for(let i=0;i<10000&&next<requested;i++){const v=nextOccurrence(r,next);if(v<=next)throw new AccessError(422,'invalid_task_schedule');next=v;}
 return next===requested;
}
