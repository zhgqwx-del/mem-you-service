import { planHydrationQuery } from "../../../src/hydration-query.ts";
import { parseHydrationCalendarDate } from "../../../src/hydration-time-query.ts";

export type HistoryAnswerField = "occurred_at" | "amount_ml";

const timeQuestion = /什么时候|什么时间|哪(?:一)?[天日]|几点(?:钟)?|何时/u;
const amountQuestion = /(?:喝|饮)(?:了|过)?多少(?:水)?|(?:饮水量|喝水量)(?:是)?多少|(?:多少|几)(?:毫升|公升|升)/u;
const unsupportedQuestion = /(?:合计|总计|总共|累计|一共|平均|总量|几次|多少次|比较|对比|相比|差(?:了|多少)|[多少](?:了)?多少)|(?:不要|别|不用|不必|无需)(?:再)?(?:告诉|回答|查|参考|用|引用|回顾)/u;
const questionWording = new RegExp(`${timeQuestion.source}|${amountQuestion.source}|请问|具体|想知道|能(?:否|不能)?告诉我`, "gu");

const answerRules = {
  occurred_at: "请回答：这条历史饮水记录是什么时候发生的？从上方历史证据 items 中找唯一条目的 occurred_from，保留原日期、时刻和时区。recorded_at 是入库时间，不能作答。记录不唯一或找不到 occurred_from 就答“无法确定”。回答时只给发生时间。",
  amount_ml: "请回答：这条历史饮水记录喝了多少水？应答唯一历史证据的正式 value，单位是毫升。记录不唯一、为空或找不到饮水量就答“无法确定”。回答时只给饮水量。",
  both: "请回答：这条历史饮水记录什么时候发生、喝了多少水？仅当历史证据 items 恰好有一条时作答。发生时间只取 occurred_from，保留原时区；饮水量只取正式 value，以毫升表示。recorded_at 是入库时间，不能作答。记录不唯一或有字段未记录时，说明相应答案无法确定。",
};

export function historyAnswerContext(query?: string): {
  history_answer_fields: HistoryAnswerField[];
  history_answer_rule: string;
} | undefined {
  const text = query?.normalize("NFKC").trim();
  if (!text || unsupportedQuestion.test(text)) return undefined;
  const fields: HistoryAnswerField[] = [];
  if (timeQuestion.test(text)) fields.push("occurred_at");
  if (amountQuestion.test(text)) fields.push("amount_ml");
  if (!fields.length) return undefined;

  const plan = planHydrationQuery(text);
  if (plan.suppressHistory) return undefined;
  // A question phrase alone must not become a lexical history selector.
  const hasLexicalSelector = plan.lexical.length > 0
    && planHydrationQuery(text.replace(questionWording, " ")).lexical.length > 0;
  if (!plan.amountsMl.length && !parseHydrationCalendarDate(text) && !hasLexicalSelector) return undefined;
  return { history_answer_fields: fields, history_answer_rule: answerRules[fields.length === 2 ? "both" : fields[0]!] };
}
