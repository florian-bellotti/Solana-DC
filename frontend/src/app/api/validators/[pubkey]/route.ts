import { NextResponse } from "next/server";

import { getValidator } from "@/lib/api";

export const dynamic = "force-dynamic";

// Surfaces the full /v1/validators/:pubkey payload (including the signals
// audit trail with active-ping latencies) to the client-side drawer. The
// list endpoint deliberately strips signals for payload-size reasons; the
// drawer fetches this lazily when a validator is selected.
export async function GET(_req: Request, ctx: { params: Promise<{ pubkey: string }> }) {
  const { pubkey } = await ctx.params;
  if (!pubkey || pubkey.length < 32) {
    return NextResponse.json({ error: "invalid pubkey" }, { status: 400 });
  }
  const validator = await getValidator(pubkey);
  if (!validator) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  return NextResponse.json(validator);
}
