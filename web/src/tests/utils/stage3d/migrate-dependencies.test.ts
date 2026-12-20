import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("迁移入口的静态产物不含 Three.js / GLTFLoader / 人台渲染模块", async () => {
  const outdir = mkdtempSync(join(tmpdir(), "vc-stage3d-migrate-"));
  try {
    const result = await Bun.build({
      entrypoints: [resolve(import.meta.dir, "../../../utils/stage3d/migrate.ts")],
      target: "browser",
      outdir,
    });
    expect(result.success).toBe(true);
    const entry = result.outputs.find((item) => item.kind === "entry-point") ?? result.outputs[0];
    expect(entry).toBeDefined();
    const code = readFileSync(entry.path, "utf8");
    expect(code).not.toContain("GLTFLoader");
    expect(code).not.toContain("WebGLRenderer");
    expect(code).not.toContain("SkinnedMesh");
    expect(code).not.toContain("SkeletonUtils");
    // 迁移逻辑本身仍在产物里（避免入口空壳造成假通过）
    expect(code).toContain("migrateDirectorScene");
    expect(code).toContain("cameraTargetFromAngles");
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
});
