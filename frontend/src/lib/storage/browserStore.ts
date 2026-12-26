import Decimal from "decimal.js";
import Dexie, { type EntityTable } from "dexie";

import type {
  AppConfigResponse,
  AppConfigUpdate,
  CsvImportResult,
  CsvImportType,
  DeleteResponse,
  EmployerCreate,
  EmployerResponse,
  EmployerUpdate,
  NonTaxableIncomeCreate,
  NonTaxableIncomeResponse,
  NonTaxableIncomeUpdate,
  PaycheckCreate,
  PaycheckResponse,
  PaycheckUpdate,
  Retirement1099RCreate,
  Retirement1099RResponse,
  Retirement1099RUpdate,
} from "../api/types";
import { csvRecord, importRows } from "./csv";
import {
  cents,
  configFields,
  employerFields,
  fromCents,
  nonTaxableFields,
  objectRecord,
  PAYCHECK_AMOUNTS,
  PAYROLL_TAX_FIELDS,
  paycheckDetails,
  paycheckFields,
  PENSION_AMOUNTS,
  pensionFields,
  POSTTAX_FIELDS,
  PRETAX_FIELDS,
  recordId,
  timestamp,
  totalCents,
} from "./recordValidation";

const BACKUP_FORMAT = "tax-tracker-local-backup";
const BACKUP_VERSION = 2;
// Explicit keys advance IndexedDB's key generator. Reserve space for new records.
const MAX_RESTORED_ID = Number.MAX_SAFE_INTEGER - 1_000_000;

type StoredPaycheck = ReturnType<typeof paycheckFields> & { id: number };
type StoredPension = ReturnType<typeof pensionFields> & {
  id: number;
  created_at: string;
  updated_at: string;
};
type StoredNonTaxable = NonTaxableIncomeResponse;
type StoredConfig = AppConfigResponse & { id: "app" };

class TaxTrackerDatabase extends Dexie {
  employers!: EntityTable<EmployerResponse, "id">;
  paychecks!: EntityTable<StoredPaycheck, "id">;
  pensions!: EntityTable<StoredPension, "id">;
  nonTaxable!: EntityTable<StoredNonTaxable, "id">;
  config!: EntityTable<StoredConfig, "id">;

  constructor() {
    super("tax-tracker-local");
    this.version(1).stores({
      employers: "++id, name",
      paychecks: "++id, employer_id, pay_date, [employer_id+pay_date]",
      pensions: "++id, pay_date",
      nonTaxable: "++id, pay_date",
      config: "id",
    });
  }
}

const db = new TaxTrackerDatabase();
export { db as taxTrackerDatabase };

const defaultConfig: AppConfigResponse = {
  filing_status: "married_filing_jointly",
  num_children: 0,
  use_standard_deduction: true,
  itemized_deduction_amount: "0",
  age_65_plus: false,
  w2_pay_frequency: "biweekly",
};

export interface BrowserSnapshot {
  employers: EmployerResponse[];
  paychecks: PaycheckResponse[];
  pensions: Retirement1099RResponse[];
  non_taxable_income: NonTaxableIncomeResponse[];
  config: AppConfigResponse;
}

export interface BrowserBackup {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exported_at: string;
  employers: EmployerResponse[];
  paychecks: StoredPaycheck[];
  pensions: StoredPension[];
  non_taxable_income: StoredNonTaxable[];
  config: AppConfigResponse;
}

const withId = <Fields>(id: number, fields: Fields): Fields & { id: number } => ({ ...fields, id });
const deleted = (): DeleteResponse => ({ message: "Deleted" });

const byYear = <Record extends { pay_date: string }>(records: Record[], year?: number): Record[] =>
  records
    .filter(({ pay_date }) => year === undefined || Number(pay_date.slice(0, 4)) === year)
    .sort((left, right) => right.pay_date.localeCompare(left.pay_date));

const requireEmployer = async (id: number): Promise<EmployerResponse> => {
  const employer = await db.employers.get(id);
  if (!employer) throw new Error("Employer not found.");
  return employer;
};

const enrichPaycheck = (record: StoredPaycheck, employer: EmployerResponse): PaycheckResponse => {
  const gross = cents(record.gross_wages) + cents(record.bonus);
  const pretax = totalCents(record, PRETAX_FIELDS);
  const posttax = totalCents(record, POSTTAX_FIELDS);
  const taxes = totalCents(record, PAYROLL_TAX_FIELDS);
  return {
    ...record,
    employer,
    total_pretax_deductions: fromCents(pretax),
    total_posttax_deductions: fromCents(posttax),
    total_taxes_withheld: fromCents(taxes),
    taxable_wages: fromCents(gross - pretax),
    net_pay: fromCents(gross - pretax - posttax - taxes),
  };
};

