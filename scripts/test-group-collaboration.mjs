// Real PostgreSQL roles and independent connections; synthetic data only.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "vite";
import {
  postgresFixture,
  accountIds,
  literal,
} from "./group-collaboration-postgres-fixture.mjs";
let db, ssr;
try {
  ssr = await createServer({
    envDir: false,
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  const { createDefaultState } = await ssr.ssrLoadModule("/src/defaults.ts");
  const model = createDefaultState();
  model.staff = model.staff.map((p, i) => ({
    ...p,
    name: `合成人员${i + 1}`,
    remark: "",
  }));
  model.groups.A.staff = model.staff;
  model.groups.B.staff = structuredClone(model.staff).map((p) => ({
    ...p,
    name: `B组合成${p.id}`,
  }));
  const record = {
    id: "isolated-history",
    date: "2026-11-30",
    flightNo: model.flights[0].flightNo,
    position: "隔离岗位",
    staffId: model.staff[0].id,
    staffName: model.staff[0].name,
    startTime: "08:00",
    endTime: "09:00",
    workHours: 1,
    fatiguePoints: 2,
    remark: "保留历史",
  };
  model.history = [record];
  model.groups.A.history = model.history;
  model.groups.B.history = [
    {
      ...record,
      id: "isolated-B-history",
      staffName: model.groups.B.staff[0].name,
    },
  ];
  await ssr.close();
  ssr = null;
  db = await postgresFixture(model);
  const installation = JSON.parse(
    await db.query(
      readFileSync("scripts/check-group-collaboration.sql", "utf8")
    )
  );
  assert.equal(installation.ready, true);
  const rpc = db.rpc,
    device = (n) => `postgres-device-${String(n).repeat(8)}`;
  await rpc(0, "cloud_acquire_editor_session", {
    p_session_id: "initial-device-0000",
    p_takeover: false,
  });
  for (let n = 1; n < 6; n++) {
    await rpc(n, "cloud_account_status");
    await rpc(0, "cloud_manage_account", {
      p_session_id: "initial-device-0000",
      p_user_id: accountIds[n],
      p_group: n === 2 ? "B" : "A",
      p_write: n !== 3,
      p_status: "approved",
    });
    await rpc(n, "cloud_acquire_editor_session", {
      p_session_id: device(n),
      p_takeover: false,
    });
  }
  const read = (n) =>
    rpc(n, "cloud_load_scopes", {
      p_session_id: n === 0 ? "initial-device-0000" : device(n),
    });
  const save = (n, r, scope, document) =>
    rpc(n, "cloud_save_scopes", {
      p_session_id: device(n),
      p_shared_revision: r.versions.shared,
      p_changes: { [scope]: { revision: r.versions[scope], document } },
    });
  const a = await read(1),
    b = await read(2),
    a2 = await read(4);
  a.model.groups.A.staff[0].remark = "parallel-A";
  b.model.groups.B.staff[0].remark = "parallel-B";
  const independent = await Promise.allSettled([
    save(1, a, "A", a.model.groups.A),
    save(2, b, "B", b.model.groups.B),
  ]);
  assert(independent.every((r) => r.status === "fulfilled"));
  await assert.rejects(
    () => save(4, a2, "A", a2.model.groups.A),
    /WORKSPACE_CONFLICT/
  );
  const fresh = await read(1),
    race = structuredClone(fresh.model.groups.A);
  race.staff[0].remark = "race";
  const same = await Promise.allSettled([
    save(1, fresh, "A", race),
    save(4, fresh, "A", race),
  ]);
  assert.equal(same.filter((r) => r.status === "fulfilled").length, 1);
  assert(
    same
      .find((r) => r.status === "rejected")
      .reason.message.includes("WORKSPACE_CONFLICT")
  );
  const ro = await read(3);
  await assert.rejects(
    () => save(3, ro, "A", ro.model.groups.A),
    /WRITE_FORBIDDEN/
  );
  const latest = await read(1);
  await assert.rejects(
    () => save(1, latest, "B", b.model.groups.B),
    /GROUP_FORBIDDEN/
  );
  const poisoned = structuredClone(latest.model.groups.A);
  poisoned.shared = { templates: [] };
  await assert.rejects(
    () => save(1, latest, "A", poisoned),
    /INVALID_WORKSPACE/
  );
  const admin = await read(0);
  const full = {
    shared: { revision: admin.versions.shared, document: admin.model.shared },
    A: { revision: admin.versions.A, document: admin.model.groups.A },
    B: { revision: admin.versions.B, document: admin.model.groups.B },
  };
  full.B.revision--;
  const before = await db.query(
    "select jsonb_agg(r order by scope) from autoschedule_scope_revisions r"
  );
  await assert.rejects(
    () =>
      rpc(0, "cloud_save_scopes", {
        p_session_id: "initial-device-0000",
        p_shared_revision: admin.versions.shared,
        p_changes: full,
      }),
    /WORKSPACE_CONFLICT/
  );
  assert.equal(
    await db.query(
      "select jsonb_agg(r order by scope) from autoschedule_scope_revisions r"
    ),
    before
  );
  // The administrator uses the same CAS, including every shared dependency.
  full.B.revision++;
  await rpc(0, "cloud_save_scopes", {
    p_session_id: "initial-device-0000",
    p_shared_revision: admin.versions.shared,
    p_changes: full,
  });
  await assert.rejects(
    () =>
      rpc(0, "cloud_save_scopes", {
        p_session_id: "initial-device-0000",
        p_shared_revision: admin.versions.shared,
        p_changes: full,
      }),
    /WORKSPACE_CONFLICT/
  );
  const adminFresh = await read(0);
  assert.equal(adminFresh.versions.shared, admin.versions.shared + 1);
  assert.equal(adminFresh.versions.A, admin.versions.A + 1);
  assert.equal(adminFresh.versions.B, admin.versions.B + 1);
  // Verification belongs to Auth and is required by both approval and application.
  await db.query(
    `update auth.users set email_confirmed_at=null where id=${literal(accountIds[5])}`
  );
  await assert.rejects(
    () =>
      rpc(0, "cloud_manage_account", {
        p_session_id: "initial-device-0000",
        p_user_id: accountIds[5],
        p_group: "A",
        p_write: true,
        p_status: "approved",
      }),
    /EMAIL_VERIFICATION_REQUIRED/
  );
  await assert.rejects(
    () =>
      rpc(5, "cloud_apply_account", {
        p_group: "A",
        p_name: "未验证申请人",
      }),
    /EMAIL_VERIFICATION_REQUIRED/
  );
  await db.query(
    `update auth.users set email_confirmed_at=now() where id=${literal(accountIds[5])}`
  );
  // A downgrade takes effect on the old page before it can save again.
  await rpc(0, "cloud_manage_account", {
    p_session_id: "initial-device-0000",
    p_user_id: accountIds[4],
    p_group: "A",
    p_write: false,
    p_status: "approved",
  });
  await assert.rejects(() => read(4), /SESSION_EXPIRED/);
  await rpc(4, "cloud_acquire_editor_session", {
    p_session_id: device(4),
    p_takeover: false,
  });
  const downgraded = await read(4);
  await assert.rejects(
    () => save(4, downgraded, "A", downgraded.model.groups.A),
    /WRITE_FORBIDDEN/
  );
  await assert.rejects(
    () =>
      rpc(4, "cloud_check_account_access", {
        p_session_id: device(4),
        p_group: "A",
        p_write: true,
        p_admin: false,
      }),
    /ACCOUNT_ACCESS_CHANGED/
  );
  await rpc(0, "cloud_manage_account", {
    p_session_id: "initial-device-0000",
    p_user_id: accountIds[4],
    p_group: "B",
    p_write: false,
    p_status: "approved",
  });
  await assert.rejects(
    () =>
      rpc(4, "cloud_check_account_access", {
        p_session_id: null,
        p_group: "A",
        p_write: false,
        p_admin: false,
      }),
    /ACCOUNT_ACCESS_CHANGED/
  );
  await rpc(4, "cloud_acquire_editor_session", {
    p_session_id: device(4),
    p_takeover: false,
  });
  await assert.rejects(
    () =>
      rpc(4, "cloud_check_account_access", {
        p_session_id: device(4),
        p_group: "A",
        p_write: false,
        p_admin: false,
      }),
    /ACCOUNT_ACCESS_CHANGED/
  );
  await rpc(4, "cloud_check_account_access", {
    p_session_id: device(4),
    p_group: "B",
    p_write: false,
    p_admin: false,
  });
  assert.deepEqual(Object.keys((await read(4)).model.groups), ["B"]);
  const publicationInput = await read(1);
  const groupToPublish = structuredClone(publicationInput.model.groups.A);
  groupToPublish.activeScheduleDate = "2026-12-01";
  groupToPublish.schedulePolicyStale = false;
  groupToPublish.assignments = [
    {
      flightNo: "LOCAL001",
      position: "隔离测试岗位",
      staffName: "合成测试人员",
      startTime: "08:00",
      endTime: "09:00",
      remark: "",
      status: "assigned",
    },
  ];
  const publicationSaved = await save(1, publicationInput, "A", groupToPublish);
  const publishArgs = {
    p_session_id: device(1),
    p_group_id: "A",
    p_group_revision: publicationSaved.versions.A,
    p_shared_revision: publicationSaved.versions.shared,
  };
  const publication = await rpc(1, "cloud_publish_scope", publishArgs);
  assert.equal(publication.snapshot.groupId, "A");
  assert.equal(
    (await rpc(3, "cloud_read_publication", { p_token: publication.token }))
      .groupId,
    "A"
  );
  await assert.rejects(
    () => rpc(2, "cloud_read_publication", { p_token: publication.token }),
    /GROUP_FORBIDDEN/
  );
  await assert.rejects(
    () =>
      rpc(3, "cloud_read_publication", { p_token: publication.token }, "anon"),
    /permission denied/
  );
  await assert.rejects(
    () =>
      rpc(3, "cloud_publish_scope", {
        ...publishArgs,
        p_session_id: device(3),
      }),
    /WRITE_FORBIDDEN/
  );
  await assert.rejects(
    () =>
      rpc(1, "cloud_publish_scope", {
        ...publishArgs,
        p_group_revision: publicationInput.versions.A,
      }),
    /WORKSPACE_CONFLICT/
  );
  await assert.rejects(
    () => rpc(1, "cloud_load_workspace"),
    /permission denied/
  );
  for (const table of [
    "autoschedule_accounts",
    "autoschedule_workspace",
    "autoschedule_scope_revisions",
    "schedule_versions",
    "autoschedule_audit_entries",
    "autoschedule_publications",
  ])
    await assert.rejects(
      () => db.query(`set role authenticated;select * from public.${table}`),
      /permission denied/
    );
  await db.query(
    `insert into autoschedule_publications(token,group_id,schedule_date,snapshot) values('00000000-0000-4000-8000-000000000099','B','2026-12-01','{}')`
  );
  await assert.rejects(
    () =>
      rpc(1, "cloud_read_publication", {
        p_token: "00000000-0000-4000-8000-000000000099",
      }),
    /GROUP_FORBIDDEN/
  );
  await rpc(0, "cloud_manage_account", {
    p_session_id: "initial-device-0000",
    p_user_id: accountIds[1],
    p_group: "A",
    p_write: false,
    p_status: "disabled",
  });
  await assert.rejects(() => read(1), /ACCOUNT_FORBIDDEN/);
  const request = "handoff-request-native-001";
  await rpc(2, "cloud_request_editor_session", {
    p_session_id: "new-native-device-222",
    p_request_id: request,
  });
  await rpc(2, "cloud_decide_editor_request", {
    p_session_id: device(2),
    p_request_id: request,
    p_allow: false,
  });
  assert.equal(
    (
      await rpc(2, "cloud_poll_editor_request", {
        p_session_id: "new-native-device-222",
        p_request_id: request,
      })
    ).status,
    "rejected"
  );
  await rpc(2, "cloud_touch_editor_session", { p_session_id: device(2) });
  await db.query(
    `update autoschedule_editor_sessions set expires_at=now()-interval '1 second' where user_id=${literal(accountIds[2])}`
  );
  await rpc(2, "cloud_acquire_editor_session", {
    p_session_id: "new-native-device-222",
    p_takeover: false,
  });
  const result = {
    environment:
      "Windows PostgreSQL on isolated loopback, independent native connections; synthetic identities (not Supabase Auth)",
    migrationPreserved: db.migrationPreserved,
    backupRestored: db.backupRestored,
    installation,
    checks: {
      independentGroupRace: true,
      sameGroupRaceOneWinner: true,
      staleSaveRejected: true,
      readOnlyRejected: true,
      crossGroupReadWriteTokenRejected: true,
      directTablesDenied: true,
      legacyReadDenied: true,
      shadowRootInjectionRejected: true,
      sharedAtomicRollback: true,
      sharedAtomicSuccessAndAdminCas: true,
      unverifiedEmailRejected: true,
      downgradeOldPageDenied: true,
      reacquiredLeaseDoesNotRevivePreviousScope: true,
      scopedPublicationReadWriteAndCas: true,
      revokedOldSessionDenied: true,
      handoffRejectionAndExpiry: true,
    },
  };
  writeFileSync(
    "docs/acceptance/evidence/2026-12-01-collaboration-postgres.json",
    JSON.stringify(result, null, 2) + "\n"
  );
  console.log(JSON.stringify(result));
} finally {
  await ssr?.close();
  db?.close();
}
