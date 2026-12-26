import { describe, expect, it } from "vitest";

import { getAvailableYears } from "./tax";
import { optimizeW4 } from "./w4";
import { calculateWithholding } from "./withholding";

// IRS Publication 15-T annual schedules and Form W-4 Deductions Worksheet for each year.
const annualExamples = new Map([
  [2025, { unchecked: "557.46", checked: "753.21", itemized: "25000.00" }],
  [2026, { unchecked: "540.38", checked: "743.35", itemized: "23900.00" }],
]);

describe("Publication 15-T Worksheet 1A", () => {
  it("applies steps 3 and 4 before rounding the final paycheck amount", () => {
    const result = calculateWithholding({
      year: 2026,
      filing_status: "married_filing_jointly",
      pay_frequency: "monthly",
      gross_pay_per_paycheck: "5000",
      dependents_amount: "2200",
      other_income_annual: "3000",
      deductions_annual: "1000",
      extra_withholding: "35",
    });
    // Worksheet 1A: adjusted $49,100, tentative $3,080, less $2,200, / 12, plus $35.
    expect(result.withholding_amount).toBe("108.33");
    expect(result.annualized_withholding).toBe("1299.96");
  });

  it("floors excessive credits before adding Step 4(c)", () => {
    expect(
      calculateWithholding({
        year: 2026,
        filing_status: "single",
        pay_frequency: "monthly",
        gross_pay_per_paycheck: "1000",
        dependents_amount: "2200",
        extra_withholding: "5",
      }).withholding_amount,
    ).toBe("5.00");
  });

  it("uses the published head-of-household base in the 32 percent bracket", () => {
    expect(
      calculateWithholding({
        year: 2026,
        filing_status: "head_of_household",
        pay_frequency: "annually",
        gross_pay_per_paycheck: "230000",
      }).withholding_amount,
    ).toBe("40519.00");
  });

  it("rejects an unavailable table year instead of borrowing rates", () => {
    expect(() =>
      calculateWithholding({
        year: 2024,
        filing_status: "single",
        pay_frequency: "monthly",
        gross_pay_per_paycheck: "1000",
      }),
    ).toThrow("2024");
  });
});

it.each([
  ["annually", "100.00"],
  ["semiannually", "200.00"],
  ["quarterly", "400.00"],
  ["monthly", "1200.00"],
  ["semimonthly", "2400.00"],
  ["biweekly", "2600.00"],
  ["weekly", "5200.00"],
  ["daily", "26000.00"],
])(
  "annualizes a $100 check according to Publication 15-T Table 3 for %s",
  (frequency, expected) => {
    expect(
      calculateWithholding({
        year: 2026,
        filing_status: "single",
        pay_frequency: frequency,
        gross_pay_per_paycheck: "100",
      }).annualized_gross,
    ).toBe(expected);
  },
);

it("returns zero withholding for zero wages and rejects an unknown frequency", () => {
  const input = {
    year: 2026,
    filing_status: "single",
    pay_frequency: "weekly",
    gross_pay_per_paycheck: "0",
  } as const;
  expect(calculateWithholding(input).withholding_amount).toBe("0.00");
  expect(() => calculateWithholding({ ...input, pay_frequency: "unknown" })).toThrow(/frequency/i);
});

it("treats cleared optional W-4 amounts as blank form lines", () => {
  const result = calculateWithholding({
    year: 2026,
    filing_status: "single",
    pay_frequency: "biweekly",
    gross_pay_per_paycheck: "4000",
    dependents_amount: "",
    other_income_annual: "",
    deductions_annual: "",
    extra_withholding: "",
  });
  expect(result.withholding_amount).toBe("540.38");
});

// The W-4 screens offer the same years as federal tax calculations.
it.each(getAvailableYears().available_years)(
  "can calculate and plan W-4 withholding for selectable year %s",
  (year) => {
    const expected = annualExamples.get(year);
    if (!expected) throw new Error(`Add independent IRS withholding and W-4 examples for ${year}.`);
    for (const filingStatus of [
      "single",
      "married_filing_jointly",
      "married_filing_separately",
      "head_of_household",
    ] as const) {
      for (const checked of [true, false]) {
        const result = calculateWithholding({
          year,
          filing_status: filingStatus,
          pay_frequency: "biweekly",
          gross_pay_per_paycheck: "4000",
          multiple_jobs_checkbox: checked,
        });
        if (filingStatus === "single") {
          expect(result.withholding_amount).toBe(checked ? expected.checked : expected.unchecked);
          expect(result.annualized_gross).toBe("104000.00");
        } else {
          expect(Number(result.withholding_amount)).toBeGreaterThan(0);
        }
      }
      const plan = optimizeW4({
        year,
        filing_status: filingStatus,
        paychecks_per_year: 26,
        total_annual_w2_income: "104000",
        use_standard_deduction: false,
        itemized_deductions: "40000",
      });
      const deductions = plan.w4_recommendations[0]?.step4b_deductions;
      if (filingStatus === "single") expect(deductions).toBe(expected.itemized);
      else expect(Number(deductions)).toBeGreaterThan(0);
    }
  },
);
