import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json(
    { error: "Credo installments are temporarily disabled", code: "INSTALLMENTS_DISABLED" },
    { status: 410 },
  );
}
