import Decimal from "decimal.js";

import type {
  FilingStatus,
  MidYearDBW4OptimizeRequest,
  MidYearEmployerSummary,
  MidYearW4OptimizeResponse,
  W4OptimizeRequest,
  W4OptimizeResponse,
  W4Recommendation,
} from "../api/types";
import type { BrowserSnapshot } from "../storage/browserStore";
import { paycheckGross, recurringPaycheck } from "./paychecks";
import {
  dateValue,
  monthlyStreams,
  paychecksByEmployer,
  periodCount,
  remainingPayments,
} from "./periods";
import { calculateTaxes } from "./tax";
import { withholdingAmount, withholdingPerPaycheck, withholdingYear } from "./withholding";

interface Job {
  name: string;
  taxablePay: Decimal;
  availablePay?: Decimal;
  annualPeriods: number;
  adjustablePeriods: number;
  fixedWithholding: Decimal;
}

interface Plan {
  year: number;
  filingStatus: FilingStatus;
  children: number;
  age65Plus: boolean;
  standardDeduction: boolean;
  itemized: Decimal;
  grossWages: Decimal;
  pretax: Decimal;
  pensionTaxable: Decimal;
  nonTaxable: Decimal;
  fixedPensionWithholding: Decimal;
  currentWithholding?: Decimal;
  targetRefund: Decimal;
  jobs: Job[];
}

// Basic amounts in the itemized deduction section of the W-4 worksheet.
// https://www.irs.gov/pub/irs-prior/fw4--2025.pdf#page=3
// https://www.irs.gov/pub/irs-prior/fw4--2026.pdf#page=4
const w4StandardDeduction: Record<number, Record<FilingStatus, number>> = {
  2025: {
    single: 15000,
    married_filing_separately: 15000,
    married_filing_jointly: 30000,
    head_of_household: 22500,
  },
  2026: {
    single: 16100,
    married_filing_separately: 16100,
    married_filing_jointly: 32200,
    head_of_household: 24150,
  },
};

const ZERO = new Decimal(0);
const cents = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const money = (value: Decimal) => cents(value).toFixed(2);
const sum = <T>(items: readonly T[], value: (item: T) => Decimal) =>
  items.reduce((total, item) => total.plus(value(item)), ZERO);

function count(value: number, max: number, label: string, min = 0): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function targetRefund(value = "0"): Decimal {
  value = value.trim() || "0";
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) {
    throw new Error(
      "Target refund must be a valid amount. Use a negative amount for a balance due.",
    );
  }
  return cents(new Decimal(value));
}

interface ExtraAllocation {
  periods: number;
  capacity: Decimal;
  extra: Decimal;
}

/** Repair a cent residual by changing two forms within their per-check cash limits. */
function adjustPair(left: ExtraAllocation, right: ExtraAllocation, residual: Decimal): boolean {
  const leftCents = left.extra.times(100);
  const rightCents = right.extra.times(100);
  const rightRoom = right.capacity.times(100).minus(rightCents);
  const needed = residual.times(100);
  const min = Decimal.max(
    leftCents.negated(),
    needed.minus(rightRoom.times(right.periods)).div(left.periods).ceil(),
  );
  const max = Decimal.min(
    left.capacity.times(100).minus(leftCents),
    needed.plus(rightCents.times(right.periods)).div(left.periods).floor(),
  );
  if (min.gt(max)) return false;

  // One cycle in either direction covers every attainable remainder, nearest first.
  const nearest = Decimal.max(min, Decimal.min(max, ZERO));
  for (let distance = 0; distance < right.periods; distance += 1) {
    const candidates =
      distance === 0 ? [nearest] : [nearest.minus(distance), nearest.plus(distance)];
    for (const leftChange of candidates) {
      if (leftChange.lt(min) || leftChange.gt(max)) continue;
      const rightChange = needed.minus(leftChange.times(left.periods)).div(right.periods);
      if (!rightChange.isInteger()) continue;
      left.extra = left.extra.plus(leftChange.div(100));
      right.extra = right.extra.plus(rightChange.div(100));
      return true;
    }
  }
  return false;
}

