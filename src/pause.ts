// A plugin's JS may run 500 ms at a time before atomd stops it: long
// loops give the host a turn every so often.

let since = Date.now();

/** Lets the host have a turn if this run has gone on a while. */
export async function pause(): Promise<void> {
  if (Date.now() - since < 100) return;
  await new Promise((done) => setTimeout(done, 0));
  since = Date.now();
}