const enrichPension = (record: StoredPension): Retirement1099RResponse => {
  const taxable = cents(record.gross_amount) - cents(record.pretax_deductions);
  return {
    ...record,
    taxable_amount: fromCents(taxable),
    net_amount: fromCents(
      taxable - cents(record.posttax_deductions) - cents(record.federal_withholding),
    ),
  };
};

function validatedRows<Fields>(
  value: unknown,
  label: string,
  fields: (record: Record<string, unknown>) => Fields,
) {
  if (!Array.isArray(value)) throw new Error(`Invalid backup ${label}: expected an array.`);
  const ids = new Set<number>();
  return value.map((item, index) => {
    try {
      const record = objectRecord(item, label);
      const id = recordId(record.id);
      if (id > MAX_RESTORED_ID) {
        throw new Error("Record ID is too large to restore safely.");
      }
      if (ids.has(id)) throw new Error("Duplicate record ID.");
      ids.add(id);
      return withId(id, fields(record));
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Invalid record.";
      throw new Error(`Invalid backup ${label}, row ${index + 1}. ${detail}`, { cause: error });
    }
  });
}

// Exports always include each normalized amount, even when it is zero.
function requireBackupAmounts(
  record: Record<string, unknown>,
  fields: readonly string[],
  allowBlank = false,
) {
  for (const field of fields) {
    const value = record[field];
    if (typeof value !== "string" || (!allowBlank && !value.trim())) {
      throw new Error(`Backup amount ${field} is missing or invalid.`);
    }
  }
}

function roundLegacyAmounts(record: Record<string, unknown>, fields: readonly string[]) {
  const normalized = { ...record };
  for (const field of fields) {
    const value = record[field];
    // The old browser stored CSV decimals verbatim. Round only non-negative decimals.
    if (typeof value === "string" && /^\+?\d*\.\d{3,}$/.test(value.trim())) {
      normalized[field] = new Decimal(value.trim()).toFixed(2, Decimal.ROUND_HALF_UP);
    }
  }
  return normalized;
}

function roundLegacyPaycheck(record: Record<string, unknown>, fields: readonly string[]) {
  const rounded = roundLegacyAmounts(record, fields);
  const grossFields = ["gross_wages", "bonus"];
  const amount = (value: unknown) => {
    const text = typeof value === "string" ? value.trim() : value;
    if (text === undefined || text === "") return new Decimal(0);
    return typeof text === "string" && /^\+?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)
      ? new Decimal(text)
      : new Decimal(NaN);
  };
  const gross = Decimal.sum(...grossFields.map((field) => amount(record[field])));
  const deductions = PRETAX_FIELDS.map((field) => {
    const original = amount(record[field]);
    return { field, original, rounded: amount(rounded[field]) };
  });
  if (Decimal.sum(...deductions.map(({ original }) => original)).gt(gross)) {
    throw new Error("Paycheck pre-tax deductions exceed gross wages and bonus.");
  }
  let overage = Decimal.sum(...deductions.map(({ rounded }) => rounded)).minus(
    Decimal.sum(...grossFields.map((field) => amount(rounded[field]))),
  );
  if (!overage.gt(0)) return rounded;

  // Preserve valid paychecks by undoing the largest upward deduction roundings first.
  const roundedUp = deductions
    .map((entry) => ({ ...entry, increase: entry.rounded.minus(entry.original) }))
    .filter(({ increase }) => increase.gt(0))
    .sort((left, right) => right.increase.cmp(left.increase));
  for (const { field, rounded: value } of roundedUp) {
    rounded[field] = value.minus("0.01").toFixed(2);
    overage = overage.minus("0.01");
    if (!overage.gt(0)) break;
  }
  return rounded;
}

