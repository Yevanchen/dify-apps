import { isDifyModuleEnabled } from "@repo/core";
import { reportCaughtError as observeCaughtError } from "@repo/core/diagnostics";
import { NextResponse } from "next/server";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export async function POST(req: Request) {
  const url = process.env.MARKETING_API_URL;
  if (!isDifyModuleEnabled("cloud") || !url) {
    return NextResponse.json({ error: "Cloud waitlist is disabled." }, { status: 410 });
  }

  let email = "";
  try {
    const body = (await req.json()) as { email?: unknown };
    email = typeof body?.email === "string" ? body.email.trim() : "";
  } catch (diagnosticFailure) {
    observeCaughtError(diagnosticFailure, "dashboard/app/api/cloud-waitlist/route");
    /* malformed body → falls through to the validation error below */
  }

  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, source: "cloud-deploy-waitlist" }),
    });
    if (!res.ok) {
      return NextResponse.json({ error: "Couldn't reach the waitlist. Try again." }, { status: 502 });
    }
    return NextResponse.json({ ok: true, forwarded: true });
  } catch (diagnosticFailure) {
    observeCaughtError(diagnosticFailure, "dashboard/app/api/cloud-waitlist/route");
    return NextResponse.json({ error: "Couldn't reach the waitlist. Try again." }, { status: 502 });
  }
}
