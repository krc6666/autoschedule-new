import { describe, expect, it } from "vitest";
import { editorSessionId } from "../../src/infrastructure/cloud-recovery-store";
import { MemoryCloudStorage } from "../helpers/cloud";

describe("same-device lease identity", () => {
  it("shares an identity across pages, while independent backend scopes stay separate", () => {
    const storage = new MemoryCloudStorage();
    const first = editorSessionId("backend-one", storage);
    expect(editorSessionId("backend-one", storage)).toBe(first);
    expect(editorSessionId("backend-two", storage)).not.toBe(first);
  });
  it("recovers the previous device identity", () => {
    const storage = new MemoryCloudStorage();
    storage.setItem(
      "autoschedule.editor-session:backend",
      "previous-device-0000"
    );
    expect(editorSessionId("backend", storage)).toBe("previous-device-0000");
  });
  it("keeps a recoverable per-page fallback when browser storage is unavailable", () => {
    const unavailable = () => {
      throw Error("storage blocked");
    };
    expect(
      editorSessionId("backend", { getItem: unavailable, setItem: unavailable })
    ).toMatch(/^session-.{16,}/);
  });
});
