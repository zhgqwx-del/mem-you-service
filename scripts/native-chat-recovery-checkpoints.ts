import { ControlJournal, controlJournalCheckpoint } from "../src/lifecycle-journal.ts";
import { nativeRecoveryCheckpoint } from "../src/native-chat-recovery.ts";

const [controlDirectory, nativeDirectory, ...extras] = process.argv.slice(2);
if (!controlDirectory || !nativeDirectory || extras.length) {
  process.stderr.write("Usage: node scripts/native-chat-recovery-checkpoints.ts CONTROL_DIRECTORY NATIVE_DIRECTORY\n");
  process.exitCode = 2;
} else {
  try {
    const journal = await ControlJournal.load(controlDirectory, undefined, false);
    const journalCheckpointSha256 = controlJournalCheckpoint(journal.identity, await journal.intents());
    const nativeCheckpointSha256 = await nativeRecoveryCheckpoint(nativeDirectory);
    console.log(JSON.stringify({ journalCheckpointSha256, nativeCheckpointSha256 }));
  } catch {
    process.stderr.write("Unable to verify both existing independent recovery journals.\n");
    process.exitCode = 1;
  }
}
