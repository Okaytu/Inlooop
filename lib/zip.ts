// "Download all" and task exports: a .zip built in the browser, with no library. Files are stored as they are
// (photos and PDFs are already compressed), so this is just the zip layout around them.
// ponytail: no ZIP64, so up to 4 GB and 65,535 files in total; a task's files stay far below that.

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(data: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Names come from whoever uploaded the file, so each becomes one plain file name: no folders or
// "../" that could write outside the unzipped folder, nothing Windows refuses. Two files with the
// same name would overwrite each other when unzipped: "plan.pdf", "plan (2).pdf".
export function zipNames(names: string[]) {
  const seen = new Set<string>();
  return names.map((raw) => {
    const name = raw.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, "_").replace(/^[\s.]+|[\s.]+$/g, "").slice(-150) || "file";
    let candidate = name;
    for (let n = 2; seen.has(candidate.toLowerCase()); n++) {
      const dot = name.lastIndexOf(".");
      candidate = dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
    }
    seen.add(candidate.toLowerCase());
    return candidate;
  });
}

export type ZipEntry = { name: string; data: Blob; modified: Date };

// Each file is read once, only for its checksum, and the zip refers to the file itself rather than
// a copy: one file in memory at a time, not the whole set twice.
export async function zip(entries: ZipEntry[]): Promise<Blob> {
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;

  for (const { name, data, modified: at } of entries) {
    const path = new TextEncoder().encode(name);
    const crc = crc32(new Uint8Array(await data.arrayBuffer()));
    const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1); // local time, 2-second steps
    const date = (Math.max(at.getFullYear() - 1980, 0) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
    // The fields both headers share, from "version needed" to the name's length.
    const common = (v: DataView, at: number) => {
      v.setUint16(at, 20, true); // version needed: 2.0
      v.setUint16(at + 2, 0x0800, true); // the name is UTF-8
      v.setUint16(at + 4, 0, true); // stored, not compressed
      v.setUint16(at + 6, time, true);
      v.setUint16(at + 8, date, true);
      v.setUint32(at + 10, crc, true);
      v.setUint32(at + 14, data.size, true); // compressed size
      v.setUint32(at + 18, data.size, true); // size
      v.setUint16(at + 22, path.length, true);
    };
    const local = new Uint8Array(30 + path.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    common(lv, 4);
    local.set(path, 30);

    const entry = new Uint8Array(46 + path.length);
    const ev = new DataView(entry.buffer);
    ev.setUint32(0, 0x02014b50, true);
    ev.setUint16(4, 20, true); // made by: 2.0
    common(ev, 6);
    ev.setUint32(42, offset, true); // where its local header starts
    entry.set(path, 46);

    parts.push(local, data);
    central.push(entry);
    offset += local.length + data.size;
  }

  const size = central.reduce((n, e) => n + e.length, 0);
  if (entries.length > 0xffff || offset + size > 0xffffffff) throw new Error("Too many or too large files for one zip.");
  const end = new Uint8Array(22);
  const v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, entries.length, true); // entries on this disk
  v.setUint16(10, entries.length, true); // entries in all
  v.setUint32(12, size, true);
  v.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}
