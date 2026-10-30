import type { Person } from "./types";

// Who a message pings. The same rule the chat uses to highlight an @name: the name typed in full,
// picked from the pop-up or not. `members` are the people on the task; `picked` are the names taken
// from the list (which may include people not on the task yet — only those can be added).
export function mentionsIn(body: string, members: Person[], picked: Person[]): Person[] {
  const people = [...members, ...picked.filter((p) => !members.some((m) => m.id === p.id))];
  return people.filter((p) => body.includes(`@${p.full_name}`));
}

// node lib/mentions.ts
if (typeof process !== "undefined" && process.argv?.[1]?.endsWith("lib/mentions.ts")) {
  const assert = (what: string, got: string[], want: string[]) => {
    if (got.join() !== want.join()) throw new Error(`${what}: got [${got}], want [${want}]`);
  };
  const sid = { id: "sid", full_name: "Siddharth Pillai" };
  const outsider = { id: "out", full_name: "Ankit Bansal" };
  const ids = (body: string, picked: Person[] = []) => mentionsIn(body, [sid], picked).map((p) => p.id);

  // H014: typed in full, never picked — still a mention.
  assert("typed in full", ids("@Siddharth Pillai please take this over"), ["sid"]);
  assert("pick deleted again", ids("picked instead", [sid]), []); // gone from the text, gone from the ping
  assert("picked and typed", ids("@Siddharth Pillai", [sid]), ["sid"]); // counts once
  // A non-member's name only counts when it was picked (and sending adds them).
  assert("not on the task", ids("@Ankit Bansal have a look"), []);
  assert("picked from the list", ids("@Ankit Bansal have a look", [outsider]), ["out"]);
  console.log("mentionsIn ok");
}
