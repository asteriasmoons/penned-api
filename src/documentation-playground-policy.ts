import {z} from 'zod';
import {AccessError} from './auth/authorization.js';
import {filterDocumentation,type DocOperation,type GrantMap} from './documentation-policy.js';
const inputs=z.object({parameters:z.record(z.string(),z.string().min(1).max(256)),query:z.record(z.string(),z.string().max(4096)).default({})}).strict();
export function playgroundOperation(catalog:DocOperation[],permissions:GrantMap,operationID:string){
 const op=filterDocumentation(catalog,permissions).find(item=>item.operationId===operationID);
 if(!op)throw new AccessError(403,'playground_operation_unavailable');
 return op;
}
export function validatePlaygroundOrigin(expected:string,origin:unknown,marker:unknown){
 if(origin!==expected||marker!=='1')throw new AccessError(403,'invalid_documentation_origin');
}
export function parsePlaygroundTarget(op:DocOperation,header:unknown){
 if(typeof header!=='string'||header.length>8192)throw new AccessError(422,'invalid_playground_target');
 let value:unknown;try{value=JSON.parse(decodeURIComponent(header));}catch{throw new AccessError(422,'invalid_playground_target');}
 const parsed=inputs.safeParse(value);if(!parsed.success)throw new AccessError(422,'invalid_playground_target');
 const {parameters,query}=parsed.data,expected=op.pathParameters??[];
 if(Object.keys(parameters).length!==expected.length||expected.some(k=>!Object.hasOwn(parameters,k)))throw new AccessError(422,'invalid_playground_parameters');
 for(const v of Object.values(parameters))if(v==='.'||v==='..'||/[\/\\\x00-\x1f\x7f]/.test(v))throw new AccessError(422,'invalid_playground_parameters');
 if(Object.keys(query).some(k=>!(op.queryParameters??[]).includes(k)))throw new AccessError(422,'invalid_query_parameter');
 return {parameters,query};
}