function allocateExtra(allocations: ExtraAllocation[], needed: Decimal): void {
  if (needed.lte(0)) return;
  const exact = allocations.find(
    ({ periods, capacity }) =>
      needed.times(100).mod(periods).isZero() && needed.lte(capacity.times(periods)),
  );
  if (exact) {
    exact.extra = needed.div(exact.periods);
    return;
  }

  let remaining = needed;
  for (const allocation of allocations) {
    allocation.extra = Decimal.min(
      allocation.capacity,
      cents(Decimal.max(0, remaining).div(allocation.periods)),
    );
    remaining = remaining.minus(allocation.extra.times(allocation.periods));
  }
  if (remaining.isZero()) return;
  // shortcut: repairs two-job allocations, extend if an exact result needs changes to more forms.
  for (const [index, left] of allocations.entries()) {
    for (const right of allocations.slice(index + 1)) {
      if (adjustPair(left, right, remaining)) return;
    }
  }
}

function planWithholding(plan: Plan): W4OptimizeResponse {
  const taxes = calculateTaxes({
    filing_status: plan.filingStatus,
    tax_year: plan.year,
    w2_gross_income: plan.grossWages.toString(),
    w2_pretax_deductions: plan.pretax.toString(),
    pension_gross_income: plan.pensionTaxable.toString(),
    non_taxable_income: plan.nonTaxable.toString(),
    num_children: plan.children,
    age_65_plus: plan.age65Plus,
    use_standard_deduction: plan.standardDeduction,
    itemized_deduction_amount: plan.itemized.toString(),
  });

  const liability = cents(new Decimal(taxes.total_tax_liability));
  const target = liability.plus(plan.targetRefund);
  const fixed = plan.fixedPensionWithholding.plus(sum(plan.jobs, (job) => job.fixedWithholding));

  const active = plan.jobs
    .filter((job) => job.adjustablePeriods > 0 && job.taxablePay.gt(0))
    .sort((left, right) =>
      right.taxablePay.times(right.annualPeriods).cmp(left.taxablePay.times(left.annualPeriods)),
    );
  const itemizedExcess = plan.standardDeduction
    ? ZERO
    : Decimal.max(0, plan.itemized.minus(w4StandardDeduction[plan.year][plan.filingStatus]));
  const payroll = active.map((job, index) => {
    const dependents = index === 0 ? new Decimal(taxes.child_tax_credits) : ZERO;
    const options = {
      year: plan.year,
      filingStatus: plan.filingStatus,
      periods: job.annualPeriods,
      taxablePay: job.taxablePay,
      dependents,
      deductions: index === 0 ? itemizedExcess : ZERO,
    };
    const formulaWithholding = withholdingPerPaycheck(options);
    const limit = (job.availablePay ?? job.taxablePay).toDecimalPlaces(2, Decimal.ROUND_DOWN);
    const baseline = Decimal.min(formulaWithholding, limit);
    const allocation = {
      periods: job.adjustablePeriods,
      capacity: limit.minus(baseline),
      extra: ZERO,
    };
    return { job, options, formulaWithholding, baseline, allocation };
  });
  const baseline = fixed.plus(
    sum(payroll, ({ baseline: base, allocation }) => base.times(allocation.periods)),
  );
  const current = plan.currentWithholding ?? baseline;
  allocateExtra(
    payroll.map(({ allocation }) => allocation),
    target.minus(baseline),
  );

  const recommendations = payroll.map<W4Recommendation>(
    ({ job, options, baseline: base, allocation }) => {
      const { extra } = allocation;
      const projected = base.plus(extra);

      return {
        employer_name: job.name,
        filing_status: plan.filingStatus,
        step2_checkbox: false,
        step2_note:
          payroll.length > 1
            ? "The extra withholding below already accounts for the modeled jobs. Keep the modeled settings consistent across these jobs."
            : "",
        step3_amount: money(options.dependents),
        step3_explanation: options.dependents.gt(0)
          ? "Uses the estimated eligible child tax credit. Claim it on one job only and confirm eligibility."
          : "",
        step4a_other_income: "0.00",
        step4a_explanation: "The target already accounts for the modeled other income.",
        step4b_deductions: money(options.deductions),
        step4b_explanation: options.deductions.gt(0)
          ? "Uses the reported allowable Schedule A total above the W-4 worksheet’s basic deduction. Verify the worksheet before filing."
          : "",
        step4c_extra_withholding: money(extra),
        step4c_explanation: "Extra federal withholding per adjustable paycheck.",
        expected_annual_withholding: money(
          job.fixedWithholding.plus(projected.times(job.adjustablePeriods)),
        ),
        expected_paychecks_per_year: job.annualPeriods,
      };
    },
  );

  const projectedTotal = baseline.plus(
    sum(payroll, ({ allocation }) => allocation.extra.times(allocation.periods)),
  );
  const difference = cents(projectedTotal.minus(target));
  const notes = [
    "This estimate applies the listed W-4 settings to federal taxable wages. Actual payroll amounts can differ.",
  ];
  notes.push(
    ...taxes.notes.filter(
      (note) => note.startsWith("Age 65+") || note.startsWith("Child tax credit"),
    ),
  );
  const unknownCash = active.some((job) => job.availablePay === undefined);
  const targetAttainable = !difference.isZero() ? false : unknownCash ? undefined : true;
  if (unknownCash) {
    notes.push(
      "Payroll cash available for federal income tax withholding is unknown. Confirm the projected amounts with payroll before relying on this estimate.",
    );
  }
  if (
    payroll.some(
      ({ job, baseline: base, formulaWithholding }) =>
        job.availablePay !== undefined && base.lt(formulaWithholding),
    )
  ) {
    notes.push("The per-check cash limit is below modeled base withholding for at least one job.");
  }
  if (active.length === 0) {
    notes.push("There are no remaining taxable W-2 paychecks to adjust with Form W-4.");
  }
  if (target.lt(0)) {
    notes.push(
      "This balance-due target would require negative total withholding, which is unavailable.",
    );
  } else if (difference.gt(0) && target.lt(baseline)) {
    notes.push(
      "The modeled base withholding exceeds the target. Step 4(c) can only add withholding. Review your eligible credits and deductions before changing the form.",
    );
  } else if (!difference.isZero()) {
    notes.push(
      "The modeled W-4 settings do not hit the target exactly. Check the projected difference, which can reflect rounding or the amount available to withhold.",
    );
    if (payroll.length > 2) {
      notes.push(
        "The planner checks changes to up to two jobs at a time. A different allocation across more jobs may get closer to the target.",
      );
    }
  }

  return {
    year: plan.year,
    filing_status: plan.filingStatus,
    total_w2_income: money(plan.grossWages),
    total_pension_income: money(plan.pensionTaxable),
    total_va_income: money(plan.nonTaxable),
    total_taxable_income: taxes.adjusted_gross_income,
    estimated_tax_liability: money(liability),
    target_refund: money(plan.targetRefund),
    target_total_withholding: money(target),
    current_total_withholding: money(current),
    current_refund_or_owed: money(current.minus(liability)),
    adjustment_needed: money(target.minus(current)),
    w4_recommendations: recommendations,
    projected_total_withholding: money(projectedTotal),
    withholding_target_difference: money(difference),
    target_attainable: targetAttainable,
    notes,
  };
}

