import { parseLog } from "@/lib/history";

describe("parseLog", () => {
  it("reads each line's hash, author, relative date and subject, newest first", () => {
    const output = "abc1234\tMiri\t2 hours ago\tAdd history\r\ndef5678\tSam Lee\t3 days ago\tFirst commit";
    expect(parseLog(output)).toEqual([
      { hash: "abc1234", author: "Miri", date: "2 hours ago", subject: "Add history" },
      { hash: "def5678", author: "Sam Lee", date: "3 days ago", subject: "First commit" },
    ]);
  });

  it("keeps a tab inside the subject, and an empty subject", () => {
    expect(parseLog("abc1234\tMiri\tnow\tfix:\tthe tab\nbcd2345\tMiri\tnow\t")).toEqual([
      { hash: "abc1234", author: "Miri", date: "now", subject: "fix:\tthe tab" },
      { hash: "bcd2345", author: "Miri", date: "now", subject: "" },
    ]);
  });

  it("keeps a last commit whose empty subject lost its tab to trimming", () => {
    expect(parseLog("abc1234\tMiri\tnow\tok\nbcd2345\tMiri\tnow")).toEqual([
      { hash: "abc1234", author: "Miri", date: "now", subject: "ok" },
      { hash: "bcd2345", author: "Miri", date: "now", subject: "" },
    ]);
  });

  it("skips lines that are not commits", () => {
    expect(parseLog("")).toEqual([]);
    expect(parseLog("fatal: something\n\nabc1234\tMiri\tnow\tok")).toHaveLength(1);
  });
});
