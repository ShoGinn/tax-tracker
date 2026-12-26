import Decimal from "decimal.js";

import type { PaycheckResponse } from "../api/types";
import { isRegularPayment } from "./periods";
import { sumAmounts } from "./tax";

export const paycheckGross = (record: PaycheckResponse) =>
  new Decimal(record.gross_wages).plus(record.bonus);

export function recurringPaycheck(history: PaycheckResponse[]) {
  const regular = history.filter(isRegularPayment);
  const ordinary = regular.filter((record) => new Decimal(record.bonus).isZero());
  const sample = ordinary.length ? ordinary : regular;
  if (!sample.length) return null;

  const average = (amount: (record: PaycheckResponse) => Decimal.Value) =>
    sumAmounts(sample, amount).div(sample.length);
  // When only combined checks exist, estimate the regular-wage share of deductions and withholding.
  const share = (record: PaycheckResponse, amount: string) => {
    const gross = paycheckGross(record);
    return gross.gt(0) ? new Decimal(amount).times(record.gross_wages).div(gross) : 0;
  };

  return {
    gross: average((record) => record.gross_wages),
    deductions: average((record) => share(record, record.total_pretax_deductions)),
    withholding: average((record) => share(record, record.federal_withholding)),
  };
}
