import assert from "node:assert/strict";
import test from "node:test";
import { planHydrationQuery } from "../../src/hydration-query.ts";

function lexicalScore(query: string, sourceText: string): number {
  const source = sourceText.normalize("NFKC").toLowerCase();
  return planHydrationQuery(query).lexical.reduce((score, clue) =>
    score + (clue.alternatives.some(alternative => source.includes(alternative)) ? clue.weight : 0), 0);
}

test("distinctive Chinese words survive query phrasing and full-width characters", () => {
  const query = "帮我找在东城科技馆 Ａ区 饮过水的那条记录。";
  assert.ok(lexicalScore(query, "闭馆前我在东城科技馆A区喝了几口水。")
    > lexicalScore(query, "晚饭后在东城广场喝水。"));
  assert.ok(lexicalScore("请查阅松林栈道入口喝的水。", "我走到松林栈道入口后喝了水。")
    > lexicalScore("请查阅松林栈道入口喝的水。", "我走到公园入口后喝了水。"));
});

test("shared everyday expressions connect query and source wording", () => {
  const query = "想找晚上骑完自行车后那一笔。";
  assert.ok(lexicalScore(query, "下班后夜骑归家，喝了200毫升。")
    > lexicalScore(query, "下班后乘车归家，喝了200毫升。"));
  const transit = "怎么看到之前坐地铁那次的饮水量？";
  assert.ok(lexicalScore(transit, "搭捷运回家路上喝了水。") > lexicalScore(transit, "开车回家路上喝了水。"));
});

test("equivalent amounts are emitted as structured milliliters", () => {
  assert.deepEqual(planHydrationQuery("那次 ０．７５Ｌ、半公升、一升半和三百五十毫升各是哪笔？").amountsMl,
    ["750", "500", "1500", "350"]);
  assert.deepEqual(planHydrationQuery("查找零点三五公升、350ｍＬ、350.0毫升、350㏄").amountsMl, ["350"]);
  assert.deepEqual(planHydrationQuery("查找1,250 ml、.25升、1.234毫升和零毫升").amountsMl, ["1250", "250", "1.234"]);
  assert.deepEqual(planHydrationQuery("回看约一杯，200–300毫升，四分之一升，和0.0005毫升。").amountsMl, []);
  assert.deepEqual(planHydrationQuery("查找二百五十毫升、两升和350㏄的记录").amountsMl, ["250", "2000", "350"]);
});

test("recent-only prompts and bare date do not create lexical clues", () => {
  for (const query of [undefined, "上一条饮水记录是多少？", "请参考最近两次喝白水的记录。", "请查一下 2026年12月9日 的饮水记录。",
    "刚喝了350毫升白水，给点反馈。", "之前喝了350毫升，补记一下。", "上次喝水量是多少？",
    "这条是当前输入，请只参考它之前最近的一笔。", "这组是当前连续输入，请只参考这组之前最近的一笔。"])
    assert.deepEqual(planHydrationQuery(query), { lexical: [], amountsMl: [], suppressHistory: false });
});

test("only an unqualified instruction to avoid history suppresses it", () => {
  for (const query of ["别引用之前的喝水记录。", "不要用历史记录，只处理今天这条。", "请勿回顾过去的饮水情况。"])
    assert.equal(planHydrationQuery(query).suppressHistory, true, query);
  for (const query of ["是否有历史饮水记录？", "不要用去年的历史，只用昨天。", "不要把历史记录全列出来，找上次喝水的就行。",
    "我没说不要使用历史记录。", "如果没有授权，就不要使用历史记录。", "不要使用历史记录里过期的条目。",
    "不要使用历史记录，只看当前和过去两天的。"])
    assert.equal(planHydrationQuery(query).suppressHistory, false, query);
});
