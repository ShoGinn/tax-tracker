import { FILING_STATUSES } from "../constants";
import type { AppConfigResponse } from "../api/types";

export const PRETAX_FIELDS = [
  "deduction_401k",
  "deduction_403b",
  "deduction_health_insurance",
  "deduction_dental_insurance",
  "deduction_vision_insurance",
  "deduction_hsa",
  "deduction_fsa",
  "deduction_dependent_care_fsa",
  "deduction_commuter",
  "deduction_other_pretax",
] as const;

export const POSTTAX_FIELDS = [
  "deduction_roth_401k",
  "deduction_roth_403b",
  "deduction_other_posttax",
] as const;

export const PAYROLL_TAX_FIELDS = ["federal_withholding", "social_security", "medicare"] as const;

export const PAYCHECK_AMOUNTS = [
  "bonus",
  ...PRETAX_FIELDS,
  ...POSTTAX_FIELDS,
  ...PAYROLL_TAX_FIELDS,
] as const;

export const PENSION_AMOUNTS = [
  "pretax_deductions",
  "posttax_deductions",
  "federal_withholding",
] as const;

const configuredFrequencies = ["weekly", "biweekly", "semimonthly", "monthly"] as const;

export const objectRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }
  return value as Record<string, unknown>;
};

const textField = (value: unknown, field: string): string => {
  if (typeof value !== "string") throw new Error(`Invalid ${field}: expected text.`);
  return value.trim();
};

const optionalText = (value: unknown, field: string): string | null =>
  value == null ? null : textField(value, field) || null;

export const recordId = (value: unknown, field = "record ID"): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid ${field}: expected a positive whole number.`);
  }
  return value;
};

export const calendarDate = (value: unknown, field: string): string => {
  const date = textField(value, field);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000")) {
    throw new Error(`Invalid date for ${field}: use YYYY-MM-DD.`);
  }
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`Invalid date for ${field}.`);
  }
  return date;
};

export const timestamp = (value: unknown, field: string): string => {
  const text = textField(value, field);
  const parsed = new Date(text);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== text) {
    throw new Error(`Invalid ${field}: expected a timestamp in UTC.`);
  }
  return text;
};

const amount = (value: unknown, field: string): string => {
  const text = textField(value, field);
  const match = /^\+?(\d*)(?:\.(\d*))?$/.exec(text);
  if (!match || (!match[1] && !match[2])) {
    throw new Error(`Invalid amount for ${field}: enter a non-negative amount.`);
  }
  const whole = match[1].replace(/^0+/, "") || "0";
  const fraction = match[2] ?? "";
  if (whole.length > 13 || /[1-9]/.test(fraction.slice(2))) {
    throw new Error(
      `Invalid amount for ${field}: use up to 13 whole digits and two decimal places.`,
    );
  }
  return fraction ? `${whole}.${fraction.slice(0, 2)}` : whole;
};

export function cents(value: string): bigint {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

export function fromCents(value: bigint): string {
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

const optionalAmount = (value: unknown, field: string): string =>
  value === undefined || (typeof value === "string" && !value.trim()) ? "0" : amount(value, field);

function optionalAmounts<Field extends string>(
  record: Record<string, unknown>,
  fields: readonly Field[],
) {
  return Object.fromEntries(
    fields.map((field) => [field, optionalAmount(record[field], field)]),
  ) as Record<Field, string>;
}

export const totalCents = <Field extends string>(
  record: Record<Field, string | undefined>,
  fields: readonly Field[],
) => fields.reduce((sum, field) => sum + cents(record[field] ?? "0"), 0n);

export function employerFields(value: unknown) {
  const record = objectRecord(value, "employer");
  const name = textField(record.name, "employer name");
  if (!name) throw new Error("Employer name is required.");
  const start_date = calendarDate(record.start_date, "employer start date");
  const endDate = optionalText(record.end_date, "employer end date");
  const end_date = endDate ? calendarDate(endDate, "employer end date") : null;
  if (end_date && end_date < start_date)
    throw new Error("Employer end date precedes the start date.");
  const frequency = configuredFrequencies.find((option) => option === record.pay_frequency);
  if (record.pay_frequency != null && !frequency) {
    throw new Error("Select a supported employer pay frequency.");
  }
  return {
    name,
    ein: optionalText(record.ein, "employer identification number"),
    start_date,
    ...(record.start_date_inferred === true ? { start_date_inferred: true as const } : {}),
    end_date,
    ...(frequency ? { pay_frequency: frequency } : {}),
    notes: optionalText(record.notes, "notes"),
  };
}

export function paycheckFields(value: unknown) {
  const record = objectRecord(value, "paycheck");
  return { employer_id: recordId(record.employer_id, "employer ID"), ...paycheckDetails(record) };
}

export function paycheckDetails(record: Record<string, unknown>) {
  const fields = {
    pay_date: calendarDate(record.pay_date, "pay date"),
    gross_wages: amount(record.gross_wages, "gross wages"),
    ...optionalAmounts(record, PAYCHECK_AMOUNTS),
    notes: optionalText(record.notes, "notes"),
  };
  if (totalCents(fields, PRETAX_FIELDS) > cents(fields.gross_wages) + cents(fields.bonus)) {
    throw new Error("Paycheck pre-tax deductions exceed gross wages and bonus.");
  }
  return fields;
}

export function pensionFields(value: unknown) {
  const record = objectRecord(value, "pension payment");
  const fields = {
    pay_date: calendarDate(record.pay_date, "pay date"),
    gross_amount: amount(record.gross_amount, "gross amount"),
    ...optionalAmounts(record, PENSION_AMOUNTS),
    source_description: optionalText(record.source_description, "source description"),
    notes: optionalText(record.notes, "notes"),
  };
  if (cents(fields.pretax_deductions) > cents(fields.gross_amount)) {
    throw new Error("Pension pre-tax deductions exceed the gross amount.");
  }
  return fields;
}

export function nonTaxableFields(value: unknown) {
  const record = objectRecord(value, "non-taxable payment");
  return {
    pay_date: calendarDate(record.pay_date, "pay date"),
    amount: amount(record.amount, "amount"),
    source_type: optionalText(record.source_type, "source type"),
    notes: optionalText(record.notes, "notes"),
  };
}

export function configFields(value: unknown): AppConfigResponse {
  const record = objectRecord(value, "settings");
  const filing = FILING_STATUSES.find(({ value }) => value === record.filing_status);
  const frequency = configuredFrequencies.find((option) => option === record.w2_pay_frequency);
  if (!filing) throw new Error("Invalid filing status.");
  if (!frequency) throw new Error("Invalid W-2 pay frequency.");
  if (
    typeof record.num_children !== "number" ||
    !Number.isSafeInteger(record.num_children) ||
    record.num_children < 0
  ) {
    throw new Error("Invalid number of children: expected a non-negative whole number.");
  }
  if (
    typeof record.use_standard_deduction !== "boolean" ||
    typeof record.age_65_plus !== "boolean"
  ) {
    throw new Error("Invalid deduction or age setting.");
  }
  return {
    filing_status: filing.value,
    num_children: record.num_children,
    use_standard_deduction: record.use_standard_deduction,
    itemized_deduction_amount: optionalAmount(
      record.itemized_deduction_amount,
      "itemized deduction",
    ),
    age_65_plus: record.age_65_plus,
    w2_pay_frequency: frequency,
  };
}
