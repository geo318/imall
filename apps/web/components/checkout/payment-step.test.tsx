import { expect, test } from "bun:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "../../i18n/provider";
import messages from "../../messages/ka.json";
import { PaymentStep } from "./payment-step";
import { useCheckoutController } from "./use-checkout-controller";

function renderPayment(props: Partial<ComponentProps<typeof PaymentStep>> = {}) {
  return renderToStaticMarkup(
    <I18nProvider locale="ka" messages={messages}>
      <PaymentStep
        paymentMethod={null}
        onPaymentMethodChange={() => {}}
        installmentProvider={null}
        onInstallmentProviderChange={() => {}}
        credoVariant="zero"
        onCredoVariantChange={() => {}}
        keepzPersonalNumber=""
        onKeepzPersonalNumberChange={() => {}}
        onlineInstallmentsAllowed
        onBack={() => {}}
        onSubmit={() => {}}
        submitting={false}
        {...props}
      />
    </I18nProvider>,
  );
}

test("unsupported PayPal and pretend card entry never appear", () => {
  const html = renderPayment({ paymentMethod: "card" });
  expect(html).not.toContain("PayPal");
  expect(html).not.toContain('id="cardNumber"');
  expect(html).not.toContain('id="cvc"');
  expect(html).toContain("<form");
});

test("payment controls lock during launch", () => {
  const html = renderPayment({
    submitting: true,
  });
  expect(html).toContain('<fieldset disabled=""');
});

function CheckoutSelectionProbe() {
  const checkout = useCheckoutController({ cartKey: "cart" });
  return (
    <output
      data-payment={checkout.paymentMethod ?? "none"}
      data-provider={checkout.installmentProvider ?? "none"}
    />
  );
}

test("checkout starts without a payment choice and shows no installments", () => {
  const state = renderToStaticMarkup(
    <I18nProvider locale="ka" messages={messages}>
      <CheckoutSelectionProbe />
    </I18nProvider>,
  );
  expect(state).toContain('data-payment="none"');
  expect(state).toContain('data-provider="none"');
  const html = renderPayment({ paymentMethod: null });
  expect(html).not.toContain('checked=""');
  expect(html).toMatch(/type="submit"[^>]*disabled=""/);
  expect(html).not.toContain("განვად");
});