function validatedBackup(input: unknown): BrowserBackup {
  const backup = objectRecord(input, "backup");
  const legacy = backup.format === "tax-tracker-browser-backup" && backup.version === 1;
  const local =
    backup.format === BACKUP_FORMAT && (backup.version === 1 || backup.version === BACKUP_VERSION);
  if (!legacy && !local) {
    throw new Error("Unsupported Tax Tracker backup.");
  }
  const employers = validatedRows(backup.employers, "employers", employerFields);
  // Legacy exports can omit deductions. paycheckFields defaults them and drops derived values.
  const paycheckAmounts = ["gross_wages", ...PAYCHECK_AMOUNTS];
  const paychecks = validatedRows(backup.paychecks, "paychecks", (record) => {
    requireBackupAmounts(
      record,
      legacy ? ["gross_wages", "bonus", ...PAYROLL_TAX_FIELDS] : paycheckAmounts,
    );
    return paycheckFields(legacy ? roundLegacyPaycheck(record, paycheckAmounts) : record);
  });
  const employerIds = new Set(employers.map(({ id }) => id));
  if (paychecks.some((row) => !employerIds.has(row.employer_id))) {
    throw new Error("The backup has a paycheck that references a missing employer.");
  }
  const config = objectRecord(backup.config, "settings");
  const settingsAmounts = ["itemized_deduction_amount"];
  requireBackupAmounts(config, settingsAmounts, legacy);
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported_at: timestamp(backup.exported_at, "backup export date"),
    employers,
    paychecks,
    pensions: validatedRows(backup.pensions, "pensions", (record) => {
      const amounts = ["gross_amount", ...PENSION_AMOUNTS];
      requireBackupAmounts(record, amounts);
      const created_at = timestamp(record.created_at, "pension creation date");
      const updated_at = timestamp(record.updated_at, "pension update date");
      return {
        ...pensionFields(legacy ? roundLegacyAmounts(record, amounts) : record),
        created_at,
        updated_at,
      };
    }),
    non_taxable_income: validatedRows(backup.non_taxable_income, "non-taxable income", (record) =>
      nonTaxableFields(legacy ? roundLegacyAmounts(record, ["amount"]) : record),
    ),
    config: configFields(legacy ? roundLegacyAmounts(config, settingsAmounts) : config),
  };
}

async function restoreValidatedBackup(backup: BrowserBackup): Promise<void> {
  await db.transaction("rw", db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
    await Promise.all([
      db.employers.bulkAdd(backup.employers),
      db.paychecks.bulkAdd(backup.paychecks),
      db.pensions.bulkAdd(backup.pensions),
      db.nonTaxable.bulkAdd(backup.non_taxable_income),
      db.config.put({ ...backup.config, id: "app" }),
    ]);
  });
}

const sameAmounts = <Field extends string>(
  left: Record<Field, string>,
  right: Record<Field, string>,
  fields: readonly Field[],
) => fields.every((field) => cents(left[field]) === cents(right[field]));

async function findCsvEmployer(
  data: Record<string, string>,
): Promise<EmployerResponse | undefined> {
  if (data.employer_id) {
    if (!/^\d+$/.test(data.employer_id)) throw new Error("Invalid employer ID.");
    const employer = await requireEmployer(recordId(Number(data.employer_id), "employer ID"));
    if (data.employer_name && employer.name.toLowerCase() !== data.employer_name.toLowerCase()) {
      throw new Error("The employer ID and name refer to different employers.");
    }
    return employer;
  }
  const name = data.employer_name;
  if (!name) throw new Error("An employer name or ID is required.");
  const matches = await db.employers.where("name").equalsIgnoreCase(name).limit(2).toArray();
  if (matches.length > 1)
    throw new Error("Multiple employers have this name. Use the employer ID.");
  return matches[0];
}

function pensionWithTimestamp(data: Retirement1099RCreate | Record<string, string>) {
  const now = new Date().toISOString();
  return { ...pensionFields(data), created_at: now, updated_at: now };
}

