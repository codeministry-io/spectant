// Web manifest guard. The installed app is identified by `id`, owns every route through `scope`, and a link into that
// scope reuses the open app window instead of opening a second one (`launch_handler`). A link from another tool to
// `/w/<repo>/s/<nnn>` therefore lands in the one installed window; without an installed app it opens as a normal tab.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type WebManifest = {
  id?: string;
  start_url?: string;
  scope?: string;
  display?: string;
  launch_handler?: { client_mode?: string | string[] };
};

const manifest = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "public", "manifest.webmanifest"), "utf8"),
) as WebManifest;

describe("web manifest", () => {
  test("a stable id and a scope over the whole app", () => {
    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
  });

  test("a captured link navigates the open app window", () => {
    expect(manifest.launch_handler).toEqual({ client_mode: "navigate-existing" });
  });
});
