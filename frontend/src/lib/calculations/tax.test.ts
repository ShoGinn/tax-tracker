import { describe, expect, it } from "vitest";

import snapshot from "../../../../tests/data/pslmodels_snapshot.json";
import { calculateTaxes, getAvailableYears, taxTables } from "./tax";

describe("federal tax", () => {
  it("applies the 2025 standard deduction and marginal brackets to a single filer", () => {
    // Rev. Proc. 2024-40 brackets and the updated deduction in Rev. Proc. 2025-32 §3.01.
    // $50,000 - $15,750 = $34,250. $11,925 × 10% + $22,325 × 12% = $3,871.50.
    const result = calculateTaxes({
      tax_year: 2025,
      filing_status: "single",
      w2_gross_income: "50000",
    });
    expect(Number(result.taxable_income)).toBe(34250);
    expect(Number(result.total_tax_liability)).toBe(3871.5);
    expect(Number(result.marginal_tax_rate)).toBe(12);
  });

  it("combines taxable wages and pension before applying the child tax credit", () => {
    // 2025 MFJ: Rev. Proc. 2024-40 brackets, Rev. Proc. 2025-32 §3.01 deduction and §2.03 credit.
    // $130,000 − $31,500 = $98,500. $23,850 × 10% + $73,100 × 12% + $1,550 × 22% = $11,498.
    const result = calculateTaxes({
      tax_year: 2025,
      filing_status: "married_filing_jointly",
      w2_gross_income: "100000",
      pension_gross_income: "30000",
      non_taxable_income: "20000",
      num_children: 2,
    });
    expect(Number(result.adjusted_gross_income)).toBe(130000);
    expect(Number(result.taxable_income)).toBe(98500);
    expect(Number(result.federal_tax_owed)).toBe(11498);
    expect(Number(result.child_tax_credits)).toBe(4400);
    expect(Number(result.total_tax_liability)).toBe(7098);
    expect(Number(result.total_household_income)).toBe(150000);
    expect(Number(result.fica_taxes.total_fica)).toBe(7650);
  });

  it("uses the head-of-household deduction and brackets for a filer with a child", () => {
    // 2025: $75,000 − $23,625 deduction = $51,375. $17,000 × 10% + $34,375 × 12% = $5,825.
    const result = calculateTaxes({
      tax_year: 2025,
      filing_status: "head_of_household",
      w2_gross_income: "75000",
      num_children: 1,
    });
    expect(Number(result.taxable_income)).toBe(51375);
    expect(Number(result.federal_tax_owed)).toBe(5825);
    expect(Number(result.total_tax_liability)).toBe(3625);
  });

  it("applies the top single bracket only to income above its threshold", () => {
    // Rev. Proc. 2025-32 §4.01: $192,979.25 through $640,600, plus 37% of $43,300.
    const result = calculateTaxes({
      tax_year: 2026,
      filing_status: "single",
      w2_gross_income: "700000",
    });
    expect(Number(result.taxable_income)).toBe(683900);
    expect(Number(result.federal_tax_owed)).toBe(209000.25);
    expect(Number(result.marginal_tax_rate)).toBe(37);
  });

  it.each([
    ["15750", 0, 0],
    ["15751", 1, 0.1],
  ])("taxes only wages above the 2025 single standard deduction for $%s", (wages, income, tax) => {
    const result = calculateTaxes({
      tax_year: 2025,
      filing_status: "single",
      w2_gross_income: wages,
    });
    expect(Number(result.taxable_income)).toBe(income);
    expect(Number(result.federal_tax_owed)).toBe(tax);
  });

  it.each([
    ["66500", 5800, 12],
    ["66500.01", 5800, 22],
  ])(
    "selects the populated bracket at the 2026 single tax boundary for $%s",
    (wages, tax, rate) => {
      // Rev. Proc. 2025-32 §4.01 and §4.14. The next cent is in the 22% bracket.
      const result = calculateTaxes({
        tax_year: 2026,
        filing_status: "single",
        w2_gross_income: wages,
      });
      expect(Number(result.federal_tax_owed)).toBe(tax);
      expect(Number(result.marginal_tax_rate)).toBe(rate);
    },
  );

  it.each([
    ["200000", 2200],
    ["200000.01", 2150],
    ["201000", 2150],
    ["201000.01", 2100],
  ])("phases out the child tax credit in whole $1,000 increments at $%s AGI", (wages, credit) => {
    const result = calculateTaxes({
      tax_year: 2026,
      filing_status: "single",
      num_children: 1,
      w2_gross_income: wages,
    });
    expect(Number(result.child_tax_credits)).toBe(credit);
  });

  it("applies only the nonrefundable portion up to federal tax liability", () => {
    const result = calculateTaxes({
      tax_year: 2026,
      filing_status: "single",
      num_children: 1,
      w2_gross_income: "17000",
    });
    expect(Number(result.federal_tax_owed)).toBe(90);
    expect(Number(result.child_tax_credits)).toBe(90);
    expect(Number(result.total_tax_liability)).toBe(0);
  });

  it("applies one regular age-based increment only when using the standard deduction", () => {
    const data = {
      tax_year: 2026,
      filing_status: "single",
      pension_gross_income: "60000",
      age_65_plus: true,
    } as const;
    expect(Number(calculateTaxes(data).deduction_amount)).toBe(18150);
    const itemized = calculateTaxes({
      ...data,
      use_standard_deduction: false,
      itemized_deduction_amount: "21000",
    });
    expect(Number(itemized.deduction_amount)).toBe(21000);
    expect(Number(itemized.taxable_income)).toBe(39000);
    expect(Number(itemized.federal_tax_owed)).toBe(4432);
  });

  it("rejects an unavailable year and impossible pre-tax deductions", () => {
    expect(() => calculateTaxes({ tax_year: 2100, filing_status: "single" })).toThrow(/2100/);
    expect(() =>
      calculateTaxes({
        tax_year: 2026,
        filing_status: "single",
        pension_gross_income: "1000",
        retirement_pretax_deductions: "2000",
      }),
    ).toThrow(/deductions cannot exceed/);
  });
});

