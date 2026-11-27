import {bucket,defineRailway,postgres,project,service,preserve} from "railway/iac";

// REVIEW ONLY. Explicitly approve the generated backend release and complete the
// deployment settings before copying this file to the backend repository.
// Approved target: asteriasmoons/penned-api (main); api.penned.im. Region and resource caps remain unset.
export default defineRailway((ctx)=>{
 if(ctx.environment!=="production")throw new Error("Penned uses only the production environment");
 const region=process.env.PENNED_APPROVED_BUCKET_REGION;
 if(!region)throw new Error("Choose the bucket region before provisioning");
 const name=process.env.PENNED_APPROVED_PROJECT_NAME;
 if(!name)throw new Error("Choose the Railway project before provisioning");
 if(process.env.PENNED_APPROVED_INFRASTRUCTURE!=="true")throw new Error("Infrastructure review gate closed");
 const db=postgres("Postgres");
 const uploads=bucket("Penned Attachments",{region});
 const backups=bucket("Penned Backups",{region});
 const common={
  NODE_ENV:"production",
  DATABASE_URL:db.env.DATABASE_URL,
  BUCKET:"${{Penned Attachments.BUCKET}}",
  ENDPOINT:"${{Penned Attachments.ENDPOINT}}",
  REGION:"${{Penned Attachments.REGION}}",
  ACCESS_KEY_ID:"${{Penned Attachments.ACCESS_KEY_ID}}",
  SECRET_ACCESS_KEY:"${{Penned Attachments.SECRET_ACCESS_KEY}}",
  BUCKET_PATH_STYLE:preserve(),
  DATABASE_POOL_MAX:preserve(),
  ACCOUNT_ENABLED:preserve(),
  NATIVE_SYNC_ENABLED:preserve(),
  NATIVE_MIGRATION_ENABLED:preserve(),
  CONNECT_ENABLED:preserve(),
  CONNECT_DOCS_ENABLED:preserve(),
  CONNECT_PLAYGROUND_ENABLED:preserve(),
  SYNC_WORKER_ENABLED:preserve(),
  ATTACHMENT_CLEANUP_ENABLED:preserve(),
  ASYNC_API_WORKER_ENABLED:preserve(),
  WEBHOOK_WORKER_ENABLED:preserve(),
  BACKUP_ENABLED:preserve(),
  BACKUP_PRUNE_ENABLED:preserve(),
  MONITORING_ENABLED:preserve(),
  INFRASTRUCTURE_READY_REQUIRED:preserve(),
  SYNC_CURSOR_KEY:preserve(),
  WEBHOOK_ENCRYPTION_KEY:preserve()
 };
 const backend=service("Penned Backend",{
  build:"npm run build",
  preDeploy:"npm run deploy:check && npm run db:migrate",
  start:"npm run start:backend",
  healthcheck:"/ready",healthcheckTimeout:120,replicas:1,
  env:{...common,APPLE_CLIENT_ID:preserve(),APPLE_SIGN_IN_AUDIENCES:preserve(),ACCOUNT_TRUST_RAILWAY_EDGE:preserve(),SUPABASE_URL:preserve(),SUPABASE_PUBLISHABLE_KEY:preserve(),
   APP_STORE_ENVIRONMENT:preserve(),APP_STORE_APP_ID:preserve(),APPLE_ROOT_CERTIFICATES_BASE64:preserve(),APP_STORE_PRODUCT_ENTITLEMENTS:preserve(),
   CONNECT_API_ORIGIN:preserve(),CONNECT_DOCS_ORIGIN:preserve(),MONITOR_LOG_INTERVAL_SECONDS:preserve(),MONITOR_SLOW_REQUEST_MS:preserve()}
 });
 const worker=service("Penned Worker",{
  build:"npm run build",
  preDeploy:"npm run deploy:check && node scripts/wait-for-schema.mjs --environment",
  start:"npm run start:infrastructure-worker",
  healthcheck:"/ready",healthcheckTimeout:120,replicas:1,
  env:{...common,
   RAILWAY_DOCKERFILE_PATH:"deployment/railway/Dockerfile.worker",
   BACKUP_BUCKET:"${{Penned Backups.BUCKET}}",
   BACKUP_ENDPOINT:"${{Penned Backups.ENDPOINT}}",
   BACKUP_REGION:"${{Penned Backups.REGION}}",
   BACKUP_ACCESS_KEY_ID:"${{Penned Backups.ACCESS_KEY_ID}}",
   BACKUP_SECRET_ACCESS_KEY:"${{Penned Backups.SECRET_ACCESS_KEY}}",
   BACKUP_BUCKET_PATH_STYLE:preserve(),BACKUP_ENCRYPTION_KEY:preserve(),BACKUP_INTERVAL_HOURS:preserve(),BACKUP_RETENTION_DAYS:preserve(),
   MONITOR_API_ORIGIN:preserve(),MONITOR_INTERVAL_SECONDS:preserve(),MONITOR_FAILURE_THRESHOLD:preserve(),MONITOR_QUEUE_LAG_SECONDS:preserve(),MONITOR_BACKUP_GRACE_HOURS:preserve(),MONITOR_ALERT_COOLDOWN_SECONDS:preserve(),MONITOR_ALERT_URL:preserve(),MONITOR_ALERT_TOKEN:preserve()}
 });
 // Deliberately no domains or GitHub sources: choose them explicitly during
 // authorized provisioning. Add custom domains only to the backend.
 return project(name,{resources:[db,uploads,backups,backend,worker]});
});
