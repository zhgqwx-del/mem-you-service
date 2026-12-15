const writtenCalendarDate = String.raw`\s*年\s*(?<writtenMonth>\d{1,2})\s*月\s*(?<writtenDay>\d{1,2})\s*[日号]`;
const delimitedCalendarDate = String.raw`(?<separator>[-/])(?<month>\d{1,2})\k<separator>(?<day>\d{1,2})(?!\d)`;
const calendarDate = new RegExp(String.raw`(?<!\d)(?<year>\d{4})(?:${writtenCalendarDate}|${delimitedCalendarDate})`, "gu");
const rangeStart = /(?:从|起自|截至|截止到|早于|晚于)\s*$/u;
const rangeEnd = /^\s*(?:之前|之后|以前|以后|以来|[至到~–—-]\s*[\d一二三四五六七八九十])/u;

export function parseHydrationCalendarDate(text?: string): string | undefined {
  if (!text) return undefined;
  const normalized = text.normalize("NFKC");
  let requestedDate: string | undefined;
  for (const match of normalized.matchAll(calendarDate)) {
    const { year, writtenMonth, writtenDay, month = writtenMonth, day = writtenDay } = match.groups ?? {};
    if (!year || !month || !day || year === "0000") return undefined;
    if (rangeStart.test(normalized.slice(0, match.index)) || rangeEnd.test(normalized.slice(match.index + match[0].length))) {
      return undefined;
    }

    const date = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
    // UTC is only used to validate the calendar fields, without assigning a time to the query.
    const parsed = new Date(`${date}T00:00:00Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return undefined;
    if (requestedDate && requestedDate !== date) return undefined;
    requestedDate = date;
  }
  return requestedDate;
}
