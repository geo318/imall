export type OnlineCheckoutProvider = "credo" | "keepz";
export type OnlineCheckoutPaymentType = "card" | "installments";

type LaunchUrlInput = {
  provider: OnlineCheckoutProvider;
  paymentType?: OnlineCheckoutPaymentType;
  cartId: string;
  cartKey: string;
  installmentLength?: number;
  clientFullName?: string;
  mobile?: string;
  email?: string;
  factAddress?: string;
  personalNumber?: string;
  isForeign?: boolean;
  returnTo?: string;
};

type CredoLaunchUrlInput = Omit<
  LaunchUrlInput,
  "provider" | "paymentType" | "personalNumber" | "isForeign"
> & {
  credoVariant?: "zero" | "standard";
};

type KeepzLaunchUrlInput = Omit<
  LaunchUrlInput,
  "provider" | "installmentLength" | "clientFullName" | "mobile" | "email" | "factAddress"
>;

function normalizeBankRedirectUrl(rawUrl: string, domain: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    if (
      (parsed.hostname !== domain && !parsed.hostname.endsWith(`.${domain}`)) ||
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.port
    )
      return "";
    parsed.protocol = "https:";
    return parsed.toString();
  } catch {
    return "";
  }
}

export function normalizeCredoRedirectUrl(rawUrl: string): string {
  return normalizeBankRedirectUrl(rawUrl, "credo.ge");
}

export function normalizeKeepzRedirectUrl(rawUrl: string): string {
  return normalizeBankRedirectUrl(rawUrl, "keepz.me");
}

export function normalizeCheckoutReturnPath(returnTo: string | null): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: reject URL characters that can change the redirect origin.
  if (!returnTo?.startsWith("/") || returnTo.startsWith("//") || /[\\\u0000-\u0020]/.test(returnTo))
    return "/";
  return returnTo;
}

export function normalizeCredoMobile(rawValue: string): string {
  const digits = rawValue.replace(/\D/g, "");
  if (digits.startsWith("995") && digits.length >= 12) {
    return digits.slice(3);
  }
  return digits;
}

export function normalizeKeepzPersonalNumber(rawValue: string): string {
  return rawValue.replace(/\D/g, "");
}

function buildInstallmentLaunchUrl({
  provider,
  paymentType = "installments",
  cartId,
  cartKey,
  installmentLength,
  clientFullName,
  mobile,
  email,
  factAddress,
  personalNumber,
  isForeign,
  returnTo,
}: LaunchUrlInput): string {
  const params = new URLSearchParams({
    cartId,
    cartKey,
    paymentType,
  });

  if (provider === "credo") {
    params.set("installmentLength", String(installmentLength ?? 12));
    if (clientFullName?.trim()) params.set("clientFullName", clientFullName.trim());
    if (mobile?.trim()) params.set("mobile", mobile.trim());
    if (email?.trim()) params.set("email", email.trim());
    if (factAddress?.trim()) params.set("factAddress", factAddress.trim());
  } else {
    if (personalNumber?.trim()) params.set("personalNumber", personalNumber.trim());
    if (typeof isForeign === "boolean") params.set("isForeign", String(isForeign));
  }

  if (returnTo?.trim()) params.set("returnTo", returnTo.trim());

  return `/api/checkout/installments/${provider}/launch?${params.toString()}`;
}

export function buildCredoLaunchUrl(input: CredoLaunchUrlInput): string {
  const { credoVariant, ...rest } = input;
  const base = buildInstallmentLaunchUrl({
    ...rest,
    provider: "credo",
    paymentType: "installments",
  });
  if (credoVariant === "standard") {
    return `${base}&credoVariant=standard`;
  }
  return base;
}

export function buildKeepzLaunchUrl(input: KeepzLaunchUrlInput): string {
  return buildInstallmentLaunchUrl({
    ...input,
    provider: "keepz",
  });
}
