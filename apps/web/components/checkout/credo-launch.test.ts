import { expect, test } from "bun:test";
import {
  normalizeCheckoutReturnPath,
  normalizeCredoRedirectUrl,
  normalizeKeepzRedirectUrl,
} from "./credo-launch";

test("bank redirects require HTTPS and an exact bank domain or subdomain", () => {
  for (const [normalize, domain] of [
    [normalizeCredoRedirectUrl, "credo.ge"],
    [normalizeKeepzRedirectUrl, "keepz.me"],
  ] as const) {
    expect(normalize(`http://pay.${domain}/checkout`)).toBe(`https://pay.${domain}/checkout`);
    for (const invalid of [
      `https://evil${domain}/`,
      `https://${domain}.evil.com/`,
      `https://user:pass@${domain}/`,
      `ftp://${domain}/`,
      "javascript:alert(1)",
      "invalid",
    ]) {
      expect(normalize(invalid)).toBe("");
    }
  }
});

test("checkout return paths cannot navigate to another origin", () => {
  expect(normalizeCheckoutReturnPath("/ka/checkout?provider=credo")).toBe(
    "/ka/checkout?provider=credo",
  );
  for (const invalid of ["//evil.com", "/\\evil.com", "https://evil.com", "/\n/evil.com"]) {
    expect(normalizeCheckoutReturnPath(invalid)).toBe("/");
  }
});
