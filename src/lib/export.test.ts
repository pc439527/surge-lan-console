import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCsv, csvEscape, downloadCsv } from "./export";

describe("csvEscape", () => {
  it("leaves plain text untouched", () => {
    expect(csvEscape("香港 01")).toBe("香港 01");
    expect(csvEscape("")).toBe("");
  });

  it("escapes commas and quotes by quoting and doubling", () => {
    expect(csvEscape("a,b")).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape('a,"b",c')).toBe('"a,""b"",c"');
  });

  it("escapes embedded newlines and carriage returns", () => {
    expect(csvEscape("line1\nline2")).toBe('"line1\nline2"');
    expect(csvEscape("line1\r\nline2")).toBe('"line1\r\nline2"');
  });

  it("maps null/undefined/non-finite numbers to empty cells", () => {
    expect(csvEscape(null)).toBe("");
    expect(csvEscape(undefined)).toBe("");
    expect(csvEscape(Number.NaN)).toBe("");
    expect(csvEscape(Number.POSITIVE_INFINITY)).toBe("");
  });

  it("renders finite numbers without locale formatting", () => {
    expect(csvEscape(1234567.89)).toBe("1234567.89");
    expect(csvEscape(0)).toBe("0");
    expect(csvEscape(-42)).toBe("-42");
  });
});

describe("buildCsv", () => {
  it("prefixes a UTF-8 BOM for Excel CJK compatibility", () => {
    const csv = buildCsv(["名称"], [["香港"]]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain("名称");
  });

  it("joins cells with commas and records with CRLF", () => {
    const csv = buildCsv(["a", "b"], [["1", "2"], ["3", "4"]]);
    expect(csv).toBe("\uFEFFa,b\r\n1,2\r\n3,4");
  });

  it("keeps quoted content intact across a full record", () => {
    const csv = buildCsv(["事件", "内容"], [["alert", "msg, with, commas\nand newline"]]);
    expect(csv).toBe('\uFEFF事件,内容\r\nalert,"msg, with, commas\nand newline"');
  });

  it("emits empty cells for sparse rows", () => {
    const csv = buildCsv(["h1", "h2", "h3"], [["v1", null, undefined]]);
    expect(csv).toBe("\uFEFFh1,h2,h3\r\nv1,,");
  });
});

describe("downloadCsv", () => {
  // jsdom Blob has no async .text(); FileReader is the supported read path.
  const blobText = (blob: Blob) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
  // readAsText strips the UTF-8 BOM while decoding, so byte-level inspection
  // is the reliable way to assert the BOM actually made it into the blob.
  const blobBytes = (blob: Blob) => new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });

  let createObjectURL: ReturnType<typeof vi.fn>;
  let revokeObjectURL: ReturnType<typeof vi.fn>;
  let clicked: HTMLAnchorElement[];

  beforeEach(() => {
    createObjectURL = vi.fn(() => "blob:mock-url");
    revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    clicked = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click(this: HTMLAnchorElement) {
      clicked.push(this);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("creates a csv blob, anchors it with the filename, and revokes the URL", async () => {
    downloadCsv("nodes.csv", ["节点", "延迟ms"], [["香港 01", 42], ["US \"fast\"", null]]);

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0]![0] as Blob;
    expect(blob.type).toBe("text/csv;charset=utf-8");
    const bytes = await blobBytes(blob);
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    // readAsText strips the BOM, so compare against the bare content.
    const text = await blobText(blob);
    expect(text).toBe('节点,延迟ms\r\n香港 01,42\r\n"US ""fast""",');

    expect(clicked).toHaveLength(1);
    expect(clicked[0]!.download).toBe("nodes.csv");
    expect(clicked[0]!.href).toBe("blob:mock-url");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
  });
});