// Check each row before any writes so a rejected row cannot leave an employer behind.
async function prepareCsvWrite(type: CsvImportType, data: Record<string, string>) {
  if (type === "paychecks") {
    const paycheck = paycheckDetails(data);
    const employer = await findCsvEmployer(data);
    if (employer) {
      const duplicate = await db.paychecks
        .where("[employer_id+pay_date]")
        .equals([employer.id, paycheck.pay_date])
        .filter(
          (record) =>
            record.notes === paycheck.notes &&
            sameAmounts(record, paycheck, ["gross_wages", ...PAYCHECK_AMOUNTS]),
        )
        .first();
      if (duplicate) throw new Error("Duplicate paycheck skipped.");
    }
    return async () => {
      const employerId =
        employer?.id ??
        (await db.employers.add(
          employerFields({
            name: data.employer_name,
            start_date: paycheck.pay_date,
            start_date_inferred: true,
          }),
        ));
      if (employer?.start_date_inferred && paycheck.pay_date < employer.start_date) {
        await db.employers.update(employerId, { start_date: paycheck.pay_date });
      }
      await db.paychecks.add({ ...paycheck, employer_id: employerId });
    };
  }
  if (type === "pensions") {
    const pension = pensionWithTimestamp(data);
    const duplicate = await db.pensions
      .where("pay_date")
      .equals(pension.pay_date)
      .filter(
        (record) =>
          record.source_description === pension.source_description &&
          record.notes === pension.notes &&
          sameAmounts(record, pension, ["gross_amount", ...PENSION_AMOUNTS]),
      )
      .first();
    if (duplicate) throw new Error("Duplicate pension payment skipped.");
    return () => db.pensions.add(pension);
  }
  const payment = nonTaxableFields(data);
  const duplicate = await db.nonTaxable
    .where("pay_date")
    .equals(payment.pay_date)
    .filter(
      (record) =>
        record.source_type === payment.source_type &&
        record.notes === payment.notes &&
        sameAmounts(record, payment, ["amount"]),
    )
    .first();
  if (duplicate) throw new Error("Duplicate non-taxable payment skipped.");
  return () => db.nonTaxable.add(payment);
}

