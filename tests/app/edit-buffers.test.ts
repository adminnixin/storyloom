import { describe, expect, it } from "vitest";
import { EditBuffers } from "../../desktop/src/renderer/edit-buffers.ts";

describe("document editing across asynchronous saves and navigation", () => {
  it("preserves newer typing and keeps it dirty when an earlier save completes", () => {
    const buffers = new EditBuffers();
    buffers.open("book-a/draft/1", "Original", "v1");
    buffers.edit("book-a/draft/1", "First edit");
    const sent = buffers.beginSave("book-a/draft/1")!;
    buffers.edit("book-a/draft/1", "First edit plus more typing");
    buffers.finishSave("book-a/draft/1", sent, "v2");
    expect(buffers.get("book-a/draft/1")).toMatchObject({
      text: "First edit plus more typing",
      saved: "First edit",
      version: "v2",
      saving: false,
    });
    expect(buffers.dirty).toBe(true);
  });

  it("keeps each book's unsaved edits when navigating and rereading from disk", () => {
    const buffers = new EditBuffers();
    buffers.open("a/focus", "A", "a1");
    buffers.edit("a/focus", "Unpublished A");
    buffers.open("b/focus", "B", "b1");
    buffers.edit("b/focus", "Unpublished B");
    buffers.open("a/focus", "A changed on disk", "a2");
    expect(buffers.get("a/focus")?.text).toBe("Unpublished A");
    expect(buffers.get("b/focus")?.text).toBe("Unpublished B");
    const sent = buffers.beginSave("a/focus")!;
    expect(buffers.beginSave("a/focus")).toBeUndefined();
    buffers.finishSave("a/focus", sent);
    expect(buffers.get("a/focus")).toMatchObject({
      text: "Unpublished A",
      version: "a1",
      saving: false,
    });
    expect(buffers.dirty).toBe(true);
  });
});
