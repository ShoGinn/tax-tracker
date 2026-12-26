import Decimal from "decimal.js";

import fica2025 from "../../../../src/taxtracker/data/fica_limits_2025.json";
import fica2026 from "../../../../src/taxtracker/data/fica_limits_2026.json";
import tax2025 from "../../../../src/taxtracker/data/tax_brackets_2025.json";
import tax2026 from "../../../../src/taxtracker/data/tax_brackets_2026.json";
import type {
  AvailableYearsResponse,
  BracketBreakdown,
  FilingStatus,
  TaxCalculationRequest,
  TaxCalculationResponse,
  TaxReconciliationResponse,
} from "../api/types";
import type { BrowserSnapshot } from "../storage/browserStore";

const tables = new Map([
  [2025, { federal: tax2025, fica: fica2025 }],
  [2026, { federal: tax2026, fica: fica2026 }],
]);

export const getAvailableYears = (): AvailableYearsResponse => {
  const years = [...tables.keys()].sort((a, b) => a - b);
  return {
    available_years: years,
    latest_year: years.at(-1) ?? null,
    data_directory: "Bundled tax tables",
  };
};

export function taxTables(year: number) {
  const data = tables.get(year);
  if (!data) throw new Error(`Tax tables are unavailable for ${year}.`);
  return data;
}

export function nonnegativeAmount(value?: Decimal.Value | null): Decimal {
  const amount = new Decimal(typeof value === "string" ? value.trim() || "0" : (value ?? 0));
  if (!amount.isFinite() || amount.lt(0)) {
    throw new Error("Enter a finite, non-negative amount.");
  }
  return amount;
}

export function ratePercent(numerator: Decimal, denominator: Decimal): Decimal {
  return denominator.gt(0) ? numerator.div(denominator).times(100) : new Decimal(0);
}

export function sumAmounts<T>(records: T[], getAmount: (record: T) => Decimal.Value): Decimal {
  return records.reduce((total, record) => total.plus(getAmount(record)), new Decimal(0));
}

