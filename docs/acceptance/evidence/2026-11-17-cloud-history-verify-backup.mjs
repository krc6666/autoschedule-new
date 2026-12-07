import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

const backupPath = process.argv[2];
if (!backupPath) throw new Error("Pass the downloaded CSV path");
const backupText = execFileSync(
  "python",
  [
    "-X",
    "utf8",
    "-c",
    `
import csv,sys,json
csv.field_size_limit(64*1024*1024)
with open(sys.argv[1],encoding='utf-8-sig',newline='') as f:
 rows=list(csv.DictReader(f))
assert len(rows)==1 and 'database_data_backup' in rows[0]
raw=rows[0]['database_data_backup']
value=json.loads(raw)
assert all(isinstance(value.get(k),list) for k in ['workspace','admin','publications'])
assert len(value['workspace'])==1
sys.stdout.write(raw)
`,
    backupPath,
  ],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
);
const db = new PGlite();
let stage = "digest";
try {
  const expected = {};
  for (const [key, order] of [
    ["workspace", "singleton"],
    ["admin", "singleton"],
    ["publications", "token"],
  ]) {
    const normalized =
      key === "workspace"
        ? "item || jsonb_build_object('updated_at', (item->>'updated_at')::timestamptz)"
        : "item";
    expected[key] = (
      await db.query(
        `select md5(coalesce(jsonb_agg(${normalized} order by item->>'${order}'), '[]'::jsonb)::text) as digest
      from jsonb_array_elements($1::jsonb->'${key}') item`,
        [backupText]
      )
    ).rows[0].digest;
  }
  const sql = `-- Read-only installation and data-preservation check against the downloaded backup.
-- Results contain booleans only, never staff names or workspace contents.
select
  (select md5(coalesce(jsonb_agg(to_jsonb(w) - 'uploader_id' - 'uploader_label' order by singleton), '[]'::jsonb)::text)
    from public.autoschedule_workspace w) = '${expected.workspace}'
  and (select md5(coalesce(jsonb_agg(to_jsonb(a) order by singleton), '[]'::jsonb)::text)
    from public.autoschedule_admin a) = '${expected.admin}'
  and (select md5(coalesce(jsonb_agg(to_jsonb(p) order by token), '[]'::jsonb)::text)
    from public.autoschedule_publications p) = '${expected.publications}' as data_preserved,
  (select count(*) = 3 and bool_and(c.relrowsecurity)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in
      ('autoschedule_audit_entries', 'autoschedule_audit_changes', 'schedule_versions')) as rls_ready,
  not exists (select 1 from unnest(array[
    to_regprocedure('public.cloud_list_audit(bigint)'),
    to_regprocedure('public.cloud_audit_details(bigint,integer)'),
    to_regprocedure('public.cloud_list_workspace_versions()'),
    to_regprocedure('public.cloud_read_workspace_version(bigint)'),
    to_regprocedure('public.cloud_restore_workspace_version(bigint,bigint)')
  ]) f where f is null) as rpc_ready,
  (select count(*) = 2 and bool_and(tgenabled in ('O', 'A'))
    from pg_trigger where tgrelid = 'public.autoschedule_workspace'::regclass
    and tgname in ('autoschedule_workspace_audit', 'autoschedule_workspace_versions')) as triggers_ready,
  (select not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in
      ('autoschedule_audit_entries', 'autoschedule_audit_changes', 'schedule_versions')
    and (has_table_privilege('anon', c.oid, 'SELECT')
      or has_table_privilege('authenticated', c.oid, 'SELECT'))
  )) as direct_access_blocked;
`;
  const prefix = "docs/acceptance/evidence/2026-11-17-cloud-history-";
  writeFileSync(`${prefix}verify-installed.sql`, sql);
  // Check the preservation expression using the exact backup JSON, without JS number conversion.
  stage = "local-schema";
  await db.exec(`create table public.autoschedule_workspace as
    select null::boolean as singleton, null::bigint as version, null::jsonb as model, null::timestamptz as updated_at where false;
    create table public.autoschedule_admin(singleton boolean, user_id uuid);
    create table public.autoschedule_publications(token uuid, group_id text, schedule_date date, snapshot jsonb);`);
  stage = "local-load";
  for (const [table, key] of [
    ["autoschedule_workspace", "workspace"],
    ["autoschedule_admin", "admin"],
    ["autoschedule_publications", "publications"],
  ]) {
    await db.query(
      `insert into public.${table} select * from jsonb_populate_recordset(null::public.${table}, $1::jsonb->'${key}')`,
      [backupText]
    );
  }
  stage = "digest-round-trip";
  const preservation =
    sql.slice(
      sql.indexOf("select\n"),
      sql.indexOf("as data_preserved,") + "as data_preserved".length
    ) + ";";
  if ((await db.query(preservation)).rows[0].data_preserved !== true)
    throw new Error("Backup digest round-trip failed");
  const bytes = readFileSync(backupPath);
  const report = {
    backupFilePresent: true,
    backupBytes: bytes.length,
    backupSha256: createHash("sha256").update(bytes).digest("hex"),
    validDatabaseBackup: true,
    postgresDigestRoundTripPassed: true,
    personalContentsNotExported: true,
    remotePreservationNotYetChecked: true,
  };
  writeFileSync(
    `${prefix}backup-verified.json`,
    JSON.stringify(report, null, 2) + "\n"
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(
    JSON.stringify({
      verificationFailed: true,
      stage,
      code: error.code ?? null,
      kind: error.name,
    })
  );
  process.exitCode = 1;
} finally {
  await db.close();
}