export const browserStore = {
  listEmployers: () => db.employers.toArray(),

  async createEmployer(data: EmployerCreate): Promise<EmployerResponse> {
    const value = employerFields(data);
    return withId(await db.employers.add(value), value);
  },

  async updateEmployer(id: number, data: EmployerUpdate): Promise<EmployerResponse> {
    return db.transaction("rw", db.employers, async () => {
      const existing = await requireEmployer(id);
      const updated = withId(
        id,
        employerFields({
          ...existing,
          ...data,
          start_date_inferred:
            data.start_date === undefined ? existing.start_date_inferred : undefined,
        }),
      );
      await db.employers.put(updated);
      return updated;
    });
  },

  async deleteEmployer(id: number): Promise<DeleteResponse> {
    await db.transaction("rw", db.employers, db.paychecks, async () => {
      await db.paychecks.where("employer_id").equals(id).delete();
      await db.employers.delete(id);
    });
    return deleted();
  },

  async listPaychecks(year?: number): Promise<PaycheckResponse[]> {
    return db.transaction("r", db.employers, db.paychecks, async () => {
      const [records, employers] = await Promise.all([
        db.paychecks.toArray(),
        db.employers.toArray(),
      ]);
      const employerById = new Map(employers.map((employer) => [employer.id, employer]));
      return byYear(records, year).map((record) => {
        const employer = employerById.get(record.employer_id);
        if (!employer) throw new Error("A paycheck references a missing employer.");
        return enrichPaycheck(record, employer);
      });
    });
  },

  async createPaycheck(data: PaycheckCreate): Promise<PaycheckResponse> {
    const value = paycheckFields(data);
    return db.transaction("rw", db.employers, db.paychecks, async () => {
      const employer = await requireEmployer(value.employer_id);
      return enrichPaycheck(withId(await db.paychecks.add(value), value), employer);
    });
  },

  async updatePaycheck(id: number, data: PaycheckUpdate): Promise<PaycheckResponse> {
    return db.transaction("rw", db.employers, db.paychecks, async () => {
      const existing = await db.paychecks.get(id);
      if (!existing) throw new Error("Paycheck not found.");
      const updated = withId(
        id,
        paycheckFields({ ...existing, ...data, employer_id: existing.employer_id }),
      );
      const employer = await requireEmployer(updated.employer_id);
      await db.paychecks.put(updated);
      return enrichPaycheck(updated, employer);
    });
  },

  async deletePaycheck(id: number): Promise<DeleteResponse> {
    await db.paychecks.delete(id);
    return deleted();
  },

  async listPensions(year?: number): Promise<Retirement1099RResponse[]> {
    return byYear(await db.pensions.toArray(), year).map(enrichPension);
  },

  async createPension(data: Retirement1099RCreate): Promise<Retirement1099RResponse> {
    const value = pensionWithTimestamp(data);
    return enrichPension(withId(await db.pensions.add(value), value));
  },

  async updatePension(id: number, data: Retirement1099RUpdate): Promise<Retirement1099RResponse> {
    return db.transaction("rw", db.pensions, async () => {
      const existing = await db.pensions.get(id);
      if (!existing) throw new Error("Pension payment not found.");
      const updated = withId(id, {
        ...pensionFields({ ...existing, ...data }),
        created_at: existing.created_at,
        updated_at: new Date().toISOString(),
      });
      await db.pensions.put(updated);
      return enrichPension(updated);
    });
  },

  async deletePension(id: number): Promise<DeleteResponse> {
    await db.pensions.delete(id);
    return deleted();
  },

  async listNonTaxableIncome(year?: number): Promise<NonTaxableIncomeResponse[]> {
    return byYear(await db.nonTaxable.toArray(), year);
  },

  async createNonTaxableIncome(data: NonTaxableIncomeCreate): Promise<NonTaxableIncomeResponse> {
    const value = nonTaxableFields(data);
    return withId(await db.nonTaxable.add(value), value);
  },

  async updateNonTaxableIncome(
    id: number,
    data: NonTaxableIncomeUpdate,
  ): Promise<NonTaxableIncomeResponse> {
    return db.transaction("rw", db.nonTaxable, async () => {
      const existing = await db.nonTaxable.get(id);
      if (!existing) throw new Error("Non-taxable payment not found.");
      const updated = withId(id, nonTaxableFields({ ...existing, ...data }));
      await db.nonTaxable.put(updated);
      return updated;
    });
  },

  async deleteNonTaxableIncome(id: number): Promise<DeleteResponse> {
    await db.nonTaxable.delete(id);
    return deleted();
  },

  async getConfig(): Promise<AppConfigResponse> {
    const stored = await db.config.get("app");
    return stored ? configFields(stored) : { ...defaultConfig };
  },

  async updateConfig(update: AppConfigUpdate): Promise<AppConfigResponse> {
    return db.transaction("rw", db.config, async () => {
      const value = configFields({ ...(await this.getConfig()), ...update });
      await db.config.put({ ...value, id: "app" });
      return value;
    });
  },

  async snapshot(year?: number): Promise<BrowserSnapshot> {
    return db.transaction("r", db.tables, async () => {
      const [employers, paychecks, pensions, nonTaxable, config] = await Promise.all([
        this.listEmployers(),
        this.listPaychecks(year),
        this.listPensions(year),
        this.listNonTaxableIncome(year),
        this.getConfig(),
      ]);
      return { employers, paychecks, pensions, non_taxable_income: nonTaxable, config };
    });
  },

  async exportBackup(): Promise<BrowserBackup> {
    return db.transaction("r", db.tables, async () => {
      const [employers, paychecks, pensions, nonTaxable, config] = await Promise.all([
        db.employers.toArray(),
        db.paychecks.toArray(),
        db.pensions.toArray(),
        db.nonTaxable.toArray(),
        this.getConfig(),
      ]);
      return {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        exported_at: new Date().toISOString(),
        employers,
        paychecks,
        pensions,
        non_taxable_income: nonTaxable,
        config,
      };
    });
  },

  prepareBackup(input: unknown) {
    const backup = validatedBackup(input);
    return {
      exportedAt: backup.exported_at,
      employers: backup.employers.length,
      paychecks: backup.paychecks.length,
      pensions: backup.pensions.length,
      nonTaxable: backup.non_taxable_income.length,
      restore: () => restoreValidatedBackup(backup),
    };
  },

  async importBackup(input: unknown): Promise<void> {
    const backup = validatedBackup(input);
    await restoreValidatedBackup(backup);
  },

  async importCsv(type: CsvImportType, file: File): Promise<CsvImportResult> {
    const rows = importRows(await file.text(), type);
    const errors: CsvImportResult["errors"] = [];
    // A restore must run before or after a batch, even when started in another tab.
    await db.transaction("rw", db.employers, db.paychecks, db.pensions, db.nonTaxable, async () => {
      for (const { line, extraColumns, data } of rows) {
        let write;
        try {
          if (extraColumns) throw new Error("This row has more columns than the header.");
          write = await prepareCsvWrite(type, csvRecord(type, data));
        } catch (error) {
          errors.push({
            row: line,
            error: error instanceof Error ? error.message : "Import failed.",
            data,
          });
          continue;
        }
        await write();
      }
    });
    return {
      imported: rows.length - errors.length,
      skipped: errors.length,
      total_rows: rows.length,
      errors,
    };
  },
};
