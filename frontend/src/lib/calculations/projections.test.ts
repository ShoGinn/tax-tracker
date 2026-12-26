import { describe, expect, it } from "vitest";

import type { EmployerResponse, PaycheckResponse } from "../api/types";
import type { BrowserSnapshot } from "../storage/browserStore";
import { dateValue, remainingPayments, suggestMidyearPeriods } from "./periods";
import { compareYears, dashboardProjection, projectYear } from "./projections";
import { reconcileRecords } from "./tax";

const employed: EmployerResponse = {
  id: 1,
  name: "Current job",
  start_date: "2025-01-01",
  end_date: null,
  ein: null,
  notes: null,
};

function paycheck(overrides: Partial<PaycheckResponse> = {}): PaycheckResponse {
  return {
    id: 1,
    employer_id: employed.id,
    employer: employed,
    pay_date: "2026-10-30",
    gross_wages: "3000",
    bonus: "0",
    taxable_wages: "3000",
    federal_withholding: "300",
    social_security: "186",
    medicare: "43.50",
    total_taxes_withheld: "529.50",
    total_pretax_deductions: "0",
    total_posttax_deductions: "0",
    net_pay: "2470.50",
    notes: null,
    ...overrides,
  };
}

function records(overrides: Partial<BrowserSnapshot> = {}): BrowserSnapshot {
  return {
    employers: [employed],
    paychecks: [],
    pensions: [],
    non_taxable_income: [],
    config: {
      filing_status: "single",
      num_children: 0,
      use_standard_deduction: true,
      itemized_deduction_amount: "0",
      age_65_plus: false,
      w2_pay_frequency: "monthly",
    },
    ...overrides,
  };
}

describe("dashboard projection", () => {
  it("stops projecting pay on the final day even when monthly cadence is selected", () => {
    const result = dashboardProjection(
      2026,
      records({ paychecks: [paycheck({ pay_date: "2026-12-31" })] }),
      "2026-12-31",
    );
    expect(result.remaining_periods.w2).toBe(0);
    expect(Number(result.projected.w2_gross)).toBe(3000);
    expect(Number(result.projected.estimated_withholding)).toBe(300);
  });

  it("excludes future entries from actuals and consumes their projected payment only once", () => {
    const result = dashboardProjection(
      2026,
      records({
        paychecks: [
          paycheck({ pay_date: "2026-09-30" }),
          paycheck({
            id: 2,
            pay_date: "2026-10-30",
            gross_wages: "4500",
            federal_withholding: "450",
          }),
        ],
      }),
      "2026-10-15",
    );
    expect(result.ytd.paycheck_count).toBe(1);
    expect(Number(result.ytd.w2_gross)).toBe(3000);
    expect(result.remaining_periods.w2).toBe(2);
    expect(Number(result.projected.w2_gross)).toBe(13_500);
    expect(Number(result.projected.estimated_withholding)).toBe(1350);
  });

  it("uses each employer’s own wage and withholding averages and respects an ended job", () => {
    const former = { ...employed, id: 2, name: "Ended job", end_date: "2026-10-30" };
    const result = dashboardProjection(
      2026,
      records({
        employers: [employed, former],
        paychecks: [
          paycheck({ gross_wages: "4000", federal_withholding: "400" }),
          paycheck({
            id: 2,
            employer_id: 2,
            employer: former,
            gross_wages: "2000",
            federal_withholding: "200",
          }),
        ],
      }),
      "2026-10-30",
    );
    expect(Number(result.ytd.w2_gross)).toBe(6000);
    expect(result.remaining_periods.w2).toBe(2);
    expect(Number(result.projected.w2_gross)).toBe(14_000);
    expect(Number(result.projected.estimated_withholding)).toBe(1400);
  });

  it("does not extrapolate an already closed year", () => {
    const result = dashboardProjection(2026, records({ paychecks: [paycheck()] }), "2027-02-01");
    expect(result.is_current_year).toBe(false);
    expect(Number(result.projected.w2_gross)).toBe(3000);
    expect(Number(result.projected.estimated_withholding)).toBe(300);
  });
});

