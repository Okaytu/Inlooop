import { purgeBin } from "@/lib/data/admin";

// Vercel Cron calls this once a day (vercel.json) with the CRON_SECRET it was given.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Not allowed", { status: 401 });
  }
  return Response.json(await purgeBin());
}
