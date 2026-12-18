"use client";

import { Button } from "@repo/ui/button";
import { CreditCard, Shield } from "lucide-react";
import { useTranslations } from "@/i18n/provider";
import type { CheckoutPaymentMethod, InstallmentProvider } from "./types";

type PaymentStepProps = {
  paymentMethod: CheckoutPaymentMethod | null;
  onPaymentMethodChange: (method: CheckoutPaymentMethod) => void;
  installmentProvider: InstallmentProvider | null;
  onInstallmentProviderChange: (provider: InstallmentProvider) => void;
  credoVariant: "zero" | "standard";
  onCredoVariantChange: (variant: "zero" | "standard") => void;
  keepzPersonalNumber: string;
  onKeepzPersonalNumberChange: (value: string) => void;
  onlineInstallmentsAllowed: boolean;
  onBack: () => void;
  onSubmit: () => Promise<void> | void;
  submitting: boolean;
};

export function PaymentStep({
  paymentMethod,
  onPaymentMethodChange,
  onBack,
  onSubmit,
  submitting,
}: PaymentStepProps) {
  const t = useTranslations();

  return (
    <form
      className="bg-white border border-slate-200 rounded-xl p-6"
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit();
      }}
    >
      <div className="flex items-center gap-3 mb-6">
        <CreditCard className="h-5 w-5 text-emerald-600" />
        <h2 className="text-lg font-semibold">{t("checkout.payment.title")}</h2>
      </div>

      <fieldset disabled={submitting} className="min-w-0">
        <div className="space-y-3 mb-6">
          <label className="flex items-center space-x-3 p-4 border border-slate-200 rounded-lg cursor-pointer hover:border-emerald-500/50 transition-colors">
            <input
              type="radio"
              id="card"
              name="payment"
              value="card"
              required
              checked={paymentMethod === "card"}
              onChange={() => onPaymentMethodChange("card")}
              className="h-4 w-4 text-emerald-600"
            />
            <span className="flex-1 cursor-pointer">{t("checkout.payment.card")}</span>
          </label>
        </div>

        <div className="flex items-center gap-2 text-sm text-slate-600 mb-6">
          <Shield className="h-4 w-4" />
          <span>{t("checkout.payment.secureNote")}</span>
        </div>

        <div className="flex flex-col gap-4 sm:flex-row">
          <Button variant="outline" onClick={onBack} className="w-full sm:flex-1">
            {t("checkout.actions.back")}
          </Button>
          <Button
            type="submit"
            className="w-full sm:flex-1"
            size="lg"
            disabled={submitting || !paymentMethod}
          >
            {submitting
              ? t("checkout.actions.processing")
              : !paymentMethod
                ? t("checkout.payment.chooseMethod")
                : t("checkout.actions.placeOrder")}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
