import { expect, it } from "vitest";
import { PhoneExport, iranMobile, canExportPhones, exportPermission } from "../src/lib/customerPhones";

it("matches group-send.txt byte for byte and counts duplicates across fields", async () => {
  const file = new PhoneExport("both");
  file.add("۰۹۱۲ ۱۲۳-۴۵۶۷", "+٩٨ (٩١٠) ١٢٣٤٥٦٧");
  file.add("00989101234567", "989121234567");
  file.add(null, "02100000000");
  expect(file.counts).toEqual({ customers: 3, valid: 4, duplicates: 2, invalid: 2, exported: 2 });
  expect(Buffer.from(await new Response(file.stream()).arrayBuffer())).toEqual(Buffer.from("09121234567\r\n09101234567", "ascii"));
});
it("rejects malformed input and handles secondary-only and empty lists", () => {
  for (const n of ["", "1e8", "9121234567", "09121234567x", "091212345678", "+449121234567", "09121234567,09101234567"]) expect(iranMobile(n)).toBeNull();
  const second = new PhoneExport("secondary");
  second.add("09000000000", "09999999999");
  expect([...second.chunks()]).toEqual(["09999999999"]);
  expect([...new PhoneExport().chunks()]).toEqual([]);
});
it("streams past 300 records without splitting lines or appending a terminator", () => {
  const file = new PhoneExport();
  for (let i = 0; i < 10000; i++) file.add("09" + String(i).padStart(9, "0"), "09999999999");
  const parts = [...file.chunks()];
  expect(parts.length).toBeGreaterThan(1);
  const lines = parts.join("").split("\r\n");
  expect(lines.length).toBe(10000);
  expect(lines[0]).toBe("09000009999");
  expect(lines.at(-1)).toBe("09000000000");
});
it("never expands view or scoped grants into unrestricted export", () => {
  for (const grant of ["studio.customers.view", "studio.customers.manage", "*", exportPermission]) {
    expect(canExportPhones({ roleCode: "secretary", permissions: new Set([grant]) })).toBe(false);
  }
  expect(canExportPhones({ roleCode: "admin", permissions: new Set(["*"]) })).toBe(true);
});
