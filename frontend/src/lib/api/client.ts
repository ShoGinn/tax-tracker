import type {
  AppConfigUpdate,
  CompareYearsRequest,
  CsvImportType,
  EmployerCreate,
  EmployerUpdate,
  FilingStatus,
  MidYearDBW4OptimizeRequest,
  MidYearPeriodSuggestionRequest,
  NonTaxableIncomeCreate,
  NonTaxableIncomeUpdate,
  PaycheckCreate,
  PaycheckUpdate,
  ProjectYearRequest,
  Retirement1099RCreate,
  Retirement1099RUpdate,
  TaxCalculationRequest,
  W4OptimizeRequest,
  WithholdingCalcRequest,
} from "./types";
import { localCalendarDate } from "../calendar";
import { browserStore } from "../storage/browserStore";

import { suggestMidyearPeriods } from "../calculations/periods";
import { compareYears, dashboardProjection, projectYear } from "../calculations/projections";
import { calculateTaxes, getAvailableYears, reconcileRecords } from "../calculations/tax";
import { calculateWithholding } from "../calculations/withholding";
import { optimizeMidyearW4, optimizeW4 } from "../calculations/w4";

const asOfForYear = (year: number) => {
  const date = localCalendarDate();
  const current = Number(date.slice(0, 4));
  if (year < current) return `${year}-12-31`;
  if (year > current) return `${year}-01-01`;
  return date;
};

export const apiClient = {
  getAvailableYears: async () => getAvailableYears(),

  calculateTaxes: async (data: TaxCalculationRequest) => calculateTaxes(data),
  calculateFromDb: async (
    year: number,
    options: {
      filing_status: FilingStatus;
      num_children: number;
      age_65_plus: boolean;
      use_standard_deduction: boolean;
      itemized_deduction_amount: number;
    },
  ) => {
    const asOfDate = localCalendarDate();
    return reconcileRecords(year, await browserStore.snapshot(year), options, asOfDate);
  },

  // Employers
  listEmployers: () => browserStore.listEmployers(),
  createEmployer: (data: EmployerCreate) => browserStore.createEmployer(data),
  updateEmployer: (id: number, data: EmployerUpdate) => browserStore.updateEmployer(id, data),
  deleteEmployer: (id: number) => browserStore.deleteEmployer(id),

  // Paychecks
  listPaychecks: (year?: number) => browserStore.listPaychecks(year),
  createPaycheck: (data: PaycheckCreate) => browserStore.createPaycheck(data),
  updatePaycheck: (id: number, data: PaycheckUpdate) => browserStore.updatePaycheck(id, data),
  deletePaycheck: (id: number) => browserStore.deletePaycheck(id),

  // 1099-R Pensions
  listPensions: (year?: number) => browserStore.listPensions(year),
  createPension: (data: Retirement1099RCreate) => browserStore.createPension(data),
  updatePension: (id: number, data: Retirement1099RUpdate) => browserStore.updatePension(id, data),
  deletePension: (id: number) => browserStore.deletePension(id),

  // Non-taxable income
  listNonTaxableIncome: (year?: number) => browserStore.listNonTaxableIncome(year),
  createNonTaxableIncome: (data: NonTaxableIncomeCreate) =>
    browserStore.createNonTaxableIncome(data),
  updateNonTaxableIncome: (id: number, data: NonTaxableIncomeUpdate) =>
    browserStore.updateNonTaxableIncome(id, data),
  deleteNonTaxableIncome: (id: number) => browserStore.deleteNonTaxableIncome(id),
  importCsv: (type: CsvImportType, file: File) => browserStore.importCsv(type, file),

  // W-4
  optimizeW4: async (data: W4OptimizeRequest) => optimizeW4(data),
  suggestMidyearPeriods: async (data: MidYearPeriodSuggestionRequest) =>
    suggestMidyearPeriods(
      data,
      await browserStore.snapshot(data.tax_year),
      asOfForYear(data.tax_year),
    ),
  optimizeMidyearW4: async (data: MidYearDBW4OptimizeRequest) =>
    optimizeMidyearW4(
      { ...data, as_of_date: data.as_of_date || asOfForYear(data.tax_year) },
      await browserStore.snapshot(data.tax_year),
    ),
  calculateWithholding: async (data: WithholdingCalcRequest) => calculateWithholding(data),

  // Projections
  projectYear: async (data: ProjectYearRequest) => projectYear(data),
  compareYears: async (data: CompareYearsRequest) => compareYears(data),
  getDashboardProjection: async (year: number) =>
    dashboardProjection(year, await browserStore.snapshot(year), localCalendarDate()),

  // App config
  getConfig: () => browserStore.getConfig(),
  updateConfig: (data: AppConfigUpdate) => browserStore.updateConfig(data),
};
