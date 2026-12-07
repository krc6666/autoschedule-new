import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { verifyBackupCsv } from "./2026-11-18-session-approval-verify-bounded-backup.mjs";

const db = new PGlite({ extensions: { pgcrypto } });
const query = (suffix) =>
  readFileSync(
    new URL(`./2026-11-18-session-approval-${suffix}.sql`, import.meta.url),
    "utf8"
  );
const backup = async (sql) =>
  (await db.query(sql)).rows.map(({ backup_line }) => backup_line);
const asCsv = (lines) =>
  Buffer.from(
    `\ufeff"backup_line"\r\n${lines.map(JSON.stringify).join("\r\n")}\r\n`
  );
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const decodeBlock = (row) => Buffer.from(row.split(":")[2], "base64");
const user = "00000000-0000-0000-0000-000000000001";
let exportSql;
let probe;
let rows;
let original;

before(async () => {
  await db.exec(`
    create schema extensions; create extension pgcrypto with schema extensions;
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
    await db.exec(
      readFileSync(
        new URL(`../../../supabase/migrations/${file}`, import.meta.url),
        "utf8"
      )
    );
  await db.exec(`
    insert into auth.users values ('${user}', 'synthetic@example.invalid');
    insert into public.autoschedule_admin(user_id) values ('${user}');
    insert into public.autoschedule_workspace(version, model) values
      (9007199254740993, jsonb_build_object('fixture', '\u4e2d\u6587', 'padding', repeat('W', 9200000),
        'varied', (select string_agg(md5(value::text), '' order by value) from generate_series(1, 2000) value)));
    insert into public.autoschedule_publications(group_id, schedule_date, snapshot) values
      ('A', '2026-11-18', '{"synthetic":true}');
    insert into public.schedule_versions(workspace_version, content, created_at) values
      (1, '{"archived":true}', now());
    insert into public.autoschedule_audit_entries(actor_label, workspace_version, change_count, staff_labels)
      values ('synthetic', 2, 112, '{}');
    insert into public.autoschedule_audit_changes(entry_id, ordinal, scope, area, entity_key, operation, after_value)
      select 1, ordinal, 'A', 'fixture', ordinal::text, 'add', to_jsonb(repeat('x', 200))
      from generate_series(1, 112) ordinal;
    insert into public.autoschedule_editor_sessions(user_id, session_id, expires_at)
      values ('${user}', 'synthetic-session', now() + interval '90 seconds');
  `);
  const probeSql = query("bounded-backup");
  exportSql = probeSql.replace("false as export_data", "true as export_data");
  assert.notEqual(probeSql, exportSql);
  await db.exec("begin read only");
  try {
    original = (await db.query(query("backup"))).rows[0].database_data_backup;
    probe = await backup(probeSql);
    rows = await backup(exportSql);
  } finally {
    await db.exec("rollback");
  }
});

after(() => db.close());

test("one-row preflight returns size only and cannot pass as a backup", () => {
  const [, rawBytes, packedBytes] = rows[0].split(":");
  assert.match(rows[0], /^AUTOSCHEDULE_BACKUP_PGP:/);
  assert(Number(rawBytes) > 9180985);
  assert(Number(packedBytes) < 1216512);
  assert.match(probe[0], /^READY:[1-9]\d*:1216512$/);
  assert.equal(probe.length, 1);
  assert.throws(() => verifyBackupCsv(asCsv(probe)));
});

test("same read-only statement exports the original scope and all 112 audit rows", async () => {
  const report = verifyBackupCsv(asCsv(rows));
  const packed = Buffer.concat(rows.slice(1).map(decodeBlock));
  const {
    rows: [{ payload }],
  } = await db.query(
    `select extensions.pgp_sym_decrypt_bytea($1, 'autoschedule-backup-format') as payload`,
    [packed]
  );
  const decoded = Buffer.from(payload);
  const { createdAt, ...expected } = JSON.parse(original);
  const { createdAt: exportedAt, ...actual } = JSON.parse(decoded);
  assert(
    Number.isFinite(Date.parse(createdAt)) &&
      Number.isFinite(Date.parse(exportedAt))
  );
  assert.deepEqual(actual, expected);
  assert.match(decoded.toString(), /9007199254740993/);
  assert.match(decoded.toString(), /\u4e2d\u6587/);
  assert.equal(report.payloadSha256, hash(decoded));
  assert.equal(report.rows.auditChanges, 112);
  assert.equal(report.rows.editorSessions, 1);
  assert.equal(report.verified, true);
  assert(rows.length <= 100 && rows.length > 2);
  assert(rows.slice(1).every((line) => line.length <= 16393));
});

test("truncated, duplicate, reordered and corrupted blocks cannot pass", () => {
  const [manifest, first, second, ...rest] = rows;
  const changed = first.startsWith("block:1:A") ? "B" : "A";
  const altered = `block:1:${changed}${first.slice("block:1:A".length)}`;
  for (const invalid of [
    rows.slice(0, -1),
    [manifest, first, first, ...rest],
    [manifest, second, first, ...rest],
    [manifest, altered, second, ...rest],
  ])
    assert.throws(() => verifyBackupCsv(asCsv(invalid)));
});

test("invalid UTF-8 fails even with a matching hash", () => {
  const invalid = Buffer.from([0xff]);
  assert.throws(
    () =>
      verifyBackupCsv(
        asCsv([`AUTOSCHEDULE_BACKUP_V1:1:1:${hash(invalid)}`, "block:1:/w=="])
      ),
    /UTF-8/
  );
});

test("the validator rejects a block transplanted from a different snapshot", async () => {
  await db.exec(
    "update public.autoschedule_editor_sessions set last_seen_at = '2030-01-01 00:00:00+00'"
  );
  const later = await backup(exportSql);
  assert.notEqual(later[1], rows[1]);
  assert.throws(
    () => verifyBackupCsv(asCsv([rows[0], later[1], ...rows.slice(2)])),
    /length|hash|decompress/
  );
});

test("an oversized snapshot exposes no payload even in export mode", async () => {
  await db.exec(
    `update public.autoschedule_workspace set model = jsonb_build_object('padding',
      (select string_agg(md5(value::text), '' order by value) from generate_series(1, 90000) value))`
  );
  const oversized = await backup(exportSql);
  assert.equal(oversized.length, 1);
  assert.match(oversized[0], /^TOO_LARGE:\d+:1216512$/);
  assert.throws(() => verifyBackupCsv(asCsv(oversized)));
});

test("CLI reads a saved CSV and prints only hashes and counts", () => {
  const directory = mkdtempSync(join(tmpdir(), "autoschedule-backup-test-"));
  const csvPath = join(directory, "backup file.csv");
  const cli = fileURLToPath(
    new URL(
      "./2026-11-18-session-approval-verify-bounded-backup.mjs",
      import.meta.url
    )
  );
  try {
    const csv = asCsv(rows);
    writeFileSync(csvPath, csv);
    const ok = spawnSync(process.execPath, [cli, csvPath], {
      encoding: "utf8",
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).csvSha256, hash(csv));
    assert.doesNotMatch(
      ok.stdout,
      /synthetic-session|oldAcquireFunction|block:1:/
    );
    writeFileSync(csvPath, asCsv(rows.slice(0, -1)));
    const bad = spawnSync(process.execPath, [cli, csvPath], {
      encoding: "utf8",
    });
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, "");
    assert.match(bad.stderr, /Wrong block count/);
  } finally {
    unlinkSync(csvPath);
    rmdirSync(directory);
  }
});
