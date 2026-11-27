import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { transaction } from './database.js';
import { AccessError } from './auth/authorization.js';
import { requireAccount } from './account-service.js';
import { permissionCatalog,normalizeGrants } from './connection-permissions.js';
import { listConnections,createConnection,updateConnection,revokeConnection,listKeys,createKey,updateKey,rotateKey,revokeKey } from './connection-service.js';
const prefix='/internal/connections';
const name=z.string().trim().min(1).max(200);
const description=z.string().max(2000).nullable().optional();
const grants=z.record(z.string(),z.unknown());
const id=z.string().min(1).max(256);
const params=z.object({connectionId:id});
const keyParams=params.extend({keyId:id});
const spaceParams=z.object({spaceId:id});
function parse<T>(schema:z.ZodType<T>,body:unknown):T {
 const r=schema.safeParse(body);if(!r.success)throw new AccessError(400,'invalid_request');return r.data;
}
export function registerConnectionRoutes(app:FastifyInstance) {
 app.addHook('onSend',async(req,reply,payload)=>{if(req.url.startsWith(prefix))reply.header('Cache-Control','no-store');return payload;});
 app.get(prefix+'/permissions',async req=>transaction(async db=>{await requireAccount(db,req.headers.authorization);return permissionCatalog();}));
 app.post(prefix+'/permissions/preview',async req=>transaction(async db=>{await requireAccount(db,req.headers.authorization);return {permissions:normalizeGrants(parse(z.object({permissions:grants}).strict(),req.body).permissions)};}));
 app.get(prefix+'/spaces/:spaceId',async req=>transaction(async db=>listConnections(db,await requireAccount(db,req.headers.authorization),parse(spaceParams,req.params).spaceId)));
 app.post(prefix+'/spaces/:spaceId',async req=>transaction(async db=>createConnection(db,await requireAccount(db,req.headers.authorization),parse(spaceParams,req.params).spaceId,parse(z.object({name,description}).strict(),req.body))));
 app.patch(prefix+'/:connectionId',async req=>transaction(async db=>updateConnection(db,await requireAccount(db,req.headers.authorization),parse(params,req.params).connectionId,parse(z.object({name:name.optional(),description}).strict(),req.body))));
 app.delete(prefix+'/:connectionId',async req=>transaction(async db=>revokeConnection(db,await requireAccount(db,req.headers.authorization),parse(params,req.params).connectionId)));
 app.get(prefix+'/:connectionId/keys',async req=>transaction(async db=>listKeys(db,await requireAccount(db,req.headers.authorization),parse(params,req.params).connectionId)));
 app.post(prefix+'/:connectionId/keys',async req=>transaction(async db=>createKey(db,await requireAccount(db,req.headers.authorization),parse(params,req.params).connectionId,parse(z.object({name,permissions:grants}).strict(),req.body))));
 app.patch(prefix+'/:connectionId/keys/:keyId',async req=>{const p=parse(keyParams,req.params);return transaction(async db=>updateKey(db,await requireAccount(db,req.headers.authorization),p.connectionId,p.keyId,parse(z.object({name:name.optional(),permissions:grants.optional()}).strict(),req.body)));});
 app.post(prefix+'/:connectionId/keys/:keyId/regenerate',async req=>{const p=parse(keyParams,req.params);return transaction(async db=>rotateKey(db,await requireAccount(db,req.headers.authorization),p.connectionId,p.keyId));});
 app.delete(prefix+'/:connectionId/keys/:keyId',async req=>{const p=parse(keyParams,req.params);return transaction(async db=>revokeKey(db,await requireAccount(db,req.headers.authorization),p.connectionId,p.keyId));});
}
