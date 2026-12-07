import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TABLE_KEYS = [
  "workspace",
  "admin",
  "publications",
  "versions",
  "auditEntries",
  "auditChanges",
  "editorSessions",
];

class VerificationError extends Error {}

function requireValid(valid, message) {
  if (!valid) throw new VerificationError(message);
}

function decodeUtf8(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new VerificationError("Invalid UTF-8");
  }
}

function unpackBackup(packed, rawBytes) {
  const git =
    process.platform === "win32"
      ? spawnSync("git", ["--exec-path"], {
          encoding: "utf8",
          windowsHide: true,
        })
      : null;
  const bundledGpg =
    git?.status === 0
      ? resolve(git.stdout.trim(), "../../../usr/bin/gpg.exe")
      : null;
  const isolatedHome = mkdtempSync(join(tmpdir(), "autoschedule-backup-gpg-"));
  try {
    const result = spawnSync(
      bundledGpg && existsSync(bundledGpg) ? bundledGpg : "gpg",
      [
        "--homedir",
        isolatedHome,
        "--batch",
        "--no-options",
        "--no-keyring",
        "--no-autostart",
        "--no-symkey-cache",
        "--pinentry-mode",
        "loopback",
        "--passphrase",
        "autoschedule-backup-format",
        "--max-output",
        String(rawBytes),
        "--decrypt",
      ],
      { input: packed, maxBuffer: rawBytes + 65536, windowsHide: true }
    );
    requireValid(
      result.status === 0,
      "Could not decompress and verify the backup"
    );
    return result.stdout;
  } finally {
    rmdirSync(isolatedHome);
  }
}

export function verifyBackupCsv(csv) {
  const lines = decodeUtf8(csv)
    .replace(/\r?\n$/, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^"([^"\r\n]*)"$/, "$1"));
  const [header, manifest, ...blocks] = lines;
  requireValid(header === "backup_line", "Wrong CSV column");
  const compressed =
    /^AUTOSCHEDULE_BACKUP_PGP:([1-9]\d{0,8}):([1-9]\d{0,6}):([1-9]\d?):([a-f0-9]{64})$/.exec(
      manifest
    );
  const legacy =
    /^AUTOSCHEDULE_BACKUP_V1:([1-9]\d*):([1-9]\d?):([a-f0-9]{64})$/.exec(
      manifest
    );
  requireValid(
    compressed || legacy,
    "Missing export manifest (a size check is not a backup)"
  );
  const [, byteCount, packedCount, blockCount, payloadSha256] = compressed ?? [
    legacy[0],
    legacy[1],
    legacy[1],
    legacy[2],
    legacy[3],
  ];
  requireValid(
    blocks.length === Number(blockCount),
    "Wrong block count: export may be truncated"
  );
  const packed = Buffer.concat(
    blocks.map((line, index) => {
      const block = /^block:([1-9]\d?):([A-Za-z0-9+/]+={0,2})$/.exec(line);
      requireValid(
        block && Number(block[1]) === index + 1,
        "Invalid block or block order"
      );
      const bytes = Buffer.from(block[2], "base64");
      requireValid(
        bytes.toString("base64") === block[2],
        "Invalid base64 encoding"
      );
      return bytes;
    })
  );
  requireValid(packed.length === Number(packedCount), "Export length mismatch");
  const payload = compressed ? unpackBackup(packed, Number(byteCount)) : packed;
  requireValid(payload.length === Number(byteCount), "Payload length mismatch");
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  requireValid(hash(payload) === payloadSha256, "Payload hash mismatch");
  const payloadText = decodeUtf8(payload);
  let data;
  try {
    data = JSON.parse(payloadText);
  } catch {
    throw new VerificationError("Invalid backup JSON");
  }
  requireValid(
    Number.isFinite(Date.parse(data?.createdAt)) &&
      TABLE_KEYS.every((key) => Array.isArray(data[key])) &&
      typeof data.oldAcquireFunction === "string" &&
      data.oldAcquireFunction.includes("cloud_acquire_editor_session("),
    "Backup scope is incomplete"
  );
  return {
    verified: true,
    blocks: blocks.length,
    payloadBytes: payload.length,
    payloadSha256,
    csvSha256: hash(csv),
    rows: Object.fromEntries(TABLE_KEYS.map((key) => [key, data[key].length])),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    requireValid(
      process.argv.length === 3,
      "Pass the path to the original downloaded CSV"
    );
    console.log(
      JSON.stringify(verifyBackupCsv(readFileSync(process.argv[2])), null, 2)
    );
  } catch (error) {
    console.error(
      error instanceof VerificationError
        ? error.message
        : "Could not read or verify the CSV"
    );
    process.exitCode = 1;
  }
}
