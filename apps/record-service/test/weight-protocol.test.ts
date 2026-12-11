import assert from "node:assert/strict";
import test from "node:test";
import { parseOperation, weightReviewRequest } from "../src/protocol.ts";

const creation = { kind: "confirmed_weight", value: "65", unit: "kg", occurred_at: "2026-12-01T09:00:00+08:00", timezone: "Asia/Shanghai" };
const correction = { kind: "corrected_weight", record_id: "weight-record", expected_record_version: 1, value: "64.5", unit: "kg" };

test("accepts weight creation and compare-and-swap correction with decimal kilograms", () => {
  assert.deepEqual(parseOperation(creation), creation);
  assert.deepEqual(parseOperation(correction), correction);
  assert.deepEqual(weightReviewRequest.parse({ record_id: "weight-record", record_version: 2 }),
    { record_id: "weight-record", record_version: 2 });
});

test("rejects invalid units, ranges, versions and caller-supplied authority", () => {
  for (const input of [{ ...creation, unit: "ml" }, { ...creation, value: "2000.0001" }, { ...creation, value: "0" },
    { ...creation, value: "1.00001" }, { ...correction, expected_record_version: 0 },
    { ...correction, expected_record_version: Number.MAX_SAFE_INTEGER }, { ...correction, timezone: "UTC" },
    { ...creation, owner_id: "spoofed" }]) {
    assert.throws(() => parseOperation(input), { code: "INVALID_ARGUMENT" });
  }
  assert.equal(weightReviewRequest.safeParse({ record_id: "weight-record", record_version: 2, owner_id: "spoofed" }).success, false);
});
