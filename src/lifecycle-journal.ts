import { randomUUID } from "node:crypto";
import { link, lstat, open, readdir, realpath, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { fingerprint, id } from "./protocol.ts";

export const nativeChatControlKind = z.enum(["deleted", "access_revoked"]);

const base = z.object({
  operationId: id,
  tenant_id: id,
  owner_id: id,
  actorId: z.string().min(1).max(128),
  requestKey: id,
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
});
const schema = z.discriminatedUnion("action", [
  base.extend({
    action: z.literal("source_erased"),
    sourceId: id, sourceGroupId: id, entityId: id, streamId: id, systemId: id, recordId: id,
  }).strict(),
  base.extend({
    action: z.literal("grant_revoked"), grantId: id, epoch: z.number().int().safe().positive(),
  }).strict(),
  base.extend({
    action: z.literal("native_chat_control"), sourceSystemId: id, conversationId: id,
    controlKind: nativeChatControlKind, generation: z.union([z.literal(1), z.literal(2)]), position: id,
  }).strict(),
]);
export type ControlIntent = z.infer<typeof schema>;

export function controlJournalCheckpoint(identity: string, entries: readonly ControlIntent[]): string {
  return fingerprint({ identity, entries });
}

const entryName = /^[0-9]{15}\.json$/;
const identityName = "identity.json";
const orphanName = /^\.new-[0-9a-f-]{36}$/;
const maxEntryBytes = 8192;

export class DurableJournal<Entry extends object> {
  private readonly directory: string;
  private readonly decodeEntry: (value: unknown) => Entry;
  readonly identity: string;

  private constructor(directory: string, identity: string, decodeEntry: (value: unknown) => Entry) {
    this.directory = directory;
    this.identity = identity;
    this.decodeEntry = decodeEntry;
  }

  static async load<Entry extends object>(directory: string, expectedIdentity: string | undefined,
    decodeEntry: (value: unknown) => Entry, allowCreate = true): Promise<DurableJournal<Entry>> {
    if (!isAbsolute(directory) || (await lstat(directory)).isSymbolicLink()) throw new Error("Expected a private control journal directory");
    const resolved = await realpath(directory);
    const stats = await lstat(resolved);
    if (!stats.isDirectory() || (stats.mode & 0o077) !== 0 || stats.uid !== process.getuid?.()) {
      throw new Error("Expected a private control journal directory");
    }
    const names = await readdir(resolved);
    let identity: string;
    if (names.includes(identityName)) {
      identity = id.parse((await DurableJournal.read(resolved, identityName)).identity);
    } else {
      if (!allowCreate || expectedIdentity || names.some(name => !orphanName.test(name))) throw new Error("Control journal identity is unavailable");
      identity = randomUUID();
      await DurableJournal.persist(resolved, identityName, { identity });
    }
    if (expectedIdentity && identity !== expectedIdentity) throw new Error("Control journal identity changed");
    return new DurableJournal(resolved, identity, decodeEntry);
  }

  private static async read(directory: string, name: string): Promise<{ identity?: unknown } & object> {
    const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stats = await file.stat();
      if (!stats.isFile() || (stats.mode & 0o077) !== 0 || stats.uid !== process.getuid?.() || stats.size > maxEntryBytes) {
        throw new Error("Invalid control journal entry");
      }
      return JSON.parse(await file.readFile("utf8")) as { identity?: unknown } & object;
    } finally { await file.close(); }
  }

  private static async persist(directory: string, name: string, value: object) {
    const data = JSON.stringify(value);
    if (Buffer.byteLength(data) > maxEntryBytes) throw new Error("Control journal entry is too large");
    const partial = join(directory, ".new-" + randomUUID());
    const file = await open(partial, "wx", 0o600);
    try {
      await file.writeFile(data);
      await file.sync();
    } finally { await file.close(); }
    await link(partial, join(directory, name));
    const parent = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await parent.sync(); } finally { await parent.close(); }
    await unlink(partial);
  }

  async entries(): Promise<Entry[]> {
    const names = await readdir(this.directory);
    if (id.parse((await DurableJournal.read(this.directory, identityName)).identity) !== this.identity
      || names.some(name => name !== identityName && !entryName.test(name) && !orphanName.test(name))) {
      throw new Error("Control journal changed unexpectedly");
    }
    const entries = names.filter(name => entryName.test(name)).sort();
    return Promise.all(entries.map(async (name, i) => {
      if (this.entry(i + 1) !== name) throw new Error("Control journal sequence is incomplete");
      return this.decodeEntry(await DurableJournal.read(this.directory, name));
    }));
  }

  private entry(sequence: number): string {
    return String(sequence).padStart(15, "0") + ".json";
  }

  async append(entry: Entry): Promise<void> {
    const entries = await this.entries();
    await DurableJournal.persist(this.directory, this.entry(entries.length + 1), this.decodeEntry(entry));
  }
}

export class ControlJournal {
  private readonly journal: DurableJournal<ControlIntent>;
  private constructor(journal: DurableJournal<ControlIntent>) { this.journal = journal; }

  static async load(directory: string, expectedIdentity: string | undefined, allowCreate = true): Promise<ControlJournal> {
    return new ControlJournal(await DurableJournal.load(directory, expectedIdentity, value => schema.parse(value), allowCreate));
  }

  get identity() { return this.journal.identity; }
  intents() { return this.journal.entries(); }
  append(intent: ControlIntent) { return this.journal.append(intent); }
}