export function calculateTaxes(data: TaxCalculationRequest): TaxCalculationResponse {
  const { federal, fica } = taxTables(data.tax_year ?? getAvailableYears().latest_year!);
  const status = data.filing_status;
  const brackets = federal.tax_brackets[status];
  if (!Array.isArray(brackets)) throw new Error("Select a supported filing status.");

  const w2 = nonnegativeAmount(data.w2_gross_income);
  const pension = nonnegativeAmount(data.pension_gross_income);
  const w2Deductions = nonnegativeAmount(data.w2_pretax_deductions);
  const pensionDeductions = nonnegativeAmount(data.retirement_pretax_deductions);
  if (w2Deductions.gt(w2) || pensionDeductions.gt(pension)) {
    throw new Error("Pre-tax deductions cannot exceed the corresponding income.");
  }
  const gross = w2.plus(pension);
  const agi = gross.minus(w2Deductions).minus(pensionDeductions);
  const deductionType =
    data.use_standard_deduction === false ? "Itemized Deduction" : "Standard Deduction";
  const isMarried = status === "married_filing_jointly" || status === "married_filing_separately";
  let deduction = new Decimal(federal.standard_deductions.amounts[status]);
  if (deductionType === "Itemized Deduction") {
    deduction = nonnegativeAmount(data.itemized_deduction_amount);
  } else if (data.age_65_plus) {
    deduction = deduction.plus(
      federal.standard_deductions.additional_age_65_plus[isMarried ? "married" : "single"],
    );
  }
  const taxable = Decimal.max(0, agi.minus(deduction));
  const breakdown: BracketBreakdown[] = [];
  let floor = new Decimal(0);
  let federalTax = new Decimal(0);
  let marginalRate = new Decimal(0);
  for (const { threshold, rate } of brackets) {
    if (taxable.lte(floor)) break;
    const upperBound = threshold === null ? taxable : Decimal.min(taxable, threshold);
    const slice = upperBound.minus(floor);
    const tax = slice.times(rate);
    breakdown.push({
      bracket_min: floor.toNumber(),
      bracket_max: threshold,
      rate,
      taxable_amount: slice.toNumber(),
      tax_amount: tax.toNumber(),
    });
    federalTax = federalTax.plus(tax);
    marginalRate = new Decimal(rate);
    if (upperBound.eq(taxable)) break;
    floor = upperBound;
  }
  const children = data.num_children ?? 0;
  if (!Number.isSafeInteger(children) || children < 0) {
    throw new Error("Enter a whole number of qualifying children.");
  }
  const credit = federal.child_tax_credit;
  // IRC §24(b) reduces the credit by $50 per $1,000 or fraction over the threshold.
  const phaseOut = Decimal.max(0, agi.minus(credit.phase_out_threshold[status]))
    .div(1000)
    .ceil()
    .times(50);
  const eligibleCredit = Decimal.max(
    0,
    new Decimal(children).times(credit.amount_per_child).minus(phaseOut),
  );
  // This estimate models the nonrefundable credit. The ACTC needs eligibility inputs.
  const appliedCredit = Decimal.min(federalTax, eligibleCredit);
  const liability = federalTax.minus(appliedCredit).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  const ssWages = Decimal.min(w2, fica.social_security.wage_base_limit);
  const socialSecurity = ssWages
    .times(fica.social_security.employee_rate)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const medicare = w2.times(fica.medicare.employee_rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const additionalMedicare = Decimal.max(0, w2.minus(fica.additional_medicare.thresholds[status]))
    .times(fica.additional_medicare.rate)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const notes = ["Federal estimate uses rate schedules and supported deductions and credits."];
  if (w2.gt(0)) {
    notes.push(
      "Payroll tax estimate assumes all entered W-2 gross is subject to FICA and uses one worker’s Social Security cap.",
    );
  }
  if (children > 0)
    notes.push(
      "Child tax credit can reduce this estimate to zero. Refundable credits are outside this estimate.",
    );
  if (data.age_65_plus) {
    notes.push(
      "Age 65+ models one regular additional standard deduction when applicable. The separate enhanced senior deduction is outside this estimate.",
    );
  }

  return {
    gross_income: gross.toString(),
    retirement_pretax_deductions: pensionDeductions.toString(),
    adjusted_gross_income: agi.toString(),
    deduction_amount: deduction.toString(),
    deduction_type: deductionType,
    taxable_income: taxable.toString(),
    federal_tax_owed: federalTax.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString(),
    child_tax_credits: appliedCredit.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString(),
    total_tax_liability: liability.toString(),
    effective_tax_rate: ratePercent(liability, agi).toString(),
    marginal_tax_rate: marginalRate.times(100).toString(),
    breakdown_by_bracket: breakdown,
    fica_taxes: {
      social_security_tax: socialSecurity.toString(),
      medicare_tax: medicare.toString(),
      additional_medicare_tax: additionalMedicare.toString(),
      total_fica: socialSecurity.plus(medicare).plus(additionalMedicare).toString(),
      ss_wage_base_limit: String(fica.social_security.wage_base_limit),
      ss_taxable_wages: ssWages.toString(),
    },
    total_household_income: gross.plus(nonnegativeAmount(data.non_taxable_income)).toString(),
    notes,
  };
}

type ReconciliationOptions = {
  filing_status: FilingStatus;
  num_children: number;
  age_65_plus: boolean;
  use_standard_deduction: boolean;
  itemized_deduction_amount: number;
};

export function reconcileRecords(
  year: number,
  snapshot: BrowserSnapshot,
  options: ReconciliationOptions,
  asOfDate: string,
): TaxReconciliationResponse {
  const actual = ({ pay_date }: { pay_date: string }) =>
    pay_date.startsWith(`${year}-`) && pay_date <= asOfDate;
  const paychecks = snapshot.paychecks.filter(actual);
  const pensions = snapshot.pensions.filter(actual);
  const benefits = snapshot.non_taxable_income.filter(actual);
  const w2Gross = sumAmounts(paychecks, (record) =>
    new Decimal(record.gross_wages).plus(record.bonus),
  );
  const w2Pretax = sumAmounts(paychecks, (record) => record.total_pretax_deductions);
  const pensionGross = sumAmounts(pensions, (record) => record.gross_amount);
  const pensionPretax = sumAmounts(pensions, (record) => record.pretax_deductions);
  const nonTaxable = sumAmounts(benefits, (record) => record.amount);
  const federalWithheld = sumAmounts(paychecks, (record) => record.federal_withholding).plus(
    sumAmounts(pensions, (record) => record.federal_withholding),
  );
  const ficaWithheld = sumAmounts(paychecks, (record) =>
    new Decimal(record.social_security).plus(record.medicare),
  );
  const tax = calculateTaxes({
    ...options,
    tax_year: year,
    itemized_deduction_amount: String(options.itemized_deduction_amount),
    w2_gross_income: w2Gross.toString(),
    w2_pretax_deductions: w2Pretax.toString(),
    pension_gross_income: pensionGross.toString(),
    retirement_pretax_deductions: pensionPretax.toString(),
    non_taxable_income: nonTaxable.toString(),
  });
  // Income tax only. Form 8959 liability and its withholding credit are outside this balance.
  const balance = federalWithheld.minus(tax.total_tax_liability);
  return {
    ...tax,
    tax_year: year,
    filing_status: options.filing_status,
    num_children: options.num_children,
    w2_gross: w2Gross.toString(),
    w2_pretax_deductions: w2Pretax.toString(),
    w2_taxable: w2Gross.minus(w2Pretax).toString(),
    pension_gross: pensionGross.toString(),
    pension_pretax_deductions: pensionPretax.toString(),
    pension_taxable: pensionGross.minus(pensionPretax).toString(),
    non_taxable_income: nonTaxable.toString(),
    total_taxable_income: tax.adjusted_gross_income,
    total_federal_withheld: federalWithheld.toString(),
    total_fica_withheld: ficaWithheld.toString(),
    total_withheld: federalWithheld.plus(ficaWithheld).toString(),
    combined_liability: new Decimal(tax.total_tax_liability)
      .plus(tax.fica_taxes.total_fica)
      .toString(),
    refund_or_owed: balance.toString(),
    overpayment_percentage: ratePercent(balance, new Decimal(tax.total_tax_liability)).toString(),
    result_status: balance.gt(0) ? "REFUND" : balance.lt(0) ? "OWED" : "EVEN",
  };
}
