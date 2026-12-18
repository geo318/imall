import { type NextRequest, NextResponse } from "next/server";
import { normalizeCheckoutReturnPath } from "@/components/checkout/credo-launch";

export async function GET(request: NextRequest) {
  const returnTo = request.nextUrl.searchParams.get("returnTo")?.trim();
  if (returnTo) {
    const fallbackUrl = new URL(normalizeCheckoutReturnPath(returnTo), request.nextUrl.origin);
    fallbackUrl.searchParams.set(
      "installment_error",
      "Credo installments are temporarily disabled.",
    );
    return NextResponse.redirect(fallbackUrl);
  }

  return NextResponse.json(
    { error: "Credo installments are temporarily disabled", code: "INSTALLMENTS_DISABLED" },
    { status: 410 },
  );
}
