import Decimal from "decimal.js";

import type {
  CompareYearsRequest,
  CompareYearsResponse,
  DashboardProjectionResponse,
  ProjectYearRequest,
  ProjectYearResponse,
} from "../api/types";
import type { BrowserSnapshot } from "../storage/browserStore";
import { paycheckGross, recurringPaycheck } from "./paychecks";
import { dateValue, monthlyStreams, paychecksByEmployer, remainingPayments } from "./periods";
import {
  calculateTaxes,
  getAvailableYears,
  nonnegativeAmount,
  ratePercent,
  sumAmounts,
} from "./tax";

function projection(data: ProjectYearRequest, federalWithholding = new Decimal(0)) {
  const year = data.projection_year ?? getAvailableYears().latest_year!;
  const w2 = nonnegativeAmount(data.w2_gross);
  const w2Deductions = nonnegativeAmount(data.w2_pretax_deductions);
  const pension = nonnegativeAmount(data.pension_gross);
  const pensionDeductions = nonnegativeAmount(data.pension_pretax_deductions);
  const tax = calculateTaxes({
    tax_year: year,
    filing_status: data.filing_status,
    num_children: data.num_children,
    age_65_plus: data.age_65_plus,
    use_standard_deduction: data.use_standard_deduction,
    itemized_deduction_amount: data.itemized_deduction_amount,
    w2_gross_income: w2.toString(),
    w2_pretax_deductions: w2Deductions.toString(),
    pension_gross_income: pension.toString(),
    retirement_pretax_deductions: pensionDeductions.toString(),
    non_taxable_income: data.va_disability,
  });
  const fields: ProjectYearResponse = {
    year,
    filing_status: data.filing_status,
    w2_gross: w2.toString(),
    w2_taxable: w2.minus(w2Deductions).toString(),
    pension_taxable: pension.minus(pensionDeductions).toString(),
    total_taxable_income: tax.adjusted_gross_income,
    taxable_income: tax.taxable_income,
    federal_tax_liability: tax.total_tax_liability,
    fica_liability: tax.fica_taxes.total_fica,
    total_tax_liability: new Decimal(tax.total_tax_liability)
      .plus(tax.fica_taxes.total_fica)
      .toString(),
    estimated_withholding: federalWithholding.toString(),
    // Income tax only. Form 8959 liability and its withholding credit are outside this balance.
    estimated_refund_or_owed: federalWithholding.minus(tax.total_tax_liability).toString(),
    effective_rate: tax.effective_tax_rate,
    marginal_rate: tax.marginal_tax_rate,
  };
  return { fields, deduction_type: tax.deduction_type, deduction_amount: tax.deduction_amount };
}

export function projectYear(data: ProjectYearRequest): ProjectYearResponse {
  return projection(data).fields;
}

export function compareYears(data: CompareYearsRequest): CompareYearsResponse {
  const years = getAvailableYears().available_years;
  const base = projectYear({
    ...data,
    projection_year: data.base_year ?? years.at(-2),
    w2_gross: data.base_w2_gross,
    pension_gross: data.base_pension,
  });
  const comparison = projectYear({
    ...data,
    projection_year: data.comparison_year ?? years.at(-1),
    w2_gross: data.comparison_w2_gross,
    pension_gross: data.comparison_pension,
  });

  const change = (prior: string, latest: string) => {
    const denominator = new Decimal(prior);
    const difference = new Decimal(latest).minus(denominator);
    return {
      amount: difference.toNumber(),
      percentage: denominator.isZero() ? null : ratePercent(difference, denominator).toNumber(),
    };
  };

  const incomeChange = change(base.taxable_income, comparison.taxable_income);
  const taxChange = change(base.total_tax_liability, comparison.total_tax_liability);
  const from = Number(base.marginal_rate);
  const to = Number(comparison.marginal_rate);
  return {
    projections: [base, comparison],
    comparisons: [
      {
        from_year: base.year,
        to_year: comparison.year,
        income_change: incomeChange,
        tax_change: taxChange,
        effective_rate_change: {
          amount: new Decimal(comparison.effective_rate).minus(base.effective_rate).toNumber(),
          from: Number(base.effective_rate),
          to: Number(comparison.effective_rate),
        },
        marginal_bracket_change: { from, to, moved_bracket: from !== to },
      },
    ],
    summary: {
      years_compared: 2,
      total_income_change: incomeChange.amount,
      total_tax_change: taxChange.amount,
    },
  };
}

function projectAmount<T>(
  records: T[],
  actuals: T[],
  remaining: number,
  getAmount: (record: T) => Decimal.Value,
  sampleCount = actuals.length,
): Decimal {
  const booked = sumAmounts(records, getAmount);
  if (sampleCount === 0 || remaining === 0) return booked;
  return booked.plus(sumAmounts(actuals, getAmount).times(remaining).div(sampleCount));
}

