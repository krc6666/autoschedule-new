import { readFileSync, readdirSync, existsSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, afterAll, expect, it } from "vitest";
import {
  parseAuditPage,
  parseAuditDetails,
} from "../../src/infrastructure/operation-audit-response";
import { parseWorkspaceVersions } from "../../src/infrastructure/workspace-version-response";
import { cloudModel } from "../helpers/cloud";

const admin = "00000000-0000-4000-8000-000000000001";
const peer = "00000000-0000-4000-8000-000000000002";
const patch = "supabase/migrations/202612020001_admin_reader_transactions.sql";
const readers = [
  ["cloud_list_audit", "bigint", "null"],
  ["cloud_audit_details", "bigint,integer", "1,0"],
  ["cloud_list_workspace_versions", "", ""],
  ["cloud_read_workspace_version", "bigint", "1"],
] as const;
let db: PGlite;
let readerMetadataBefore: unknown;
let readerMetadataAfter: unknown;
const readerMetadata = async () =>
  (
    await db.query(
      "select proname,prosrc,prosecdef,proconfig,proacl,prorettype,proargtypes::text from pg_proc where pronamespace='public'::regnamespace and proname in ('cloud_list_audit','cloud_audit_details','cloud_list_workspace_versions','cloud_read_workspace_version') order by proname"
    )
  ).rows;
async function request(
  name: string,
  types: string,
  args: string,
  user = admin,
  role: "authenticated" | "anon" = "authenticated"
) {
  const mode = (
    await db.query<{ mode: string }>(
      "select provolatile as mode from pg_proc where oid=$1::regprocedure",
      [`public.${name}(${types})`]
    )
  ).rows[0]!.mode;
  await db.exec(
    `begin ${mode === "v" ? "read write" : "read only"}; set local role ${role};`
  );
  try {
    await db.query("select set_config('request.jwt.claim.sub',$1,true)", [
      user,
    ]);
    return (
      await db.query<{ data: unknown }>(
        `select public.${name}(${args}) as data`
      )
    ).rows[0]!.data;
  } finally {
    await db.exec("rollback");
  }
}
async function facts() {
  return (
    await db.query(
      "select (select row_to_json(w) from autoschedule_workspace w) workspace, (select jsonb_agg(a order by a.id) from autoschedule_audit_entries a) audit, (select jsonb_agg(v order by v.id) from schedule_versions v) versions"
    )
  ).rows;
}
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`);
  await db.query(
    "insert into auth.users values($1,'admin@example.invalid',now()),($2,'peer@example.invalid',now())",
    [admin, peer]
  );
  for (const file of readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql") && f < "202612010001")
    .sort())
    await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
  await db.query("insert into autoschedule_admin values(true,$1)", [admin]);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
    admin,
  ]);
  const model = cloudModel();
  await db.query(
    "select cloud_acquire_editor_session('audit-device-0000',false)"
  );
  await db.query(
    "select cloud_save_workspace_locked(0,$1::jsonb,'audit-device-0000')",
    [JSON.stringify(model)]
  );
  model.groups.A.staff[0]!.name = "修改后的合成员工";
  model.staff[0]!.name = "修改后的合成员工";
  await db.query(
    "select cloud_save_workspace_locked(1,$1::jsonb,'audit-device-0000')",
    [JSON.stringify(model)]
  );
  await db.exec(
    readFileSync(
      "supabase/migrations/202612010001_group_collaboration.sql",
      "utf8"
    )
  );
  readerMetadataBefore = await readerMetadata();
  if (existsSync(patch)) await db.exec(readFileSync(patch, "utf8"));
  readerMetadataAfter = await readerMetadata();
}, 30000);
afterAll(async () => db?.close());

it("preserves reader bodies, signatures, security settings and ACLs", () => {
  expect(readerMetadataAfter).toEqual(readerMetadataBefore);
});

it.each(readers)(
  "still rejects anonymous access to %s",
  async (name, types, args) => {
    await expect(request(name, types, args, "", "anon")).rejects.toThrow(
      "permission denied"
    );
  }
);

it("can repeat the metadata migration without changing business facts", async () => {
  const before = await facts();
  await db.exec(readFileSync(patch, "utf8"));
  expect(await facts()).toEqual(before);
  expect(await readerMetadata()).toEqual(readerMetadataBefore);
});

it.each(readers)(
  "reads %s using its real PostgREST POST transaction mode",
  async (name, types, args) => {
    const before = await facts();
    const data = await request(name, types, args);
    if (name === "cloud_list_audit")
      expect(parseAuditPage(data).entries.length).toBe(2);
    else if (name === "cloud_audit_details")
      expect(parseAuditDetails(data).changes.length).toBeGreaterThan(0);
    else if (name === "cloud_list_workspace_versions")
      expect(parseWorkspaceVersions(data).length).toBe(1);
    else expect(data).toMatchObject({ version: 12 });
    expect(await facts()).toEqual(before);
  }
);

it.each(readers)(
  "keeps %s forbidden for an ordinary account after the fix",
  async (name, types, args) => {
    await db.query(
      "update autoschedule_accounts set status='approved',group_id='A',can_write=true where user_id=$1",
      [peer]
    );
    await expect(request(name, types, args, peer)).rejects.toThrow(
      "ADMIN_REQUIRED"
    );
  }
);

it("denies a formerly allowed administrator after permission revocation", async () => {
  await request(...readers[0]);
  await db.query(
    "update autoschedule_accounts set status='disabled' where user_id=$1",
    [admin]
  );
  try {
    await expect(request(...readers[0])).rejects.toThrow("ACCOUNT_FORBIDDEN");
  } finally {
    await db.query(
      "update autoschedule_accounts set status='approved' where user_id=$1",
      [admin]
    );
  }
});
