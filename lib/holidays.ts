// Company holidays, marked on the calendar. Starting list: the closed holidays of central
// government offices in Delhi/New Delhi (DoP&T O.M. F.No.12/2/2023-JCA, Annexure-I: 3 Jul 2025 for
// 2026, 16 Jul 2026 for 2027), with DoP&T's later changes noted beside the day.
// To change a day, edit this list and deploy; add next year's days each July, when DoP&T publishes
// them. One entry per day (two holidays on one day share it).
// ponytail: one list for the whole company; a holidays table edited by Top Management if offices in
// different states need different days.
export const HOLIDAYS: { date: string; name: string }[] = [
  { date: "2026-01-26", name: "Republic Day" },
  { date: "2026-03-04", name: "Holi" },
  { date: "2026-03-21", name: "Eid ul-Fitr" },
  { date: "2026-03-26", name: "Ram Navami" },
  { date: "2026-03-31", name: "Mahavir Jayanti" },
  { date: "2026-04-03", name: "Good Friday" },
  { date: "2026-04-14", name: "Ambedkar Jayanti" }, // declared by DoP&T O.M. 12/4/2020-JCA, 9 Apr 2026
  { date: "2026-05-01", name: "Buddha Purnima" },
  { date: "2026-05-28", name: "Eid ul-Adha (Bakrid)" }, // moved from 27 May by DoP&T O.M., 22 May 2026
  { date: "2026-06-26", name: "Muharram" },
  { date: "2026-08-15", name: "Independence Day" },
  { date: "2026-08-26", name: "Milad-un-Nabi" },
  { date: "2026-09-04", name: "Janmashtami" },
  { date: "2026-10-02", name: "Gandhi Jayanti" },
  { date: "2026-10-20", name: "Dussehra" },
  { date: "2026-11-08", name: "Diwali" },
  { date: "2026-11-24", name: "Guru Nanak Jayanti" },
  { date: "2026-12-25", name: "Christmas" },
  // 2027: Eid ul-Fitr, Eid ul-Adha, Muharram and Milad-un-Nabi follow the moon; DoP&T may move them a day.
  { date: "2027-01-26", name: "Republic Day" },
  { date: "2027-03-10", name: "Eid ul-Fitr" },
  { date: "2027-03-23", name: "Holi" },
  { date: "2027-03-26", name: "Good Friday" },
  // { date: "2027-04-14", name: "Ambedkar Jayanti" }, // DoP&T declared it each April (2025, 2026); add once announced
  { date: "2027-04-15", name: "Ram Navami" },
  { date: "2027-04-19", name: "Mahavir Jayanti" },
  { date: "2027-05-17", name: "Eid ul-Adha (Bakrid)" },
  { date: "2027-05-20", name: "Buddha Purnima" },
  { date: "2027-06-16", name: "Muharram" },
  { date: "2027-08-15", name: "Independence Day · Milad-un-Nabi" },
  { date: "2027-08-25", name: "Janmashtami" },
  { date: "2027-10-02", name: "Gandhi Jayanti" },
  { date: "2027-10-09", name: "Dussehra" },
  { date: "2027-10-29", name: "Diwali" },
  { date: "2027-11-14", name: "Guru Nanak Jayanti" },
  { date: "2027-12-25", name: "Christmas" },
];