export function optimizeW4(data: W4OptimizeRequest): W4OptimizeResponse {
  const year = withholdingYear(data.year);
  const annualPeriods = count(data.paychecks_per_year, 366, "Paychecks per year", 1);
  const grossWages = withholdingAmount(data.total_annual_w2_income, "Annual federal taxable wages");
  const itemized = withholdingAmount(data.itemized_deductions, "Itemized deductions");

  return planWithholding({
    year,
    filingStatus: data.filing_status,
    children: data.num_children ?? 0,
    age65Plus: data.age_65_plus ?? false,
    standardDeduction: data.use_standard_deduction ?? itemized.isZero(),
    itemized,
    grossWages,
    pretax: ZERO,
    pensionTaxable: withholdingAmount(data.other_annual_income, "Other taxable income"),
    nonTaxable: ZERO,
    fixedPensionWithholding: withholdingAmount(
      data.other_annual_withholding,
      "Expected withholding on other income",
    ),
    targetRefund: targetRefund(data.target_refund),
    jobs: [
      {
        name: "Primary job",
        taxablePay: grossWages.div(annualPeriods),
        availablePay: data.available_pay_per_paycheck?.trim()
          ? withholdingAmount(data.available_pay_per_paycheck, "Available pay per paycheck")
          : undefined,
        annualPeriods,
        adjustablePeriods: annualPeriods,
        fixedWithholding: ZERO,
      },
    ],
  });
}

