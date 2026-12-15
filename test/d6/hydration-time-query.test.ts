import assert from "node:assert/strict";
import test from "node:test";
import { parseHydrationCalendarDate } from "../../src/hydration-time-query.ts";

test("recognizes an explicit Chinese calendar date without a timezone assumption", () => {
  for (const text of [
    "找一下 2028-02-29 去散步以前的饮水记录",
    "想起 2028/2/29 的白水记录",
    "看看２０２８年２月２９号的饮水记录",
    "找找2028年2月29日8点的白水记录",
    "2028年 2 月 29 日的那条是 2028-02-29 记录的吗",
  ]) {
    assert.equal(parseHydrationCalendarDate(text), "2028-02-29", text);
  }
});

test("does not guess a day from invalid, relative, partial, or ambiguous dates", () => {
  for (const text of [
    undefined,
    "2月29日那条",
    "昨天早上喝的水",
    "2029年2月29日的那条",
    "查一下 2028-13-02 的记录",
    "编号 12028-02-29 的记录",
    "问的是 2028-02-299",
    "对比 2028-02-28 和 2028年2月29日",
    "查 2028年2月29日至3月2日的记录",
    "看 2028-02-29 以后的记录",
  ]) {
    assert.equal(parseHydrationCalendarDate(text), undefined, text);
  }
});
