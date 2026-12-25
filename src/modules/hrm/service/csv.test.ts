import { describe, expect, it } from "vitest";
import { sanitizeCsvCell, toCsv } from "./csv";

const BOM = "\uFEFF";
const cols = [{ key: "a", label: "A" }];
const one = (v: string | number | null) => toCsv([{ a: v }], cols).slice(BOM.length + "A\r\n".length, -2);

describe("sanitizeCsvCell", () => {
  it.each([
    ["=SUM(A1)", "'=SUM(A1)"],
    ["+1", "'+1"],
    ["-2", "'-2"],
    ["-1+1", "'-1+1"],
    ["@SUM(1)", "'@SUM(1)"],
    ["\t=1", "'\t=1"],
    ["\r=1", "'\r=1"],
    ["\n=1", "'\n=1"],
    ["  =1", "'  =1"],
    ["\0=1", "'\0=1"],
    [" \0 @x", "' \0 @x"],
    ["\uFF1Dcmd", "'\uFF1Dcmd"],
    ["\uFF0B1", "'\uFF0B1"],
    ["\uFF0D1", "'\uFF0D1"],
    ["\uFF20SUM(1)", "'\uFF20SUM(1)"],
    [" \uFF1D1", "' \uFF1D1"],
    ["=cmd|' /C calc'!A0", "'=cmd|' /C calc'!A0"],
  ])("neutralises %j", (input, want) => {
    expect(sanitizeCsvCell(input)).toBe(want);
  });
  it.each(["", "plain", "a=b", "x+1", "Nuwan - Perera", "O'Brien", "1-2", "ශ්‍රී"])("leaves %j alone", (v) => {
    expect(sanitizeCsvCell(v)).toBe(v);
  });
});

describe("toCsv", () => {
  it("starts with a UTF-8 BOM, uses CRLF and writes the header from labels", () => {
    const out = toCsv([{ a: "x", b: 2 }], [{ key: "a", label: "Name" }, { key: "b", label: "Count" }]);
    expect(out.startsWith(BOM)).toBe(true);
    expect(out.slice(BOM.length)).toBe("Name,Count\r\nx,2\r\n");
  });
  it("header only when there are no rows", () => {
    expect(toCsv([], cols)).toBe(`${BOM}A\r\n`);
  });
  it("prefixes text injection vectors before quoting", () => {
    expect(one("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(one("@x")).toBe("'@x");
    expect(one("=1,2")).toBe(`"'=1,2"`);
    expect(one("\t=1")).toBe("'\t=1");
    expect(one("\r=1")).toBe(`"'\r=1"`);
  });
  it("exempts only real numbers: -1 as a number is plain, '-1' as text is prefixed", () => {
    expect(one(-1)).toBe("-1");
    expect(one(0.5)).toBe("0.5");
    expect(one("-1")).toBe("'-1");
    expect(one("-1+1")).toBe("'-1+1");
  });
  it("non-finite numbers and null become empty cells", () => {
    expect(one(null)).toBe("");
    expect(one(Number.NaN)).toBe("");
    expect(one(Number.POSITIVE_INFINITY)).toBe("");
  });
  it("quotes commas, quotes and newlines per RFC 4180", () => {
    expect(one("a,b")).toBe('"a,b"');
    expect(one('say "hi"')).toBe('"say ""hi"""');
    expect(one("line1\nline2")).toBe('"line1\nline2"');
    expect(one("line1\r\nline2")).toBe('"line1\r\nline2"');
  });
  it("keeps unicode as is", () => {
    expect(one("නිමල් Pérez 日本")).toBe("නිමල් Pérez 日本");
  });
  it("sanitises header labels too", () => {
    expect(toCsv([], [{ key: "a", label: "=evil" }])).toBe(`${BOM}'=evil\r\n`);
  });
  it("missing keys become empty cells", () => {
    expect(toCsv([{}], cols)).toBe(`${BOM}A\r\n\r\n`);
  });
});