it.each([
  ["5900", 110, "REFUND"],
  ["5790", 0, "EVEN"],
  ["5690", -100, "OWED"],
])(
  "reconciles federal withholding independently from payroll taxes at $%s",
  (withheld, balance, status) => {
    const result = reconcileRecords(
      2026,
      records({
        paychecks: [
          paycheck({
            gross_wages: "60000",
            bonus: "1000",
            federal_withholding: withheld,
            total_pretax_deductions: "1000",
          }),
          paycheck({ id: 2, pay_date: "2025-10-30", gross_wages: "20000" }),
        ],
        pensions: [
          {
            id: 1,
            pay_date: "2026-06-01",
            gross_amount: "12000",
            pretax_deductions: "1000",
            posttax_deductions: "0",
            taxable_amount: "11000",
            federal_withholding: "1000",
            net_amount: "10000",
            source_description: null,
            notes: null,
            created_at: "2026-06-01",
            updated_at: "2026-06-01",
          },
        ],
        non_taxable_income: [
          { id: 1, pay_date: "2026-01-01", amount: "1000", source_type: null, notes: null },
        ],
      }),
      {
        filing_status: "single",
        use_standard_deduction: true,
        itemized_deduction_amount: 0,
        age_65_plus: false,
        num_children: 0,
      },
      "2026-11-01",
    );
    // Rev. Proc. 2025-32: taxable income $54,900 ($71,000 AGI − $16,100 deduction).
    // $5,800 through the 12% bracket plus $4,500 × 22% = $6,790.
    expect(Number(result.w2_gross)).toBe(61000);
    expect(Number(result.total_household_income)).toBe(74000);
    expect(Number(result.total_tax_liability)).toBe(6790);
    expect(Number(result.fica_taxes.total_fica)).toBe(4666.5);
    expect(Number(result.refund_or_owed)).toBe(balance);
    expect(result.result_status).toBe(status);
  },
);

it("projects pretax pension deductions and compares the two selected tax years", () => {
  const projected = projectYear({
    projection_year: 2026,
    filing_status: "single",
    pension_gross: "50000",
    pension_pretax_deductions: "10000",
    va_disability: "20000",
  });
  expect(Number(projected.taxable_income)).toBe(23900);
  expect(Number(projected.fica_liability)).toBe(0);
  const result = compareYears({
    filing_status: "single",
    base_year: 2025,
    comparison_year: 2026,
    base_w2_gross: "50000",
    comparison_w2_gross: "50000",
  });
  // The same gross wages produce $34,250 and $33,900 after the respective standard deductions.
  expect(result.comparisons[0].income_change.amount).toBe(-350);
  // IRS standard deductions and brackets give $3,871.50 and $3,820 respectively.
  expect(result.comparisons[0].tax_change.amount).toBe(-51.5);
});

it("reports the change in taxable income after deductions", () => {
  const result = compareYears({
    filing_status: "single",
    base_year: 2025,
    comparison_year: 2026,
    base_w2_gross: "30000",
    comparison_w2_gross: "30000",
  });

  // Rev. Proc. 2025-32 § 3.01 and § 4.14 set the deductions at $15,750 and $16,100.
  expect(result.projections.map(({ taxable_income }) => Number(taxable_income))).toEqual([
    14250, 13900,
  ]);
  expect(result.comparisons[0].income_change.amount).toBe(-350);
  expect(result.comparisons[0].income_change.percentage).toBeCloseTo(-2.46, 2);
});

it("keeps dollar changes and leaves percentages unavailable with zero baselines", () => {
  const result = compareYears({
    filing_status: "single",
    base_year: 2025,
    comparison_year: 2026,
    base_w2_gross: "0",
    comparison_w2_gross: "30000",
  });

  expect(result.comparisons[0].income_change).toEqual({ amount: 13900, percentage: null });
  expect(result.comparisons[0].tax_change.amount).toBeGreaterThan(0);
  expect(result.comparisons[0].tax_change.percentage).toBeNull();
});

