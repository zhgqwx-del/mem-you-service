import assert from "node:assert/strict";
import test from "node:test";
import { historyAnswerContext } from "../src/history-answer.ts";

test("asks for the occurrence time when an earlier drink is selected by its normalized volume", () => {
  const query = "之前那次 ０.６３１ 升是什么时候？";
  const context = historyAnswerContext(query);
  assert.deepEqual(context?.history_answer_fields, ["occurred_at"]);
  assert.match(context?.history_answer_rule ?? "", /记录不唯一或找不到 occurred_from 就答“无法确定”/);
  assert.match(context?.history_answer_rule ?? "", /recorded_at 是入库时间，不能作答/);
  assert.match(context?.history_answer_rule ?? "", /保留原日期、时刻和时区/);
  assert.doesNotMatch(JSON.stringify(context), /0\.631|０\.６３１|之前那次/);
});

test("asks for the amount when a date selects the history or both fields are requested", () => {
  assert.deepEqual(historyAnswerContext("2026年11月24日那次喝了多少？")?.history_answer_fields, ["amount_ml"]);
  assert.deepEqual(historyAnswerContext("2026年11月24日那次是什么时候、喝了几毫升？")?.history_answer_fields,
    ["occurred_at", "amount_ml"]);
  assert.deepEqual(historyAnswerContext("上公交前那次喝了多少？")?.history_answer_fields, ["amount_ml"]);
});

test("omits answer instructions when the question is absent or unsupported", () => {
  for (const query of [undefined, "", "普通反馈", "查一下2026年11月24日饮水记录", "请问帮我查什么时候喝水？",
    "那次喝了多少？", "2026年11月24日一共喝了多少？", "2026年11月24日跟本次比较喝了多少？",
    "不要告诉我之前那次 0.631 升是什么时候。", "那次是什么时候？"]) {
    assert.equal(historyAnswerContext(query), undefined, String(query));
  }
});
