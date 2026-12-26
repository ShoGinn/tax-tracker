import type {
  MidYearPeriodSuggestionRequest,
  MidYearPeriodSuggestionResponse,
  W2PayFrequency,
} from "../api/types";
import type { BrowserSnapshot } from "../storage/browserStore";
import { taxTables } from "./tax";

const daysInMilliseconds = 86_400_000;
const periods = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 };

export function periodCount(frequency: W2PayFrequency): number {
  const count = periods[frequency];
  if (!Number.isInteger(count)) throw new Error("Select a supported pay frequency.");
  return count;
}

export function dateValue(date: string): Date {
  const value = new Date(`${date}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(value.getTime()) ||
    value.toISOString().slice(0, 10) !== date
  ) {
    throw new Error("Enter a valid date in YYYY-MM-DD format.");
  }
  return value;
}

type PaymentDate = { pay_date: string };

type ScheduledPayment = PaymentDate & { gross_wages?: string; bonus?: string };

export function isRegularPayment(record: ScheduledPayment): boolean {
  return !(
    record.gross_wages !== undefined &&
    Number(record.gross_wages) === 0 &&
    Number(record.bonus) > 0
  );
}

export function monthlyStreams<T extends PaymentDate>(
  records: T[],
  asOfDate: string,
  source: (record: T) => string | null,
  limit = 12,
) {
  const streams = new Map<string, T[]>();
  for (const record of records) {
    const label = source(record) ?? "";
    const payments = streams.get(label);
    if (payments) payments.push(record);
    else streams.set(label, [record]);
  }
  return [...streams.values()].map((payments) => {
    const actuals = payments.filter(({ pay_date }) => pay_date <= asOfDate);
    return {
      payments,
      actuals,
      recordedMonths: new Set(actuals.map(({ pay_date }) => pay_date.slice(0, 7))).size,
      remaining: Math.min(limit, remainingPayments(asOfDate, "monthly", payments)),
    };
  });
}

export function paychecksByEmployer(
  paychecks: BrowserSnapshot["paychecks"],
): Map<number, BrowserSnapshot["paychecks"]> {
  const result = new Map<number, BrowserSnapshot["paychecks"]>();
  for (const record of paychecks) {
    const employerPaychecks = result.get(record.employer_id);
    if (employerPaychecks) employerPaychecks.push(record);
    else result.set(record.employer_id, [record]);
  }
  return result;
}

function monthWindow(date: Date, frequency: W2PayFrequency): string {
  const month = date.toISOString().slice(0, 7);
  if (frequency === "monthly") return month;
  return `${month}-${date.getUTCDate() <= 15 ? "first" : "second"}`;
}

/** Estimate future unrecorded payments using the configured calendar or the last actual payday. */
export function remainingPayments(
  asOfDate: string,
  frequency: W2PayFrequency,
  records: ScheduledPayment[],
  throughDate = `${asOfDate.slice(0, 4)}-12-31`,
  startDate?: string,
  useOpenWindows = false,
): number {
  periodCount(frequency);
  const asOf = dateValue(asOfDate);
  const end = dateValue(throughDate);
  if (end <= asOf) return 0;
  const yearStart = `${asOfDate.slice(0, 4)}-01-01`;
  const start = startDate && startDate > yearStart ? startDate : yearStart;
  if (start > throughDate) return 0;
  const firstEligibleDate = dateValue(start);
  const after = Math.max(asOf.getTime(), firstEligibleDate.getTime() - daysInMilliseconds);
  const relevant = records
    .filter(
      (record) =>
        record.pay_date >= start && record.pay_date <= throughDate && isRegularPayment(record),
    )
    .map(({ pay_date }) => dateValue(pay_date));

  if (frequency === "weekly" || frequency === "biweekly") {
    const step = (frequency === "weekly" ? 7 : 14) * daysInMilliseconds;
    const latest = relevant
      .filter((date) => date <= asOf)
      .reduce((max, date) => Math.max(max, date.getTime()), Number.NEGATIVE_INFINITY);
    const actualPaydayKnown = Number.isFinite(latest);
    const slots =
      actualPaydayKnown && !useOpenWindows
        ? Math.floor((end.getTime() - latest) / step) - Math.floor((after - latest) / step)
        : Math.ceil((end.getTime() - after) / step);
    const recordedFutureDates = new Set(
      relevant.filter((date) => date > asOf).map((date) => date.getTime()),
    );
    return Math.max(0, slots - recordedFutureDates.size);
  }

  const paidWindows = new Set(relevant.map((date) => monthWindow(date, frequency)));
  let monthlyPayday: number | undefined;
  if (
    frequency === "monthly" &&
    !useOpenWindows &&
    records.some((row) => row.gross_wages !== undefined)
  ) {
    const observed = relevant
      .filter((date) => date <= asOf)
      .sort((a, b) => b.getTime() - a.getTime());
    const [latest, previous] = observed;
    if (
      latest &&
      previous &&
      latest.getUTCMonth() !== previous.getUTCMonth() &&
      latest.getUTCDate() === previous.getUTCDate()
    ) {
      monthlyPayday = latest.getUTCDate();
    }
  }
  let remaining = 0;
  for (let month = asOf.getUTCMonth(); month <= end.getUTCMonth(); month += 1) {
    const year = asOf.getUTCFullYear();
    const monthEnd = new Date(Date.UTC(year, month + 1, 0));
    const middle = new Date(Date.UTC(year, month, 15));
    const windows =
      frequency === "semimonthly"
        ? ([
            [1, middle],
            [16, monthEnd],
          ] as const)
        : ([[1, monthEnd]] as const);
    remaining += windows.filter(([firstDay, lastDate]) => {
      const payday = monthlyPayday
        ? new Date(Date.UTC(year, month, Math.min(monthlyPayday, lastDate.getUTCDate())))
        : lastDate;
      const earliest = useOpenWindows ? new Date(Date.UTC(year, month, firstDay)) : payday;
      const latest = useOpenWindows ? lastDate : payday;
      return (
        latest.getTime() > after &&
        earliest <= end &&
        !paidWindows.has(monthWindow(lastDate, frequency))
      );
    }).length;
  }
  return remaining;
}

export function suggestMidyearPeriods(
  data: MidYearPeriodSuggestionRequest,
  snapshot: BrowserSnapshot,
  asOfDate: string,
): MidYearPeriodSuggestionResponse {
  taxTables(data.tax_year);
  const asOf = data.as_of_date ?? asOfDate;
  dateValue(asOf);
  if (!asOf.startsWith(`${data.tax_year}-`)) {
    throw new Error("The as-of date must be in the selected tax year.");
  }
  const employmentRecords = paychecksByEmployer(
    snapshot.paychecks.filter(({ pay_date }) => pay_date.startsWith(`${data.tax_year}-`)),
  );
  const endOfYear = `${data.tax_year}-12-31`;
  const employerPeriods = snapshot.employers.map((employer) =>
    remainingPayments(
      asOf,
      employer.pay_frequency ?? data.w2_pay_frequency,
      employmentRecords.get(employer.id) ?? [],
      employer.end_date && employer.end_date < endOfYear ? employer.end_date : endOfYear,
      employer.start_date,
    ),
  );
  const maximumMonthlyPeriods = (streams: { remaining: number }[]) =>
    streams.length
      ? Math.max(...streams.map(({ remaining }) => remaining))
      : remainingPayments(asOf, "monthly", []);
  const currentMonthHasEntry = (records: PaymentDate[]) =>
    records.some(({ pay_date }) => pay_date.startsWith(asOf.slice(0, 7)) && pay_date <= asOf);

  return {
    tax_year: data.tax_year,
    as_of_date: asOf,
    w2_pay_frequency: data.w2_pay_frequency,
    remaining_pay_periods:
      employerPeriods.length > 0
        ? Math.max(...employerPeriods)
        : remainingPayments(asOf, data.w2_pay_frequency, []),
    remaining_pension_periods: maximumMonthlyPeriods(
      monthlyStreams(snapshot.pensions, asOf, (payment) => payment.source_description),
    ),
    remaining_non_taxable_periods: maximumMonthlyPeriods(
      monthlyStreams(snapshot.non_taxable_income, asOf, (payment) => payment.source_type),
    ),
    monthly_baseline_periods: remainingPayments(asOf, "monthly", []),
    current_month_has_pension_entry: currentMonthHasEntry(snapshot.pensions),
    current_month_has_non_taxable_entry: currentMonthHasEntry(snapshot.non_taxable_income),
    notes: [
      "Each employer uses its saved pay frequency or the default. Monthly wages use a consistent recent payday when available and otherwise use month end.",
      "Review the suggested number of paychecks against payroll before applying a W-4 recommendation.",
    ],
  };
}
