import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

const prefix = "docs/acceptance/evidence/2026-11-18-session-approval-";
const sql = readFileSync(`${prefix}verify-installed.sql`, "utf8");
const db = new PGlite();
try {
  await db.exec(`
    create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  `);
  for (const file of [
    "202611150001_cloud_workspace.sql",
    "202611150002_operation_audit.sql",
    "202611170001_workspace_versions.sql",
    "202611170002_single_editor_session.sql",
  ])
    await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
  const read = async () =>
    (await db.query(sql)).rows[0].session_approval_installation_check;
  const backupSql = readFileSync(`${prefix}backup.sql`, "utf8");
  const backup = JSON.parse(
    (await db.query(backupSql)).rows[0].database_data_backup
  );
  for (const key of [
    "workspace",
    "versions",
    "auditEntries",
    "auditChanges",
    "editorSessions",
  ])
    assert(Array.isArray(backup[key]));
  assert(backup.oldAcquireFunction.includes("p_takeover"));
  const before = await read();
  assert.equal(before.ready, false);
  assert.equal(before.forced_takeover_blocked, false);
  await db.exec(
    readFileSync(
      "supabase/migrations/202611180001_editor_session_approval.sql",
      "utf8"
    )
  );
  const installed = await read();
  assert.equal(installed.ready, true);
  await db.exec(
    "grant select on public.autoschedule_editor_requests to authenticated"
  );
  const leakedGrant = await read();
  assert.equal(leakedGrant.ready, false);
  await db.exec(
    "revoke select on public.autoschedule_editor_requests from authenticated"
  );
  await db.exec(
    "grant execute on function public.cloud_decide_editor_request(text,text,boolean) to anon"
  );
  const leakedFunction = await read();
  assert.equal(leakedFunction.ready, false);
  const report = {
    scope:
      "Local synthetic PostgreSQL only; this query has not run on the real project",
    querySha256: createHash("sha256").update(sql).digest("hex"),
    checks: {
      backupIncludesExistingDataAndOldFunction: true,
      missingMigrationRejected: true,
      correctInstallationAccepted: true,
      tableGrantLeakRejected: true,
      functionGrantLeakRejected: true,
    },
    installed,
  };
  writeFileSync(
    `${prefix}installation-probe.json`,
    JSON.stringify(report, null, 2) + "\n"
  );
  console.log(JSON.stringify(report.checks));
} finally {
  await db.close();
}
