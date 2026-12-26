import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "./client";
import { taxTrackerDatabase } from "../storage/browserStore";

describe("local app operations", () => {
  beforeEach(async () => {
    await taxTrackerDatabase.delete();
    await taxTrackerDatabase.open();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({})),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    [false, "5020.00"],
    [true, "4774.00"],
  ])("applies the age-65 election (%s) to both W-4 optimizers", async (age_65_plus, expected) => {
    const employer = await apiClient.createEmployer({ name: "Test", start_date: "2026-01-01" });
    await apiClient.createPaycheck({
      employer_id: employer.id,
      pay_date: "2026-12-31",
      gross_wages: "60000",
      federal_withholding: "4500",
    });
    const options = { filing_status: "single", age_65_plus } as const;
    const fullYear = await apiClient.optimizeW4({
      ...options,
      year: 2026,
      total_annual_w2_income: "60000",
      paychecks_per_year: 26,
    });
    const midyear = await apiClient.optimizeMidyearW4({
      ...options,
      tax_year: 2026,
      as_of_date: "2026-12-31",
      remaining_pay_periods: 0,
    });
    // Rev. Proc. 2025-32: the $2,050 additional standard deduction saves $246 at 12%.
    expect(fullYear.estimated_tax_liability).toBe(expected);
    expect(midyear.estimated_tax_liability).toBe(expected);
  });

  it.each([
    { itemized: false, taxable: [42250, 41850], federal: [4831.5, 4774] },
    { itemized: true, taxable: [30000, 30000], federal: [1161.5, 1152] },
  ])(
    "applies profile deductions to both comparison years (itemized=$itemized)",
    async ({ itemized, taxable, federal }) => {
      // Rev. Proc. 2025-32 §§ 3–4 and 2025 brackets in Rev. Proc. 2024-40.
      const result = await apiClient.compareYears({
        filing_status: "single",
        base_year: 2025,
        comparison_year: 2026,
        base_w2_gross: "60000",
        comparison_w2_gross: "60000",
        age_65_plus: true,
        use_standard_deduction: !itemized,
        itemized_deduction_amount: "30000",
        num_children: itemized ? 1 : 0,
      });
      expect(result.projections.map(({ taxable_income }) => Number(taxable_income))).toEqual(
        taxable,
      );
      expect(
        result.projections.map(({ federal_tax_liability }) => Number(federal_tax_liability)),
      ).toEqual(federal);
    },
  );

  it("calculates and reconciles synthetic data without sending a request", async () => {
    const employer = await apiClient.createEmployer({ name: "Test", start_date: "2026-01-01" });
    await apiClient.createPaycheck({
      employer_id: employer.id,
      pay_date: "2026-01-01",
      gross_wages: "60000",
      federal_withholding: "6500",
    });

    const direct = await apiClient.calculateTaxes({
      tax_year: 2026,
      filing_status: "single",
      w2_gross_income: "60000",
    });
    const reconciliation = await apiClient.calculateFromDb(2026, {
      filing_status: "single",
      num_children: 0,
      age_65_plus: false,
      use_standard_deduction: true,
      itemized_deduction_amount: 0,
    });

    expect(fetch).not.toHaveBeenCalled();
    expect(Number(direct.federal_tax_owed)).toBe(5020);
    expect(Number(reconciliation.refund_or_owed)).toBe(1480);
  });

  it("reconciles only amounts recorded through the current local date or prior year-end", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 1, 12));
    const employer = await apiClient.createEmployer({ name: "Test", start_date: "2025-01-01" });
    for (const [pay_date, gross_wages, federal_withholding] of [
      ["2025-12-31", "20000", "2000"],
      ["2026-10-31", "30000", "3500"],
      ["2026-11-01", "1000", "100"],
      ["2026-12-01", "5000", "500"],
    ]) {
      await apiClient.createPaycheck({
        employer_id: employer.id,
        pay_date,
        gross_wages,
        federal_withholding,
      });
    }
    await apiClient.createPension({
      pay_date: "2026-11-01",
      gross_amount: "300",
      federal_withholding: "20",
    });
    await apiClient.createPension({
      pay_date: "2026-12-01",
      gross_amount: "1200",
      federal_withholding: "200",
    });
    await apiClient.createNonTaxableIncome({ pay_date: "2026-11-01", amount: "250" });
    await apiClient.createNonTaxableIncome({ pay_date: "2026-12-15", amount: "1000" });
    const options = {
      filing_status: "single",
      num_children: 0,
      age_65_plus: false,
      use_standard_deduction: true,
      itemized_deduction_amount: 0,
    } as const;

    const current = await apiClient.calculateFromDb(2026, options);
    expect(Number(current.w2_gross)).toBe(31000);
    expect(Number(current.total_federal_withheld)).toBe(3620);
    expect(Number(current.pension_gross)).toBe(300);
    expect(Number(current.non_taxable_income)).toBe(250);
    const prior = await apiClient.calculateFromDb(2025, options);
    expect(Number(prior.w2_gross)).toBe(20000);
  });

  it("estimates Additional Medicare Tax separately from federal income tax balances", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 31, 12));
    const employer = await apiClient.createEmployer({ name: "Test", start_date: "2026-01-01" });
    await apiClient.createPaycheck({
      employer_id: employer.id,
      pay_date: "2026-12-31",
      gross_wages: "190000",
      federal_withholding: "35000",
    });
    const options = {
      filing_status: "married_filing_separately",
      num_children: 0,
      age_65_plus: false,
      use_standard_deduction: true,
      itemized_deduction_amount: 0,
    } as const;
    await apiClient.updateConfig({ filing_status: options.filing_status });

    const reconciliation = await apiClient.calculateFromDb(2026, options);
    const { projected } = await apiClient.getDashboardProjection(2026);

    // IRS Form 8959 Part I: ($190,000 − $125,000) × 0.009 = $585.
    // Rev. Proc. 2025-32 § 4.01 and § 4.14: $17,966 + ($173,900 − $105,700) × 0.24 = $34,334.
    expect(Number(reconciliation.fica_taxes.additional_medicare_tax)).toBe(585);
    expect(Number(reconciliation.refund_or_owed)).toBe(666);
    expect(Number(projected.estimated_refund_or_owed)).toBe(666);
  });

  it("imports records into browser storage without sending the file", async () => {
    const file = new File([], "paychecks.csv");
    Object.defineProperty(file, "text", {
      value: async () => "employer_name,pay_date,gross_wages\nTest,2026-01-01,1000",
    });

    await expect(apiClient.importCsv("paychecks", file)).resolves.toMatchObject({
      imported: 1,
      skipped: 0,
    });
    const paychecks = await apiClient.listPaychecks(2026);
    expect(paychecks.map(({ gross_wages }) => Number(gross_wages))).toEqual([1000]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reports a year whose calculation tables are unavailable", async () => {
    await expect(
      apiClient.calculateTaxes({ filing_status: "single", tax_year: 1900 }),
    ).rejects.toThrow(/1900/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
