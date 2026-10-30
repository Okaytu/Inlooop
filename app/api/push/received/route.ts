import { markReceived } from "@/lib/data/tasks";

// A pop-up reached this device (public/sw.js calls this as it arrives, with this browser's session), so
// what it brings counts as received for its sender's ticks. JSON only, as /api/push/read.
export async function POST(request: Request) {
  if (request.headers.get("content-type") !== "application/json") return new Response(null, { status: 415 });
  const error = await markReceived();
  return new Response(null, { status: error ? 400 : 204 });
}
