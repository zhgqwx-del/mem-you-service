type LexicalClue = { alternatives: string[]; weight: number };
type HydrationQuery = { lexical: LexicalClue[]; amountsMl: string[]; suppressHistory: boolean };

const historyRequest = /回看|回顾|查找|查阅|查询|查一下|查一查|(?:想|帮我|请)查|找出|找找|找一下|(?:想|帮我|请)找|(?:看|看看)(?:一下)?(?:早前|之前|以前|以往|历史|上次)|[哪那上]一?[次条笔回]|(?:喝|饮)(?:了|过)?多少|参考.{0,12}(?:最近|之前|以前|此前|历史)/u;
const optOutBeginning = /^(?:也)?(?:这次|这回|本次)?请?(?:不要|别|勿|不必|不用|无需|不需要)(?:再)?/u;
const historyAction = /^(?:使用|用|参考|引用|回顾|回看|查阅|读取|检索|调用|考虑)/u;
const broadHistory = /^(?:(?:早前|以前|之前|以往|过去|过往|此前|从前)的?)?(?:(?:饮水|喝水|补水)的?)?历史(?:(?:饮水|喝水|补水)的?)?(?:记录|信息|内容|数据|记忆|情况)?$|^(?:早前|以前|之前|以往|过去|过往|此前|从前)的?(?:(?:饮水|喝水|补水)的?)?(?:记录|信息|内容|数据|记忆|情况)$/u;
const currentOnly = /^请?只(?:看|用|处理|参考|分析|考虑)我?(?:本次|这次|当前|这[条笔组]|今天这[条笔组])的?(?:输入|记录|内容|问题|饮水)?(?:就行|即可|就好)?$/u;
const alsoExcludeLast = /^(?:也)?(?:不要|别)(?:引用|参考|使用|用)上一?条的?记录$/u;

