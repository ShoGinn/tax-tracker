import type { CsvImportType } from "../api/types";
import { calendarDate, PAYCHECK_AMOUNTS, PENSION_AMOUNTS } from "./recordValidation";

interface CsvRow {
  line: number;
  fields: string[];
}

// Keep line numbers aligned with the source, including blank and multiline records.
function parseCsv(text: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  let line = 1;
  let firstLine = 1;

  const endField = () => {
    fields.push(field.trim());
    field = "";
    closedQuote = false;
  };
  const endRow = () => {
    endField();
    if (fields.some(Boolean)) rows.push({ line: firstLine, fields });
    fields = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (quoted) {
        quoted = false;
        closedQuote = true;
      } else if (closedQuote || field.trim()) {
        throw new Error(`Unexpected quote in CSV at line ${line}.`);
      } else {
        field = "";
        quoted = true;
      }
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      if (quoted) field += "\n";
      else endRow();
      line += 1;
      if (!quoted) firstLine = line;
    } else if (quoted) {
      field += character;
    } else if (character === ",") {
      endField();
    } else if (!closedQuote) {
      field += character;
    } else if (character.trim()) {
      throw new Error(`Unexpected text after a CSV quote at line ${line}.`);
    }
  }
  if (quoted)
    throw new Error(`Unclosed quoted CSV field starting in the row at line ${firstLine}.`);
  endRow();
  return rows;
}

const normalizeHeader = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

const HEADER_ALIASES: Record<CsvImportType, Record<string, string>> = {
  paychecks: {
    employer: "employer_name",
    date: "pay_date",
    gross: "gross_wages",
    gross_pay: "gross_wages",
    federal_tax: "federal_withholding",
    health_insurance: "deduction_health_insurance",
    "401k": "deduction_401k",
    "403b": "deduction_403b",
  },
  pensions: {
    date: "pay_date",
    gross: "gross_amount",
    sbp: "pretax_deductions",
    pre_tax_deductions: "pretax_deductions",
    post_tax_deductions: "posttax_deductions",
    net: "net_amount",
    health_insurance: "posttax_deductions",
    federal_tax: "federal_withholding",
  },
  "non-taxable": { date: "pay_date", source: "source_type" },
};

const requiredAmount = {
  paychecks: "gross_wages",
  pensions: "gross_amount",
  "non-taxable": "amount",
} as const;
const optionalAmounts: Record<CsvImportType, readonly string[]> = {
  paychecks: PAYCHECK_AMOUNTS,
  pensions: PENSION_AMOUNTS,
  "non-taxable": [],
};

// Keep known legacy report columns. Derived amounts are recalculated by browser storage.
const recordColumns: Record<CsvImportType, readonly string[]> = {
  paychecks: [
    "employer_name",
    "employer_id",
    "net_pay",
    "taxable_wages",
    "total_pretax_deductions",
    "total_posttax_deductions",
  ],
  pensions: ["source_description", "taxable_amount", "net_amount"],
  "non-taxable": ["source_type"],
};

export function importRows(text: string, type: CsvImportType) {
  const [header, ...rows] = parseCsv(text.replace(/^\uFEFF/, ""));
  if (!header) return [];
  const headers = header.fields.map((field) => {
    const name = normalizeHeader(field);
    return Object.hasOwn(HEADER_ALIASES[type], name) ? HEADER_ALIASES[type][name] : name;
  });
  if (headers.some((name) => !name) || new Set(headers).size !== headers.length) {
    throw new Error("CSV header fields must be named and unique, including aliases.");
  }
  for (const name of ["pay_date", requiredAmount[type]]) {
    if (!headers.includes(name)) throw new Error(`Missing required CSV column: ${name}.`);
  }
  if (
    type === "paychecks" &&
    !headers.includes("employer_name") &&
    !headers.includes("employer_id")
  ) {
    throw new Error("Missing required CSV column: employer_name or employer_id.");
  }
  const accepted = new Set([
    "pay_date",
    "notes",
    requiredAmount[type],
    ...optionalAmounts[type],
    ...recordColumns[type],
  ]);
  const unknown = header.fields.filter((_, index) => !accepted.has(headers[index]));
  if (unknown.length) {
    throw new Error(
      `Unsupported CSV columns: ${unknown.join(", ")}. Rename or remove them before importing.`,
    );
  }
  return rows.map(({ line, fields }) => ({
    line,
    extraColumns: fields.length > headers.length,
    data: Object.fromEntries(headers.map((name, index) => [name, fields[index] ?? ""])),
  }));
}

function csvDate(value: string) {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(value);
  if (!iso && !us) throw new Error("Invalid date for pay_date: use YYYY-MM-DD or MM/DD/YYYY.");
  const [, a, b, c] = (iso ?? us)!;
  const year = iso ? a : c.length === 2 ? `20${c}` : c;
  const month = iso ? b : a;
  const day = iso ? c : b;
  return calendarDate(`${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`, "pay_date");
}

function csvAmount(value: string, field: string): string {
  if (!value) return "";
  if (!/^(?:\+?\$?|\$\+)(?:\d{1,3}(?:,\d{3})+(?:\.\d*)?|\d+(?:\.\d*)?|\.\d+)$/.test(value)) {
    throw new Error(`Invalid amount for ${field}: use a non-negative dollar amount.`);
  }
  return value.replaceAll(",", "").replaceAll("$", "");
}

export function csvRecord(type: CsvImportType, source: Record<string, string>) {
  const data = { ...source, pay_date: csvDate(source.pay_date) } as Record<string, string>;
  for (const field of [requiredAmount[type], ...optionalAmounts[type]]) {
    if (field in data) data[field] = csvAmount(data[field], field);
  }
  return data;
}
