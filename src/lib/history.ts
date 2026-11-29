/** How many commits the Log lists. */
export const LOG_COUNT = 20;

/** One commit as a Log lists it. */
export type LogCommit = {
  /** The abbreviated hash. */
  hash: string;
  author: string;
  /** When it was committed, as git words it ("3 days ago"). */
  date: string;
  /** The Commit Message's subject line. */
  subject: string;
};

/**
 * Reads the commits from a Log run's output: a line per commit, holding its
 * hash, author, relative date and subject, tab-separated. The subject comes
 * last, so a tab inside it stays part of it. An empty subject may have lost
 * its tab to trimmed output, so three fields still make a commit; any other
 * line is skipped.
 */
export function parseLog(output: string): LogCommit[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const [hash, author, date, ...rest] = line.split("\t");
    if (date === undefined) return [];
    return [{ hash, author, date, subject: rest.join("\t") }];
  });
}
