import Decimal from "decimal.js";

import type { FilingStatus, WithholdingCalcRequest, WithholdingCalcResponse } from "../api/types";
import { withholdingTables } from "./withholding-tables";

const periodsByFrequency = new Map([
  ["annually", 1],
  ["semiannually", 2],
  ["quarterly", 4],
  ["monthly", 12],
  ["semimonthly", 24],
  ["biweekly", 26],
  ["weekly", 52],
  ["daily", 260],
]);

export function withholdingYear(year?: number): number {
  if (year === undefined) {
    const currentYear = new Date().getFullYear();
    return Object.hasOwn(withholdingTables, currentYear)
      ? currentYear
      : Math.max(...Object.keys(withholdingTables).map(Number));
  }
  if (!Object.hasOwn(withholdingTables, year)) {
    throw new Error(`Federal withholding tables are unavailable for ${year}.`);
  }
  return year;
}

export function withholdingAmount(value: string | undefined, label: string): Decimal {
  const amount = value?.trim() || "0";
  if (!/^\d+(?:\.\d*)?$|^\.\d+$/.test(amount)) {
    throw new Error(`${label} must be a nonnegative amount.`);
  }
  return new Decimal(amount);
}

interface PaycheckWithholding {
  year: number;
  filingStatus: FilingStatus;
  periods: number;
  taxablePay: Decimal;
  multipleJobs?: boolean;
  dependents?: Decimal;
  otherIncome?: Decimal;
  deductions?: Decimal;
  extra?: Decimal;
}

/** IRS Publication 15-T Worksheet 1A, for a W-4 from 2020 or later. */
export function withholdingPerPaycheck(input: PaycheckWithholding): Decimal {
  const { filingStatus, periods, taxablePay, multipleJobs } = input;
  if (!Number.isSafeInteger(periods) || periods < 1) {
    throw new Error("Paychecks per year must be a positive whole number.");
  }

  const table = withholdingTables[withholdingYear(input.year)];
  const status = filingStatus === "married_filing_separately" ? "single" : filingStatus;
  if (!Object.hasOwn(table, status)) throw new Error("Choose a supported filing status.");

  const standardAdjustment = filingStatus === "married_filing_jointly" ? 12900 : 8600;
  const adjusted = Decimal.max(
    0,
    taxablePay
      .times(periods)
      .plus(input.otherIncome ?? 0)
      .minus(input.deductions ?? 0)
      .minus(multipleJobs ? 0 : standardAdjustment),
  );
  const schedule = table[status][multipleJobs ? "checked" : "standard"];
  const row = schedule.findLast(([floor]) => adjusted.gte(floor));
  if (!row) throw new Error("No matching federal withholding bracket.");

  const [floor, base, percentage] = row;
  const tentativeAnnual = adjusted.minus(floor).times(percentage).div(100).plus(base);
  const annualAfterCredits = Decimal.max(0, tentativeAnnual.minus(input.dependents ?? 0));

  return annualAfterCredits
    .div(periods)
    .plus(input.extra ?? 0)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function calculateWithholding(data: WithholdingCalcRequest): WithholdingCalcResponse {
  const periods = periodsByFrequency.get(data.pay_frequency);
  if (periods === undefined) throw new Error("Choose a supported pay frequency.");

  const taxablePay = withholdingAmount(data.gross_pay_per_paycheck, "Taxable pay");
  const perPaycheck = withholdingPerPaycheck({
    year: withholdingYear(data.year),
    filingStatus: data.filing_status,
    periods,
    taxablePay,
    multipleJobs: data.multiple_jobs_checkbox,
    dependents: withholdingAmount(data.dependents_amount, "Step 3"),
    otherIncome: withholdingAmount(data.other_income_annual, "Step 4(a)"),
    deductions: withholdingAmount(data.deductions_annual, "Step 4(b)"),
    extra: withholdingAmount(data.extra_withholding, "Step 4(c)"),
  });

  return {
    gross_pay: taxablePay.toFixed(2),
    withholding_amount: perPaycheck.toFixed(2),
    pay_frequency: data.pay_frequency,
    annualized_gross: taxablePay.times(periods).toFixed(2),
    annualized_withholding: perPaycheck.times(periods).toFixed(2),
    effective_rate: taxablePay.isZero()
      ? "0.00"
      : perPaycheck.div(taxablePay).times(100).toFixed(2),
  };
}