describe("pay periods", () => {
  it("anchors biweekly estimates to a recorded payday and skips a booked future payment", () => {
    expect(
      remainingPayments("2026-10-10", "biweekly", [{ pay_date: "2026-10-02" }], "2026-10-23"),
    ).toBe(1);
    expect(
      remainingPayments(
        "2026-10-10",
        "biweekly",
        [{ pay_date: "2026-10-02" }, { pay_date: "2026-10-16" }],
        "2026-10-23",
      ),
    ).toBe(0);
  });

  it("returns zero remaining paychecks on December 31 and rejects a different tax year", () => {
    const data = { tax_year: 2026, w2_pay_frequency: "monthly" } as const;
    const result = suggestMidyearPeriods(data, records(), "2026-12-31");
    expect(result.remaining_pay_periods).toBe(0);
    expect(result.remaining_pension_periods).toBe(0);
    expect(() => suggestMidyearPeriods(data, records(), "2025-12-31")).toThrow(/selected tax year/);
    expect(() => dateValue("2026-02-30")).toThrow(/valid date/);
  });
});

it("keeps a recurring payday when a separately booked bonus is off-cycle", () => {
  expect(
    remainingPayments(
      "2026-10-10",
      "biweekly",
      [
        paycheck({ pay_date: "2026-10-02" }),
        paycheck({ pay_date: "2026-10-13", gross_wages: "0", bonus: "1000" }),
      ],
      "2026-10-23",
    ),
  ).toBe(1);
});

it("continues the recorded monthly total for each pension source", () => {
  const pensions = ["2026-05-31", "2026-06-30"].flatMap((pay_date, month) =>
    ["1000", "2000"].map((gross_amount, source) => ({
      id: month * 2 + source + 1,
      pay_date,
      gross_amount,
      pretax_deductions: "0",
      posttax_deductions: "0",
      federal_withholding: source === 0 ? "100" : "200",
      taxable_amount: gross_amount,
      net_amount: source === 0 ? "900" : "1800",
      source_description: source === 0 ? "First pension" : "Second pension",
      notes: null,
      created_at: "2026-06-30T00:00:00.000Z",
      updated_at: "2026-06-30T00:00:00.000Z",
    })),
  );
  const result = dashboardProjection(2026, records({ pensions }), "2026-06-30");
  expect(Number(result.projected.pension_gross)).toBe(24000);
  expect(Number(result.projected.estimated_withholding)).toBe(2400);
});

it("projects recurring wages and deductions on the same basis when only a combined bonus check is recorded", () => {
  const result = dashboardProjection(
    2026,
    records({
      paychecks: [
        paycheck({
          pay_date: "2026-01-31",
          gross_wages: "1000",
          bonus: "3000",
          total_pretax_deductions: "3000",
          federal_withholding: "400",
        }),
      ],
    }),
    "2026-01-31",
  );

  expect(Number(result.projected.w2_gross)).toBe(15000);
  expect(Number(result.projected.w2_taxable)).toBe(3750);
  expect(Number(result.projected.estimated_withholding)).toBe(1500);
});

it("projects a regular monthly payday before an employer's midmonth end date", () => {
  const ending = { ...employed, end_date: "2026-12-20" };
  const result = dashboardProjection(
    2026,
    records({
      employers: [ending],
      paychecks: [
        paycheck({ employer: ending, pay_date: "2026-10-10", gross_wages: "4000" }),
        paycheck({ id: 2, employer: ending, pay_date: "2026-11-10", gross_wages: "4000" }),
      ],
    }),
    "2026-11-30",
  );

  expect(result.remaining_periods.w2).toBe(1);
  expect(Number(result.projected.w2_gross)).toBe(12000);
});

it("uses saved employer frequency ahead of the profile frequency for automatic estimates", () => {
  const weekly = { ...employed, pay_frequency: "weekly" as const };
  const input = records({
    employers: [weekly],
    paychecks: [
      paycheck({ employer: weekly, pay_date: "2026-11-20", gross_wages: "1000" }),
      paycheck({ id: 2, employer: weekly, pay_date: "2026-11-27", gross_wages: "1000" }),
    ],
  });
  const asOf = "2026-11-30";

  const result = dashboardProjection(2026, input, asOf);
  const suggestion = suggestMidyearPeriods(
    { tax_year: 2026, w2_pay_frequency: "monthly" },
    input,
    asOf,
  );

  expect(result.remaining_periods.w2).toBe(4);
  expect(Number(result.projected.w2_gross)).toBe(6000);
  expect(suggestion.remaining_pay_periods).toBe(4);
});
