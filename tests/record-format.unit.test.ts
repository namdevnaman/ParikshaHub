import { describe, expect, it } from "vitest";
import { formatTimestamp, recordLink } from "../apps/web/src/record-format";

describe("record timestamp display", () => {
  it("formats both PostgreSQL and ISO timestamp representations consistently", () => {
    const iso = formatTimestamp("2026-12-19T06:01:21.779Z");
    expect(iso).not.toBeNull();
    expect(iso).toContain("Dec 2026");
    expect(formatTimestamp("2026-12-19 06:01:21.779004+00")).toBe(iso);
    expect(formatTimestamp("2026-12-19 06:01:21.779+0000")).toBe(iso);
    expect(formatTimestamp("2026-12-19 11:31:21.779+05:30")).toBe(iso);
  });

  it("does not interpret unrelated record values or invalid timestamps", () => {
    expect(formatTimestamp("2027-03-06")).toBeNull();
    expect(formatTimestamp("SSRB26-0000002")).toBeNull();
    expect(formatTimestamp("2026-12-19 99:01:21+00")).toBeNull();
  });
});

describe("record links", () => {
  it("labels verification and protected downloads without exposing raw IDs", () => {
    const id = "af6572a3-b390-44c8-9828-6d1333438ecf";
    expect(recordLink("/api/exam/cards/" + id + "/download")).toEqual({
      label: "Download PDF",
      cardId: id,
    });
    expect(recordLink("http://localhost:8080/verify/MMnzGEKp")).toEqual({
      label: "Verify admit card",
    });
  });

  it("provides concise labels for other endpoints", () => {
    expect(recordLink("http://application:4001/health")).toEqual({
      label: "application:4001",
    });
    expect(recordLink("/api/result/me")).toEqual({ label: "Open endpoint" });
    expect(recordLink("not a URL")).toBeNull();
  });
});