describe("payroll taxes", () => {
  it.each([
    ["176100", 2553.45, 0, 13471.65],
    ["200000", 2900, 0, 13818.2],
    ["300000", 4350, 900, 16168.2],
  ])(
    "applies the 2025 Social Security and Medicare thresholds at $%s",
    (wages, medicare, extra, total) => {
      // SSA 2025 wage base $176,100 at 6.2%. IRS Topic 751: Medicare 1.45% and extra above $200,000.
      const result = calculateTaxes({
        tax_year: 2025,
        filing_status: "single",
        w2_gross_income: wages,
      });
      expect(Number(result.fica_taxes.social_security_tax)).toBe(10918.2);
      expect(Number(result.fica_taxes.medicare_tax)).toBe(medicare);
      expect(Number(result.fica_taxes.additional_medicare_tax)).toBe(extra);
      expect(Number(result.fica_taxes.total_fica)).toBe(total);
    },
  );

  it("caps Social Security, keeps regular Medicare uncapped, and applies additional Medicare only to wages", () => {
    // SSA 2026 wage base $184,500; IRS Topic 751 and Additional Medicare Tax Q&A.
    const result = calculateTaxes({
      tax_year: 2026,
      filing_status: "single",
      w2_gross_income: "220000",
      pension_gross_income: "50000",
    });
    expect(Number(result.fica_taxes.social_security_tax)).toBe(11439);
    expect(Number(result.fica_taxes.medicare_tax)).toBe(3190);
    expect(Number(result.fica_taxes.additional_medicare_tax)).toBe(180);
    expect(Number(result.fica_taxes.total_fica)).toBe(14809);
  });

  it("uses the married-filing-jointly additional Medicare threshold", () => {
    const result = calculateTaxes({
      tax_year: 2025,
      filing_status: "married_filing_jointly",
      w2_gross_income: "250100",
    });
    expect(Number(result.fica_taxes.additional_medicare_tax)).toBe(0.9);
  });
});

it("cross-checks federal and FICA data against the PSL snapshot for every shipped year", () => {
  const { available_years } = getAvailableYears();
  expect(available_years.length).toBeGreaterThan(0);
  for (const year of available_years) {
    const expected = (snapshot.years as Record<string, (typeof snapshot.years)["2026"]>)[
      String(year)
    ];
    expect(expected, `Missing independent snapshot for ${year}`).toBeDefined();
    const { federal, fica } = taxTables(year);
    expect(federal.tax_year).toBe(year);
    expect(fica.tax_year).toBe(year);
    for (const status of Object.keys(
      expected.tax_brackets,
    ) as (keyof typeof expected.tax_brackets)[]) {
      const thresholdsAndRates = ({
        threshold,
        rate,
      }: {
        threshold: number | null;
        rate: number;
      }) => [threshold, rate];
      expect(federal.tax_brackets[status].map(thresholdsAndRates)).toEqual(
        expected.tax_brackets[status].map(thresholdsAndRates),
      );
    }
    expect(federal.standard_deductions.amounts).toEqual(expected.standard_deductions);
    expect(federal.standard_deductions.additional_age_65_plus).toEqual(expected.aged_deductions);
    expect(federal.child_tax_credit).toEqual(expected.child_tax_credit);
    expect(fica.social_security).toMatchObject(expected.fica.social_security);
    expect(fica.medicare.employee_rate).toBe(expected.fica.medicare.employee_rate);
    expect(fica.additional_medicare.rate).toBe(expected.fica.additional_medicare.rate);
    expect(fica.additional_medicare.thresholds).toEqual(
      expected.fica.additional_medicare.thresholds,
    );
  }
});

// Matching PSL numbers does not replace the primary-source review in the annual update checklist.
it.each(getAvailableYears().available_years)(
  "ships verified federal and FICA data for %s",
  (year) => {
    const { federal, fica } = taxTables(year);
    for (const data of [federal, fica]) {
      expect(data.source.trim()).not.toBe("");
      expect(data.source).not.toMatch(/\bdraft\b/i);
      expect(data.verified_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const verifiedDate = new Date(`${data.verified_date}T00:00:00Z`);
      expect(verifiedDate.toISOString().slice(0, 10)).toBe(data.verified_date);
      const citations = Object.values(data.citations);
      expect(citations.length).toBeGreaterThan(0);
      for (const citation of citations) {
        expect(new URL(citation).protocol).toBe("https:");
      }
    }
  },
);
