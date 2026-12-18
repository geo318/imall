import { Elysia } from "elysia";

export const customCheckoutRoutes = new Elysia({ prefix: "/custom-checkout" }).post(
  "/credo",
  ({ set }) => {
    set.status = 410;
    return {
      error: "Credo installments are temporarily disabled",
      code: "INSTALLMENTS_DISABLED",
    };
  },
);
