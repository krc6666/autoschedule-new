import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

const prefix = "docs/acceptance/evidence/2026-11-17-cloud-history-";
const install = readFileSync(`${prefix}install.sql`, "utf8");
const backup = readFileSync(`${prefix}backup.sql`, "utf8");
for (const source of [
  "supabase/migrations/202611150002_operation_audit.sql",
  "supabase/migrations/202611170001_workspace_versions.sql",
]) {
  const raw = readFileSync(source, "utf8").replace(/\r\n/g, "\n");
  const body = raw
    .replace(/^begin;\s*$/im, "")
    .replace(/^commit;\s*$/im, "")
    .trim();
  assert(install.includes(body), "Install must consume unchanged original SQL");
  assert(install.includes(createHash("sha256").update(raw).digest("hex")));
}
const admin = "00000000-0000-4000-8000-000000000001";
const model = {
  version: 12,
  activeGroupId: "A",
  shared: { templates: [] },
  groups: {
    A: {
      staff: [{ id: "a", name: "Test A" }],
      assignments: [],
      settings: { example: "original" },
    },
    B: { staff: [{ id: "b", name: "Test B" }], assignments: [], settings: {} },
  },
};
const data = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0].data;
async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    insert into auth.users values ('${admin}', 'test@example.invalid');
  `);
  await db.exec(
    readFileSync("supabase/migrations/202611150001_cloud_workspace.sql", "utf8")
  );
  await db.query("insert into public.autoschedule_admin values (true, $1)", [
    admin,
  ]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [
    admin,
  ]);
  await db.query("select public.cloud_save_workspace(0, $1::jsonb)", [
    JSON.stringify(model),
  ]);
  await db.exec(`insert into public.autoschedule_publications values (
    '00000000-0000-4000-8000-000000000099', 'A', '2026-11-17', '{"sentinel":"keep-public"}'::jsonb
  );`);
  return db;
}
async function snapshot(db) {
  return JSON.parse((await db.query(backup)).rows[0].database_data_backup);
}
function stable(snapshot) {
  const result = structuredClone(snapshot);
  delete result.createdAt;
  for (const row of result.workspace) {
    delete row.uploader_id;
    delete row.uploader_label;
  }
  return result;
}
const result = {
  environment:
    "Local PGlite/PostgreSQL; not remote installation or browser acceptance",
  checks: {},
};
const db = await setup();
try {
  const before = await snapshot(db);
  await assert.rejects(
    db.query("select public.cloud_list_audit()"),
    /does not exist/
  );
  await assert.rejects(
    db.query("select public.cloud_list_workspace_versions()"),
    /does not exist/
  );
  result.checks.missingQueriesReproduced = true;
  await db.exec(install);
  assert.deepEqual(stable(await snapshot(db)), stable(before));
  result.checks.backupQueryAndOriginalDataPreserved = true;
  await db.exec("set role authenticated");
  assert.deepEqual(
    await data(db, "select public.cloud_list_workspace_versions() as data"),
    []
  );
  assert.deepEqual(
    (await data(db, "select public.cloud_list_audit() as data")).entries,
    []
  );
  result.checks.installedWithoutFabricatingHistory = true;
  const changed = structuredClone(model);
  changed.groups.A.settings.example = "changed";
  changed.groups.A.assignments = [{ id: "assignment-1", staffId: "a" }];
  await db.query("select public.cloud_save_workspace(1, $1::jsonb)", [
    JSON.stringify(changed),
  ]);
  const versions = await data(
    db,
    "select public.cloud_list_workspace_versions() as data"
  );
  assert.equal(versions.length, 1);
  assert.equal(versions[0].version, 1);
  assert.equal(versions[0].actor, null);
  const audit = await data(db, "select public.cloud_list_audit() as data");
  assert.equal(audit.entries.length, 1);
  assert.equal(audit.entries[0].changeCount, 2);
  const details = await data(
    db,
    "select public.cloud_audit_details($1::bigint) as data",
    [audit.entries[0].id]
  );
  assert.deepEqual(details.changes.map((item) => item.area).sort(), [
    "assignments",
    "settings",
  ]);
  result.checks.scheduleAndConfigurationChangesAudited = true;
  await db.query("select public.cloud_save_workspace(2, $1::jsonb)", [
    JSON.stringify(changed),
  ]);
  assert.equal(
    (await data(db, "select public.cloud_list_audit() as data")).entries.length,
    1
  );
  assert.equal(
    (await data(db, "select public.cloud_list_workspace_versions() as data"))
      .length,
    2
  );
  result.checks.sameValueSaveArchivesWithoutFakeAudit = true;
  await db.query(
    "select public.cloud_restore_workspace_version(3, $1::bigint)",
    [versions[0].id]
  );
  assert.deepEqual(
    await data(db, "select public.cloud_load_workspace() as data"),
    { version: 4, model }
  );
  await assert.rejects(
    db.query("select public.cloud_save_workspace(1, $1::jsonb)", [
      JSON.stringify(changed),
    ]),
    /WORKSPACE_CONFLICT/
  );
  result.checks.restoreAndOldDeviceConflictPreserved = true;
  await db.exec("reset role");
  const after = stable(await snapshot(db));
  await assert.rejects(db.exec(install), /ALREADY_OR_PARTIALLY_INSTALLED/);
  await db.exec("rollback");
  assert.deepEqual(stable(await snapshot(db)), after);
  result.checks.repeatInstallRejectedWithoutDataChange = true;
  await db.exec("set role anon");
  await assert.rejects(
    db.query("select public.cloud_list_audit()"),
    /permission denied/
  );
  await assert.rejects(
    db.query("select public.cloud_list_workspace_versions()"),
    /permission denied/
  );
  result.checks.anonymousAccessStillDenied = true;
} finally {
  await db.close();
}
for (const [name, injection, expected] of [
  [
    "installFailureRollsBackBothMigrations",
    "do $$ begin raise exception 'INJECTED_INSTALL_FAILURE'; end $$;",
    /INJECTED_INSTALL_FAILURE/,
  ],
  [
    "preservationFailureRollsBackBothMigrations",
    "update public.autoschedule_workspace set version = version + 1;",
    /PRESERVATION_CHECK_FAILED/,
  ],
]) {
  const isolated = await setup();
  try {
    const before = stable(await snapshot(isolated));
    const broken = install.replace(
      "do $verify_preserved$",
      () => `${injection}\ndo $verify_preserved$`
    );
    await assert.rejects(isolated.exec(broken), expected);
    await isolated.exec("rollback");
    assert.deepEqual(stable(await snapshot(isolated)), before);
    assert.equal(
      await data(
        isolated,
        "select to_regclass('public.schedule_versions')::text as data"
      ),
      null
    );
    assert.equal(
      await data(
        isolated,
        "select to_regclass('public.autoschedule_audit_entries')::text as data"
      ),
      null
    );
    result.checks[name] = true;
  } finally {
    await isolated.close();
  }
}
writeFileSync(
  `${prefix}local-proof.json`,
  JSON.stringify(result, null, 2) + "\n"
);
console.log(JSON.stringify(result, null, 2));
