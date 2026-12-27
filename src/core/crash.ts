/**
 * Node can stop with an error of its own engine, V8, which says nothing about the tests. The known
 * one is rare, comes with WebAssembly such as PGlite, and has no fix yet:
 * https://github.com/nodejs/node/issues/67556
 */
const CRASH = /# Fatal error in [^\n]*\n[^\n]{0,200}# Check failed: /;
/** The two lines can come in different parts of the output. */
const KEPT = 1_000;

/** Reads the output of a command as it comes, and says if Node crashed in it. */
export function watchForCrash() {
  let end = "";
  let crashed = false;
  return {
    read(text: string) {
      if (crashed) return;
      const all = end + text;
      crashed = CRASH.test(all);
      end = all.slice(-KEPT);
    },
    crashed: () => crashed,
  };
}
