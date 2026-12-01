// Isolated loopback PostgreSQL only. Never reads a cloud URL, password or .env.
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { createServer as createSocketServer } from "node:net";
const run = promisify(execFile);
export const accountIds = Array.from(
  { length: 6 },
  (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`
);
export const literal = (v) =>
  v === null
    ? "null"
    : typeof v === "boolean"
      ? String(v)
      : typeof v === "number"
        ? String(v)
        : `'${String(typeof v === "object" ? JSON.stringify(v) : v).replaceAll("'", "''")}'`;
export async function postgresFixture(model) {
  const socket = createSocketServer();
  await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const root = resolve(".tmp");
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "collaboration-pg-"));
  const bin = join(
    process.env.LOCALAPPDATA,
    "AutoscheduleDatabaseTools",
    "pgsql",
    "bin"
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^PG/i.test(k))
  );
  Object.assign(env, {
    PGHOST: "127.0.0.1",
    PGPORT: String(port),
    PGUSER: "postgres",
    PGDATABASE: "postgres",
    PGSSLMODE: "disable",
    PGCLIENTENCODING: "UTF8",
  });
  const options = {
    env,
    windowsHide: true,
    encoding: "utf8",
    maxBuffer: 30 * 1024 * 1024,
  };
  const sync = (name, args) =>
    execFileSync(join(bin, `${name}.exe`), args, {
      ...options,
      stdio: "ignore",
    });
  sync("initdb", [
    "-D",
    join(dir, "data"),
    "-U",
    "postgres",
    "-A",
    "trust",
    "--encoding=UTF8",
    "--locale=C",
  ]);
  sync("pg_ctl", [
    "-D",
    join(dir, "data"),
    "-l",
    join(dir, "server.txt"),
    "-o",
    `-h 127.0.0.1 -p ${port} -F`,
    "-w",
    "start",
  ]);
  const query = async (sql) => {
    const file = join(dir, `query-${randomUUID()}.sql`);
    writeFileSync(file, sql, "utf8");
    try {
      return (
        await run(
          join(bin, "psql.exe"),
          ["-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1", "-f", file],
          options
        )
      ).stdout.trim();
    } finally {
      unlinkSync(file);
    }
  };
  const close = () =>
    sync("pg_ctl", ["-D", join(dir, "data"), "-m", "fast", "-w", "stop"]);
  try {
    await query(`create role anon;create role authenticated;create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      insert into auth.users values ${accountIds.map((id, i) => `(${literal(id)},'user${i}@example.invalid',now())`).join(",")};`);
    for (const p of readdirSync("supabase/migrations")
      .filter((p) => p.endsWith(".sql") && !p.startsWith("20261201"))
      .sort())
      await query(readFileSync(`supabase/migrations/${p}`, "utf8"));
    await query(
      `insert into autoschedule_admin values(true,${literal(accountIds[0])});set request.jwt.claim.sub=${literal(accountIds[0])};select cloud_acquire_editor_session('initial-device-0000',false);select cloud_save_workspace_locked(0,${literal(model)}::jsonb,'initial-device-0000');`
    );
    const preserved = await query(
      `select jsonb_build_object('w',(select row_to_json(w) from autoschedule_workspace w),'v',(select jsonb_agg(v) from schedule_versions v),'a',(select jsonb_agg(a) from autoschedule_audit_entries a),'admin',(select jsonb_agg(a) from autoschedule_admin a))`
    );
    const archive = join(dir, "before-upgrade.dump");
    sync("pg_dump", ["-Fc", "--no-owner", "-f", archive]);
    await query("create database collaboration_restore_check");
    execFileSync(
      join(bin, "pg_restore.exe"),
      ["--no-owner", "-d", "collaboration_restore_check", archive],
      { ...options, stdio: "ignore" }
    );
    const restored = await run(
      join(bin, "psql.exe"),
      [
        "-X",
        "-w",
        "-qAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-d",
        "collaboration_restore_check",
        "-c",
        "select jsonb_build_object('w',(select row_to_json(w) from autoschedule_workspace w),'v',(select jsonb_agg(v) from schedule_versions v),'a',(select jsonb_agg(a) from autoschedule_audit_entries a),'admin',(select jsonb_agg(a) from autoschedule_admin a))",
      ],
      options
    );
    if (restored.stdout.trim() !== preserved)
      throw Error("Independent backup restore differs");
    await query(
      readFileSync(
        "supabase/migrations/202612010001_group_collaboration.sql",
        "utf8"
      )
    );
    const after = await query(
      `select jsonb_build_object('w',(select row_to_json(w) from autoschedule_workspace w),'v',(select jsonb_agg(v) from schedule_versions v),'a',(select jsonb_agg(a) from autoschedule_audit_entries a),'admin',(select jsonb_agg(a) from autoschedule_admin a))`
    );
    if (preserved !== after) throw Error("Migration changed existing facts");
    const rpc = async (index, name, args = {}, role = "authenticated") => {
      if (
        !/^cloud_[a-z_]+$/.test(name) ||
        !Object.keys(args).every((k) => /^p_[a-z_]+$/.test(k))
      )
        throw Error("Invalid RPC identifier");
      const call = `select public.${name}(${Object.entries(args)
        .map(([k, v]) => `${k}=>${literal(v)}`)
        .join(",")})`;
      const raw = await query(
        `begin;set local role ${role};set local request.jwt.claim.sub=${literal(accountIds[index])};${call};commit;`
      );
      const value = raw.split("\n").at(-1);
      return !value ? null : JSON.parse(value);
    };
    return {
      dir,
      query,
      rpc,
      close,
      migrationPreserved: true,
      backupRestored: true,
    };
  } catch (e) {
    close();
    throw e;
  }
}
