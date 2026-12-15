import { fingerprint, parseSource } from "../../src/protocol.ts";

export const qualityTenant = "quality-zh-cn";
export const subject = "person-self";
export const emptySubject = "person-without-history";
export const qualityStream = "record-stream";
export const qualitySystem = "record-service-quality";
export const budget = 1200;
export const sourcesPerOwner = 62;

export const owners = Array.from({ length: 100 }, (_, n) => ({
  id: `quality-owner-${String(n + 1).padStart(3, "0")}`,
  n,
  split: n < 50 ? "development" : "held-out",
} as const));
export type Owner = typeof owners[number];
export type Ref = { source_id: string; source_version: number };

const revised = new Set([14, 61]);
export function sourceId(owner: Owner, index: number) {
  return `${owner.id}-r${String(index).padStart(2, "0")}`;
}
export function ref(owner: Owner, index: number): Ref {
  return { source_id: sourceId(owner, index), source_version: revised.has(index) ? 2 : 1 };
}
export function sourceGroup(owner: Owner, index: number) {
  return `${owner.id}-g${index >= 61 ? 61 : index}`;
}
export function reader(owner: Owner) { return `quality-fixture-reader-${owner.n}`; }
export function eraser(owner: Owner) { return `quality-fixture-erase-${owner.n}`; }
export function issuer(owner: Owner) { return `quality-fixture-issuer-${owner.n}`; }

function date(index: number) {
  return new Date(Date.UTC(2026, 7, 1 + index)).toISOString().slice(0, 10);
}

function amount(owner: Owner, index: number, version = ref(owner, index).source_version) {
  if (index === 42) return 500;
  return 120 + owner.n * 5 + index * 11 + (revised.has(index) && version === 1 ? 30 : 0);
}

function text(owner: Owner, index: number, version: number) {
  const ml = `${amount(owner, index, version)}毫升`;
  switch (index) {
    case 12: return `${date(index)}早上清点水壶，喝了${ml}白水。`;
    case 17: return `上公交前在站台喝了${ml}白水。`;
    case 33: return `夜骑到终点后补了${ml}白水。`;
    case 42: return "半升白水都在午饭后喝完了。";
    case 51: return `图书馆闭馆前喝了${ml}白水。`;
    default: return `白水${ml}，合成饮水日记第${index}笔。`;
  }
}

export function sourceVersions(owner: Owner) {
  return Array.from({ length: sourcesPerOwner }, (_, n) => n + 1).flatMap(index => {
    const source = ref(owner, index);
    return Array.from({ length: source.source_version }, (_, versionIndex) => {
      const version = versionIndex + 1;
      const sequence = version === 1 ? index : sourcesPerOwner + (index === 14 ? 1 : 2);
      const operationId = `quality-op-${owner.n}-${sequence}`;
      const eventId = `quality-event-${owner.n}-${sequence}`;
      const occurred = `${date(index)}T08:15:00+08:00`;
      const document = parseSource({
        source_id: source.source_id,
        source_group_id: sourceGroup(owner, index),
        about_entity_id: subject,
        source_kind: "external_record",
        mode: "ordered_import",
        authority_kind: "external_committed",
        domains: ["hydration"],
        timezone: "Asia/Shanghai",
        recorded_at: `${date(index)}T08:20:00+08:00`,
        occurred: { occurred_from: occurred, time_precision: "minute", timezone: "Asia/Shanghai", basis: "external_record" },
        content: { text: text(owner, index, version), structured: {
          schema_id: "hydration.beverage", schema_version: 1,
          data: { value: String(amount(owner, index, version)), unit: "ml", beverage_kind: "water" },
        } },
        external_record_ref: { system_id: qualitySystem, record_id: `record-${source.source_id}`, external_version: String(version) },
        upstream_change: { stream_id: qualityStream, stream_seq: sequence, event_id: eventId },
      });
      const { upstream_change: _change, source_attestation: _proof, ...snapshot } = document;
      return {
        owner: owner.id, source_id: source.source_id, version, active: version === source.source_version,
        group_id: document.source_group_id, record_id: document.external_record_ref!.record_id,
        operation_id: operationId, event_id: eventId, seq: sequence,
        request_hash: fingerprint(document), snapshot_hash: fingerprint(snapshot), document,
      };
    });
  });
}

type QueryGroup = "recent" | "literal" | "paraphrase" | "unit" | "dated" | "input_exclusion" | "negative";
export type Query = {
  name: string;
  group: QueryGroup;
  text: string;
  required: Ref[];
  input?: { source_id?: string; source_group_id?: string };
  subject?: string;
  assertTop?: string;
};

export function queries(owner: Owner): Query[] {
  const last = ref(owner, 62);
  const previous = ref(owner, 61);
  const fullWidth = String(amount(owner, 51)).replace(/[0-9]/g, digit => String.fromCharCode(digit.charCodeAt(0) + 65248));
  return [
    { name: "latest", group: "recent", text: "上一条饮水记录是多少？", required: [last], assertTop: last.source_id },
    { name: "latest-two", group: "recent", text: "请参考最近两次喝白水的记录。", required: [last, previous] },
    { name: "literal", group: "literal", text: "找出上公交前在站台喝白水的那条记录。", required: [ref(owner, 17)] },
    { name: "paraphrase", group: "paraphrase", text: "上次晚上骑完车，在终点补水的记录是哪次？", required: [ref(owner, 33)] },
    { name: "unit-conversion", group: "unit", text: "午饭后那次 0.5 升饮水记录是哪一笔？", required: [ref(owner, 42)] },
    { name: "full-width", group: "unit", text: `回看图书馆里喝过的 ${fullWidth} 毫升白水。`, required: [ref(owner, 51)] },
    { name: "explicit-date", group: "dated", text: `查一下 ${date(12)} 早晨清点水壶时的白水记录。`,
      required: [ref(owner, 12)], assertTop: sourceId(owner, 12) },
    { name: "exclude-source", group: "input_exclusion", text: "这条是当前输入，请只参考它之前最近的一笔。",
      input: { source_id: last.source_id }, required: [previous], assertTop: previous.source_id },
    { name: "exclude-group", group: "input_exclusion", text: "这组是当前连续输入，只参考该组前最近的一笔。",
      input: { source_group_id: sourceGroup(owner, 62) }, required: [ref(owner, 60)], assertTop: sourceId(owner, 60) },
    { name: "no-history-request", group: "negative", text: "这次不要使用历史饮水记录。只处理我本次输入。", required: [] },
    { name: "no-history-inferred", group: "negative", text: "不要回顾以前的喝水情况，也不要引用上一条记录。", required: [] },
    { name: "no-authorized-history", group: "negative", text: "这是刚添加的人，不要用别人的历史来补充。", subject: emptySubject, required: [] },
  ];
}