export function optimizeMidyearW4(
  data: MidYearDBW4OptimizeRequest,
  snapshot: BrowserSnapshot,
): MidYearW4OptimizeResponse {
  const year = withholdingYear(data.tax_year);
  const start = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const asOf = data.as_of_date;
  if (!asOf) throw new Error("Choose an as-of date for the mid-year estimate.");
  dateValue(asOf);
  if (asOf < start || asOf > yearEnd)
    throw new Error("The as-of date must be in the selected tax year.");

  const defaultFrequency = data.w2_pay_frequency ?? snapshot.config.w2_pay_frequency;
  const maxAnnualPeriods = Math.max(
    periodCount(defaultFrequency),
    ...snapshot.employers.map((employer) =>
      periodCount(employer.pay_frequency ?? defaultFrequency),
    ),
  );
  const wagePeriods = count(
    data.remaining_pay_periods,
    maxAnnualPeriods,
    "Remaining wage payments",
  );
  const manualWagePeriods = data.remaining_pay_periods_is_manual ?? true;
  const pensionPeriods = count(
    data.remaining_pension_periods ?? Math.min(12, wagePeriods),
    12,
    "Remaining pension payments",
  );
  const nonTaxablePeriods = count(
    data.remaining_non_taxable_periods ?? Math.min(12, wagePeriods),
    12,
    "Remaining non-taxable payments",
  );
  const inYear = ({ pay_date }: { pay_date: string }) => pay_date >= start && pay_date <= yearEnd;
  const actual = ({ pay_date }: { pay_date: string }) => pay_date <= asOf;
  const scheduled = ({ pay_date }: { pay_date: string }) => pay_date > asOf;
  const assumptions = [
    "Paychecks use each employer's saved pay frequency or the default, recorded pay, and any wage overrides.",
    "Future-dated entries are included once with their recorded withholding. Recommendations apply only to the other modeled paychecks.",
    "Regular checks drive projections. When only combined wage and bonus checks are available, deductions and withholding are estimated in proportion to regular wages.",
    "Pension and non-taxable payments are assumed monthly. Check timing and estimates if income varies.",
  ];
  const overrides = new Map<number, Decimal>();
  for (const override of data.employer_overrides ?? []) {
    if (overrides.has(override.employer_id))
      throw new Error("Only one wage override per employer is allowed.");
    if (!snapshot.employers.some((employer) => employer.id === override.employer_id)) {
      throw new Error("Choose a saved employer for each wage override.");
    }
    overrides.set(
      override.employer_id,
      withholdingAmount(override.expected_remaining_gross_per_paycheck, "Expected wages"),
    );
  }

  const payByEmployer = paychecksByEmployer(snapshot.paychecks.filter(inYear));
  for (const employer of snapshot.employers) {
    if (!payByEmployer.has(employer.id)) payByEmployer.set(employer.id, []);
  }
  if (
    !snapshot.paychecks.some(inYear) &&
    !snapshot.pensions.some(inYear) &&
    overrides.size === 0 &&
    !withholdingAmount(data.expected_remaining_pension_taxable, "Remaining taxable pension").gt(0)
  )
    throw new Error("Add an income record or wage estimate before planning a W-4.");

  let yearWages = ZERO;
  let yearPretax = ZERO;
  let ytdW2Withholding = ZERO;
  let projectedW2Withholding = ZERO;
  const jobs: Job[] = [];
  const employerSummaries: MidYearEmployerSummary[] = [];
  let missingWages = false;
  for (const [id, checks] of payByEmployer) {
    const employer = snapshot.employers.find((entry) => entry.id === id);
    const name = employer?.name ?? `Employer ${id}`;
    const label =
      snapshot.employers.filter((entry) => entry.name === name).length > 1
        ? `${name} (#${id})`
        : name;
    const historical = checks.filter(actual);
    const future = checks.filter(scheduled);
    const recurring = recurringPaycheck(historical);

    const frequency = employer?.pay_frequency ?? defaultFrequency;
    const ceiling = employer?.end_date && employer.end_date < yearEnd ? employer.end_date : yearEnd;
    const calendar = remainingPayments(
      asOf,
      frequency,
      checks,
      ceiling,
      employer?.start_date,
      manualWagePeriods,
    );
    const planned = manualWagePeriods ? Math.min(calendar, wagePeriods) : calendar;
    const hasPayEstimate = recurring !== null || overrides.has(id);
    const adjustable = hasPayEstimate ? planned : 0;
    if (!hasPayEstimate && planned > 0) {
      missingWages = true;
      assumptions.push(`Enter a wage override to project unrecorded paychecks for ${label}.`);
    }

    const pretax = (check: BrowserSnapshot["paychecks"][number]) =>
      new Decimal(check.total_pretax_deductions);
    const withheld = (check: BrowserSnapshot["paychecks"][number]) =>
      new Decimal(check.federal_withholding);

    const ytdGross = sum(historical, paycheckGross);
    const ytdPretax = sum(historical, pretax);
    const ytdWithheld = sum(historical, withheld);
    const recurringGross = overrides.get(id) ?? cents(recurring?.gross ?? ZERO);
    const recurringPretax = Decimal.min(recurringGross, cents(recurring?.deductions ?? ZERO));
    const recurringWithholding = cents(recurring?.withholding ?? ZERO);
    const remainingGross = sum(future, paycheckGross).plus(recurringGross.times(adjustable));
    const fixedWithholding = ytdWithheld.plus(sum(future, withheld));

    yearWages = yearWages.plus(ytdGross).plus(remainingGross);
    yearPretax = yearPretax
      .plus(ytdPretax)
      .plus(sum(future, pretax))
      .plus(recurringPretax.times(adjustable));
    ytdW2Withholding = ytdW2Withholding.plus(ytdWithheld);
    projectedW2Withholding = projectedW2Withholding
      .plus(fixedWithholding)
      .plus(recurringWithholding.times(adjustable));

    jobs.push({
      name: label,
      taxablePay: recurringGross.minus(recurringPretax),
      annualPeriods: periodCount(frequency),
      adjustablePeriods: adjustable,
      fixedWithholding,
    });
    employerSummaries.push({
      employer_id: id,
      employer_name: label,
      paychecks_recorded: historical.length,
      ytd_gross: money(ytdGross),
      ytd_pretax_deductions: money(ytdPretax),
      ytd_federal_withholding: money(ytdWithheld),
      projected_remaining_gross: money(remainingGross),
      projected_annual_gross: money(ytdGross.plus(remainingGross)),
    });
  }

  const pensions = snapshot.pensions.filter(inYear);
  const ytdPensions = pensions.filter(actual);
  const futurePensions = pensions.filter(scheduled);
  const pensionTaxable = (payment: BrowserSnapshot["pensions"][number]) =>
    new Decimal(payment.gross_amount).minus(payment.pretax_deductions);
  const pensionWithholding = (payment: BrowserSnapshot["pensions"][number]) =>
    new Decimal(payment.federal_withholding);
  const ytdPensionTaxable = sum(ytdPensions, pensionTaxable);
  const ytdPensionWithheld = sum(ytdPensions, pensionWithholding);
  const fixedPensionIncome = sum(futurePensions, pensionTaxable);
  const pensionStreams = monthlyStreams(
    pensions,
    asOf,
    (payment) => payment.source_description,
    pensionPeriods,
  );
  const projectedPensionPeriods = Math.max(0, ...pensionStreams.map(({ remaining }) => remaining));
  const remainingForYear = remainingPayments(asOf, "monthly", []);
  const estimatedUnbookedPension = sum(pensionStreams, ({ actuals, recordedMonths, remaining }) =>
    sum(actuals, pensionTaxable).div(Math.max(1, recordedMonths)).times(remaining),
  );
  const pensionOverride = data.expected_remaining_pension_taxable;
  const projectedPensionIncome =
    pensionOverride === undefined
      ? fixedPensionIncome.plus(estimatedUnbookedPension)
      : withholdingAmount(pensionOverride, "Remaining taxable pension");
  if (projectedPensionIncome.lt(fixedPensionIncome)) {
    throw new Error(
      "Remaining pension income cannot be less than the future payments already entered.",
    );
  }
  const unbookedPensionPeriods = pensionStreams.length
    ? projectedPensionPeriods
    : Math.min(pensionPeriods, remainingForYear);
  if (unbookedPensionPeriods === 0 && projectedPensionIncome.gt(fixedPensionIncome)) {
    throw new Error(
      "An additional remaining pension estimate requires an unrecorded payment period.",
    );
  }
  if (pensionPeriods > 0 && !ytdPensions.length && remainingForYear > 0) {
    assumptions.push(
      "Add any expected pension amount and payment records if you receive a pension without recorded payments this year.",
    );
  }
  const estimatedUnbookedWithholding = sum(
    pensionStreams,
    ({ actuals, recordedMonths, remaining }) =>
      cents(sum(actuals, pensionWithholding).div(Math.max(1, recordedMonths))).times(remaining),
  );
  let projectedUnbookedWithholding = estimatedUnbookedWithholding;
  if (pensionOverride !== undefined) {
    const unbookedIncome = projectedPensionIncome.minus(fixedPensionIncome);
    projectedUnbookedWithholding = estimatedUnbookedPension.gt(0)
      ? cents(estimatedUnbookedWithholding.times(unbookedIncome).div(estimatedUnbookedPension))
      : ZERO;
    if (unbookedIncome.gt(0)) {
      assumptions.push(
        estimatedUnbookedPension.gt(0)
          ? "For the pension override, unrecorded withholding uses the modeled share of pension income."
          : "The pension override has no prior taxable payment estimate to project unrecorded withholding.",
      );
    }
  }
  const projectedPensionWithheld = ytdPensionWithheld
    .plus(sum(futurePensions, pensionWithholding))
    .plus(projectedUnbookedWithholding);
  const nonTaxable = snapshot.non_taxable_income.filter(inYear);
  const historicalNonTaxable = nonTaxable.filter(actual);
  const futureNonTaxable = nonTaxable.filter(scheduled);
  const benefitStreams = monthlyStreams(
    nonTaxable,
    asOf,
    (payment) => payment.source_type,
    nonTaxablePeriods,
  );
  const projectedNonTaxablePeriods = Math.max(
    0,
    ...benefitStreams.map(({ remaining }) => remaining),
  );
  const amount = (payment: BrowserSnapshot["non_taxable_income"][number]) =>
    new Decimal(payment.amount);
  const ytdNonTaxable = sum(historicalNonTaxable, amount);
  const projectedNonTaxable = ytdNonTaxable
    .plus(sum(futureNonTaxable, amount))
    .plus(
      sum(benefitStreams, ({ actuals, recordedMonths, remaining }) =>
        sum(actuals, amount).div(Math.max(1, recordedMonths)).times(remaining),
      ),
    );

  const annualPensionTaxable = ytdPensionTaxable.plus(projectedPensionIncome);
  const annualWithholding = projectedW2Withholding.plus(projectedPensionWithheld);
  const result = planWithholding({
    year,
    filingStatus: data.filing_status,
    children: data.num_children ?? snapshot.config.num_children,
    age65Plus: data.age_65_plus ?? snapshot.config.age_65_plus,
    standardDeduction: data.use_standard_deduction ?? snapshot.config.use_standard_deduction,
    itemized: withholdingAmount(
      data.itemized_deductions ?? snapshot.config.itemized_deduction_amount,
      "Itemized deductions",
    ),
    grossWages: yearWages,
    pretax: yearPretax,
    pensionTaxable: annualPensionTaxable,
    nonTaxable: projectedNonTaxable,
    fixedPensionWithholding: projectedPensionWithheld,
    currentWithholding: annualWithholding,
    targetRefund: targetRefund(data.target_refund),
    jobs,
  });

  const maxAdjustablePeriods = Math.max(0, ...jobs.map((job) => job.adjustablePeriods));
  return {
    ...result,
    target_attainable: missingWages ? false : result.target_attainable,
    notes: missingWages
      ? [
          ...result.notes,
          "This is a partial estimate. Add the missing wage estimates before using these W-4 settings.",
        ]
      : result.notes,
    ytd_summary: {
      tax_year: year,
      as_of_date: asOf,
      remaining_pay_periods: maxAdjustablePeriods,
      remaining_w2_pay_periods: maxAdjustablePeriods,
      remaining_pension_periods: projectedPensionPeriods,
      remaining_non_taxable_periods: projectedNonTaxablePeriods,
      employers: employerSummaries,
      ytd_pension_taxable: money(ytdPensionTaxable),
      ytd_pension_federal_withholding: money(ytdPensionWithheld),
      ytd_non_taxable_income: money(ytdNonTaxable),
      ytd_total_federal_withholding: money(ytdW2Withholding.plus(ytdPensionWithheld)),
    },
    projection_summary: {
      projected_remaining_pension_taxable: money(projectedPensionIncome),
      projected_full_year_pension_taxable: money(annualPensionTaxable),
      projected_full_year_non_taxable_income: money(projectedNonTaxable),
      projected_remaining_w2_withholding: money(projectedW2Withholding.minus(ytdW2Withholding)),
      projected_remaining_pension_withholding: money(
        projectedPensionWithheld.minus(ytdPensionWithheld),
      ),
      projected_annual_w2_withholding: money(projectedW2Withholding),
      projected_annual_pension_withholding: money(projectedPensionWithheld),
      projected_annual_total_withholding: money(annualWithholding),
    },
    assumptions,
  };
}
