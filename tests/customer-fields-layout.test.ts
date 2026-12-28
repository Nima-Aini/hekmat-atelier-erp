import { expect, it } from "vitest";
import { contractCustomerFields, normalizeContractCustomerFields } from "@/lib/contractCustomerFields";

it("keeps only secondary phone alongside the two fixed identity fields", () => {
  const fields = contractCustomerFields({});
  expect(fields.filter(f => f.visible).map(f => [f.key, f.label, f.required])).toEqual([["phone","شماره تماس دوم",false]]);
  fields[0].visible = false;
  expect(contractCustomerFields({})[0].visible).toBe(true);
  expect(normalizeContractCustomerFields([]).filter(f => f.visible)).toHaveLength(1);
});
it("recognizes only the unchanged legacy layout and keeps intentional edits", () => {
  const old = contractCustomerFields({}).map(f => ({ ...f, label: f.key === "phone" ? "تلفن دوم" : f.label,
    visible: true, print: f.key === "address" }));
  expect(normalizeContractCustomerFields(old).filter(f => f.visible).map(f => f.key)).toEqual(["phone"]);
  old[0].label = "شماره خانواده";
  expect(normalizeContractCustomerFields(old)).toEqual(old);
  const custom = { key:"customer_" + "a".repeat(32), type:"select", label:"نوع همکاری", visible:true, required:true, print:false, options:["الف","ب"] };
  const config = normalizeContractCustomerFields([custom, { ...old[0], visible:false }]);
  expect(config.filter(f => f.visible)).toEqual([custom]);
  expect(normalizeContractCustomerFields(config)).toEqual(config);
});