const chineseDigits: Readonly<Record<string, number>> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const chineseScales: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000 };
const quantityPattern = /(?<![a-z\d.零〇一二两三四五六七八九十百千万])(?<value>(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+|半|[零〇一二两三四五六七八九十百千万]+(?:点[零〇一二两三四五六七八九]+)?)\s*(?<unit>毫升|公升|升|ml|cc|l)(?![a-z])(?<plusHalf>半)?/gu;
const followsRangeOrQualifier = /(?:[\d零〇一二两三四五六七八九十百千万]\s*[~～至到、]\s*|分之|\d,|[-‐‑‒–—−+<>=≤≥约近])$/u;
const precedesRangeOrQualifier = /^\s*(?:左右|上下|多一点|以上|以下|[~～至到–—-]\s*[\d零〇一二两三四五六七八九十百千万])/u;
const maxMilliliters = 10_000_000;

const retrievalWords = /(?:(?:请|帮我|麻烦|想)\s*)?(?:查看|查询|检索|查阅|查找|查一查|查一下|找一下|找一找|找出|回看|回顾|参考|只查|只看)|(?:请|帮我|麻烦|想)\s*[查找]/gu;
const referenceWords = /(?:历史|之前|以前|当前|本次|这次|这条|这组|该组)的?|[上最近那这哪]{1,2}[一二两三四五六七八九十\d]*[次条笔回]|[一二两三四五六七八九十\d]+[次条笔回]|(?:记录|连续输入|输入|最近|多少|是什么|哪里|当时)的?/gu;
const beverageWords = /(?:饮过水|喝过|喝完|喝了|喝水|饮水|饮用水|白水|补水)(?:量是?|数量)?|毫升|公升/gu;

// Only concrete details disambiguate water records. Everyday paraphrases supplement exact fragments.
const contextWords = [
  ["骑自行车", "骑完自行车", "骑单车", "骑完单车", "骑车", "骑完车", "骑行", "夜骑"],
  ["晚上", "夜晚", "夜间", "晚间", "夜里", "入夜", "夜跑", "夜骑"],
  ["早上", "早晨", "清晨", "晨间"],
  ["跑步", "慢跑", "晨跑", "夜跑", "跑完步"],
  ["午饭", "中饭", "午餐"],
  ["早餐", "早饭"],
  ["晚餐", "晚饭"],
  ["公交", "公车", "公共汽车", "巴士"],
  ["地铁", "捷运", "地下铁"],
  ["通勤", "上下班"],
  ["健身房", "健身馆"],
  ["开会", "会议"],
];

function optedOut(text: string): boolean {
  if (text.endsWith("?")) return false;
  const clauses = text.split(/[。!,;、?\n]+/u).map(clause => clause.replace(/\s+/gu, "")).filter(Boolean);
  const excluded = clauses.map(clause => optOutBeginning.test(clause)
    && broadHistory.test(clause.replace(optOutBeginning, "").replace(historyAction, "")));
  return excluded.some(Boolean)
    && clauses.every((clause, index) => excluded[index] || currentOnly.test(clause) || alsoExcludeLast.test(clause));
}

function chineseInteger(text: string): number {
  if (![...text].some(character => character in chineseScales || character === "万")) {
    return Number([...text].map(character => chineseDigits[character]).join(""));
  }
  let total = 0;
  let section = 0;
  let digit: number | undefined;
  let previousScale = 1;
  for (const character of text) {
    if (character === "万") {
      total += (section + (digit ?? 0)) * 10_000;
      section = 0;
      digit = undefined;
      previousScale = 10_000;
    } else if (character in chineseScales) {
      const scale = chineseScales[character]!;
      section += (digit ?? 1) * scale;
      digit = undefined;
      previousScale = scale;
    } else {
      digit = chineseDigits[character];
      if (digit === 0) previousScale = 1;
    }
  }
  // In forms such as 二百五 the final numeral stands for the next lower place.
  return total + section + (digit ?? 0) * Math.max(1, previousScale / 10);
}

function numericAmount(text: string): number {
  if (text === "半") return 0.5;
  if (/^[\d.]/u.test(text)) return Number(text.replaceAll(",", ""));
  const [integer = "", decimal = ""] = text.split("点");
  const fractional = [...decimal].map(character => chineseDigits[character]).join("");
  return chineseInteger(integer) + Number(`0.${fractional}`);
}

function amountsMl(text: string): string[] {
  const amounts = new Set<string>();
  for (const match of text.matchAll(quantityPattern)) {
    if (followsRangeOrQualifier.test(text.slice(0, match.index).trimEnd())
      || precedesRangeOrQualifier.test(text.slice(match.index + match[0].length))) continue;
    const { value, unit, plusHalf } = match.groups!;
    const multiplier = unit === "升" || unit === "公升" || unit === "l" ? 1000 : 1;
    const milliliters = (numericAmount(value!) + (plusHalf ? 0.5 : 0)) * multiplier;
    const thousandths = Math.round(milliliters * 1000);
    if (thousandths > 0 && milliliters <= maxMilliliters && Math.abs(thousandths - milliliters * 1000) < 0.00001) {
      amounts.add(String(thousandths / 1000));
    }
  }
  return [...amounts];
}

function lexicalClues(text: string): LexicalClue[] {
  const stripped = text.replace(quantityPattern, " ")
    .replace(/\d+\s*[年月日号时分秒点]|\d+(?:[-/.:]\d+)*/gu, " ")
    .replace(retrievalWords, " ").replace(referenceWords, " ").replace(beverageWords, " ");
  const matches = contextWords.filter(alternatives => alternatives.some(word => stripped.includes(word)))
    .map(alternatives => ({ alternatives, weight: 6 }));
  const fragments = new Map<string, number>();
  for (const run of stripped.match(/\p{Script=Han}{2,}|[a-z][a-z0-9_-]+/gu) ?? []) {
    if (/^[a-z]/u.test(run)) {
      fragments.set(run, Math.min(run.length, 5));
      continue;
    }
    const characters = [...run];
    for (let length = Math.min(characters.length, 5); length >= 2; length--) {
      for (let start = 0; start + length <= characters.length; start++) {
        const fragment = characters.slice(start, start + length).join("");
        if (!/^[在于和而将把我你它这那的了没是与请看只曾次过到去来里前后时候一直吗呢也又水饮哪]+$/u.test(fragment)) {
          fragments.set(fragment, length);
        }
      }
    }
  }
  // Bound the SQL query even when the input contains a long diary entry.
  const literal = [...fragments].sort((first, second) => second[1] - first[1]).slice(0, 40)
    .map(([fragment, weight]) => ({ alternatives: [fragment], weight }));
  return [...matches, ...literal];
}

export function planHydrationQuery(text?: string): HydrationQuery {
  const normalized = text?.normalize("NFKC").toLowerCase().trim() ?? "";
  const suppressHistory = optedOut(normalized);
  if (suppressHistory || !historyRequest.test(normalized)) return { lexical: [], amountsMl: [], suppressHistory };
  return { lexical: lexicalClues(normalized), amountsMl: amountsMl(normalized), suppressHistory };
}
