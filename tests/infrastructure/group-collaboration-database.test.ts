import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { cloudModel } from "../helpers/cloud";

const ids = [1, 2, 3, 4, 5].map(
  (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
);
describe("group collaboration server boundary", () => {
  let db: PGlite;
  const rpc = async (name: string, args: unknown[] = []) =>
    (
      await db.query<{ v: any }>(
        `select public.${name}(${args.map((_, i) => `$${i + 1}`).join(",")}) v`,
        args
      )
    ).rows[0]!.v;
  const as = async (n: number) => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
      ids[n],
    ]);
    await db.exec("set role authenticated");
  };
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`create role anon; create role authenticated; create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`);
    for (let n = 0; n < ids.length; n++)
      await db.query("insert into auth.users values($1,$2,now())", [
        ids[n],
        `user${n}@example.invalid`,
      ]);
    const migrations = readdirSync("supabase/migrations")
      .filter((p) => p.endsWith(".sql"))
      .sort();
    for (const p of migrations.filter((p) => !p.startsWith("20261201")))
      await db.exec(readFileSync(`supabase/migrations/${p}`, "utf8"));
    await db.query("insert into autoschedule_admin values(true,$1)", [ids[0]]);
    await as(0);
    await rpc("cloud_acquire_editor_session", ["device-0000000000", false]);
    const initial = cloudModel();
    initial.groups.B.staff = structuredClone(initial.groups.A.staff);
    await rpc("cloud_save_workspace_locked", [0, initial, "device-0000000000"]);
    await db.exec("reset role");
    const before = await db.query("select model from autoschedule_workspace");
    await db.exec(
      readFileSync(
        "supabase/migrations/202612010001_group_collaboration.sql",
        "utf8"
      )
    );
    expect(
      (await db.query("select model from autoschedule_workspace")).rows
    ).toEqual(before.rows);
  }, 30000);
  afterAll(async () => db?.close());

  it("keeps original admin; existing accounts pending; approval is separate from requested group", async () => {
    await as(1);
    expect(await rpc("cloud_account_status")).toMatchObject({
      status: "pending",
      admin: false,
      groupId: null,
      canWrite: false,
    });
    await rpc("cloud_apply_account", ["A", "甲"]);
    await expect(
      rpc("cloud_load_scopes", ["device-1111111111"])
    ).rejects.toThrow("ACCOUNT_FORBIDDEN");
    await as(0);
    for (const [n, g, w] of [
      [1, "A", true],
      [2, "B", true],
      [3, "A", false],
      [4, "A", true],
    ] as const)
      await rpc("cloud_manage_account", [
        "device-0000000000",
        ids[n],
        g,
        w,
        "approved",
      ]);
    for (let n = 1; n < 5; n++) {
      await as(n);
      await rpc("cloud_acquire_editor_session", [
        `device-${String(n).repeat(10)}`,
        false,
      ]);
    }
    await as(0);
    await rpc("cloud_touch_editor_session", ["device-0000000000"]);
    expect(await rpc("cloud_account_status")).toMatchObject({
      admin: true,
      status: "approved",
    });
  });
  it("only returns own group, denies direct tables, old RPCs, cross-group writes and public tokens", async () => {
    await as(1);
    const read = await rpc("cloud_load_scopes", ["device-1111111111"]);
    expect(Object.keys(read.model.groups)).toEqual(["A"]);
    expect(read.model.staff).toBeUndefined();
    await expect(
      db.query("select * from autoschedule_workspace")
    ).rejects.toThrow(/permission denied/);
    await expect(rpc("cloud_load_workspace")).rejects.toThrow(
      /permission denied/
    );
    await expect(
      rpc("cloud_save_scopes", [
        "device-1111111111",
        read.versions.shared,
        { B: { revision: read.versions.A, document: read.model.groups.A } },
      ])
    ).rejects.toThrow("GROUP_FORBIDDEN");
    await expect(rpc("cloud_list_workspace_versions")).rejects.toThrow(
      "ADMIN_REQUIRED"
    );
    await db.exec("reset role; set role anon");
    await expect(
      rpc("cloud_read_publication", ["00000000-0000-4000-8000-000000000099"])
    ).rejects.toThrow(/permission denied/);
  });
  it("saves A and B independently, rejects stale same-group input and shared edits atomically", async () => {
    await as(1);
    const a = await rpc("cloud_load_scopes", ["device-1111111111"]);
    await as(2);
    const b = await rpc("cloud_load_scopes", ["device-2222222222"]);
    a.model.groups.A.staff[0].remark = "A-only";
    b.model.groups.B.staff[0].remark = "B-only";
    await as(1);
    await rpc("cloud_save_scopes", [
      "device-1111111111",
      a.versions.shared,
      { A: { revision: a.versions.A, document: a.model.groups.A } },
    ]);
    await as(2);
    await rpc("cloud_save_scopes", [
      "device-2222222222",
      b.versions.shared,
      { B: { revision: b.versions.B, document: b.model.groups.B } },
    ]);
    await as(4);
    await expect(
      rpc("cloud_save_scopes", [
        "device-4444444444",
        a.versions.shared,
        { A: { revision: a.versions.A, document: a.model.groups.A } },
      ])
    ).rejects.toThrow("WORKSPACE_CONFLICT");
    await as(0);
    const r = await rpc("cloud_load_scopes", ["device-0000000000"]);
    expect(r.model.groups.A.staff[0].remark).toBe("A-only");
    expect(r.model.groups.B.staff[0].remark).toBe("B-only");
    await expect(
      rpc("cloud_save_scopes", [
        "device-0000000000",
        r.versions.shared,
        { shared: { revision: r.versions.shared, document: r.model.shared } },
      ])
    ).rejects.toThrow("SHARED_REQUIRES_ALL_GROUPS");
  });
  it("read-only cannot write; revocation rejects existing session; online list is deduplicated and expires", async () => {
    await as(3);
    const r = await rpc("cloud_load_scopes", ["device-3333333333"]);
    await expect(
      rpc("cloud_save_scopes", [
        "device-3333333333",
        r.versions.shared,
        { A: { revision: r.versions.A, document: r.model.groups.A } },
      ])
    ).rejects.toThrow("WRITE_FORBIDDEN");
    const people = await rpc("cloud_online_accounts", ["device-3333333333"]);
    expect(people).toHaveLength(4);
    expect(new Set(people.map((p: any) => p.id)).size).toBe(4);
    expect(Object.keys(people[0]).sort()).toEqual(
      ["admin", "canWrite", "groupId", "id", "name"].sort()
    );
    await as(0);
    await rpc("cloud_manage_account", [
      "device-0000000000",
      ids[1],
      "B",
      false,
      "approved",
    ]);
    await as(1);
    await expect(
      rpc("cloud_load_scopes", ["device-1111111111"])
    ).rejects.toThrow("SESSION_EXPIRED");
    await rpc("cloud_acquire_editor_session", ["device-1111111111", false]);
    await expect(
      rpc("cloud_check_account_access", ["device-1111111111", "A", true, false])
    ).rejects.toThrow("ACCOUNT_ACCESS_CHANGED");
    await expect(
      rpc("cloud_check_account_access", [null, "A", true, false])
    ).rejects.toThrow("ACCOUNT_ACCESS_CHANGED");
    await rpc("cloud_check_account_access", [
      "device-1111111111",
      "B",
      false,
      false,
    ]);
    expect(
      Object.keys(
        (await rpc("cloud_load_scopes", ["device-1111111111"])).model.groups
      )
    ).toEqual(["B"]);
    await as(0);
    await rpc("cloud_manage_account", [
      "device-0000000000",
      ids[3],
      "A",
      false,
      "disabled",
    ]);
    await as(3);
    await expect(
      rpc("cloud_load_scopes", ["device-3333333333"])
    ).rejects.toThrow("ACCOUNT_FORBIDDEN");
    await db.exec(
      "reset role; update autoschedule_editor_sessions set expires_at=now()-interval '1 second' where user_id <> '" +
        ids[0] +
        "'"
    );
    await as(0);
    expect(await rpc("cloud_online_accounts", ["device-0000000000"])).toEqual(
      []
    );
  });
});