export function dashboardProjection(
  year: number,
  snapshot: BrowserSnapshot,
  asOfDate: string,
): DashboardProjectionResponse {
  const currentYear = dateValue(asOfDate).getUTCFullYear();
  const current = year === currentYear;
  const endOfYear = `${year}-12-31`;
  const { config } = snapshot;
  const inYear = (record: { pay_date: string }) => record.pay_date.startsWith(`${year}-`);
  const actual = (record: { pay_date: string }) => record.pay_date <= asOfDate;
  const paychecks = snapshot.paychecks.filter(inYear);
  const pensions = snapshot.pensions.filter(inYear);
  const benefits = snapshot.non_taxable_income.filter(inYear);
  const actualPaychecks = paychecks.filter(actual);
  const actualPensions = pensions.filter(actual);
  const actualBenefits = benefits.filter(actual);
  const employers = new Map(snapshot.employers.map((record) => [record.id, record]));

  let remainingW2 = 0;
  let w2Gross = new Decimal(0);
  let w2Pretax = new Decimal(0);
  let w2Withheld = new Decimal(0);
  for (const [id, records] of paychecksByEmployer(paychecks)) {
    const recurring = recurringPaycheck(records.filter(actual));
    const employer = employers.get(id);
    const end = employer?.end_date;
    const remaining =
      current && recurring
        ? remainingPayments(
            asOfDate,
            employer?.pay_frequency ?? config.w2_pay_frequency,
            records,
            end && end < endOfYear ? end : endOfYear,
            employer?.start_date,
          )
        : 0;
    remainingW2 += remaining;
    w2Gross = w2Gross
      .plus(sumAmounts(records, paycheckGross))
      .plus(recurring?.gross.times(remaining) ?? 0);
    w2Pretax = w2Pretax
      .plus(sumAmounts(records, (record) => record.total_pretax_deductions))
      .plus(recurring?.deductions.times(remaining) ?? 0);
    w2Withheld = w2Withheld
      .plus(sumAmounts(records, (record) => record.federal_withholding))
      .plus(recurring?.withholding.times(remaining) ?? 0);
  }
  const pensionStreams = monthlyStreams(pensions, asOfDate, (record) => record.source_description);
  const benefitStreams = monthlyStreams(benefits, asOfDate, (record) => record.source_type);
  const projectMonthly = <T>(
    streams: { payments: T[]; actuals: T[]; recordedMonths: number; remaining: number }[],
    getAmount: (record: T) => Decimal.Value,
  ) =>
    sumAmounts(streams, ({ payments, actuals, recordedMonths, remaining }) =>
      projectAmount(payments, actuals, current ? remaining : 0, getAmount, recordedMonths),
    );
  const remainingMonths = (streams: { remaining: number; recordedMonths: number }[]) =>
    current
      ? Math.max(
          0,
          ...streams
            .filter(({ recordedMonths }) => recordedMonths > 0)
            .map(({ remaining }) => remaining),
        )
      : 0;
  const pensionGross = projectMonthly(pensionStreams, (record) => record.gross_amount);
  const pensionPretax = projectMonthly(pensionStreams, (record) => record.pretax_deductions);
  const pensionWithheld = projectMonthly(pensionStreams, (record) => record.federal_withholding);
  const benefitsTotal = projectMonthly(benefitStreams, (record) => record.amount);
  const { fields, deduction_amount, deduction_type } = projection(
    {
      ...config,
      projection_year: year,
      w2_gross: w2Gross.toString(),
      w2_pretax_deductions: w2Pretax.toString(),
      pension_gross: pensionGross.toString(),
      pension_pretax_deductions: pensionPretax.toString(),
      va_disability: benefitsTotal.toString(),
    },
    w2Withheld.plus(pensionWithheld),
  );

  return {
    year,
    is_current_year: current,
    as_of_date: asOfDate,
    ytd: {
      w2_gross: sumAmounts(actualPaychecks, paycheckGross).toString(),
      w2_pretax_deductions: sumAmounts(
        actualPaychecks,
        (record) => record.total_pretax_deductions,
      ).toString(),
      pension_gross: sumAmounts(actualPensions, (record) => record.gross_amount).toString(),
      pension_pretax_deductions: sumAmounts(
        actualPensions,
        (record) => record.pretax_deductions,
      ).toString(),
      va_income: sumAmounts(actualBenefits, (record) => record.amount).toString(),
      federal_withheld: sumAmounts(actualPaychecks, (record) => record.federal_withholding)
        .plus(sumAmounts(actualPensions, (record) => record.federal_withholding))
        .toString(),
      paycheck_count: actualPaychecks.length,
      pension_count: actualPensions.length,
      non_taxable_count: actualBenefits.length,
    },
    projected: {
      ...fields,
      pension_gross: pensionGross.toString(),
      va_income: benefitsTotal.toString(),
      deduction_amount,
      deduction_type,
    },
    remaining_periods: {
      w2: remainingW2,
      pension: remainingMonths(pensionStreams),
      non_taxable: remainingMonths(benefitStreams),
    },
  };
}
