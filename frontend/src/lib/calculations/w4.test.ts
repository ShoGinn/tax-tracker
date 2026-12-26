import { describe, expect, it } from "vitest";

import type { PaycheckResponse, W4Recommendation } from "../api/types";
import type { BrowserSnapshot } from "../storage/browserStore";
import { suggestMidyearPeriods } from "./periods";
import { optimizeMidyearW4, optimizeW4 } from "./w4";
import { calculateWithholding } from "./withholding";

const single = {
  year: 2026,
  filing_status: "single",
  paychecks_per_year: 26,
} as const;

function applyW4(taxablePay: string, result: W4Recommendation): string {
  return calculateWithholding({
    year: 2026,
    filing_status: "single",
    pay_frequency: "biweekly",
    gross_pay_per_paycheck: taxablePay,
    multiple_jobs_checkbox: result.step2_checkbox,
    dependents_amount: result.step3_amount,
    other_income_annual: result.step4a_other_income,
    deductions_annual: result.step4b_deductions,
    extra_withholding: result.step4c_extra_withholding,
  }).annualized_withholding;
}

describe("full-year W-4", () => {
  it("uses base withholding before recommending extra and reports the cents residual", () => {
    const plan = optimizeW4({ ...single, total_annual_w2_income: "78000" });
    expect(plan.estimated_tax_liability).toBe("8330.00");
    expect(plan.w4_recommendations[0].step4c_extra_withholding).toBe("0.00");
    expect(applyW4("3000", plan.w4_recommendations[0])).toBe("8329.88");
    expect(plan.projected_total_withholding).toBe("8329.88");
    expect(plan.withholding_target_difference).toBe("-0.12");
  });

  it("uses eligible Schedule A deductions without inventing a withholding credit", () => {
    const plan = optimizeW4({
      ...single,
      total_annual_w2_income: "150000",
      itemized_deductions: "30000",
      available_pay_per_paycheck: "5000",
    });
    const recommendation = plan.w4_recommendations[0];
    expect(recommendation.step4b_deductions).toBe("13900.00");
    expect(recommendation.step3_amount).toBe("0.00");
    expect(applyW4("5769.23", recommendation)).toBe("21398.00");
    expect(plan.target_attainable).toBe(true);
  });

  it("keeps a zero itemized deduction distinct from the standard deduction election", () => {
    const wages = {
      ...single,
      filing_status: "married_filing_separately",
      total_annual_w2_income: "30000",
      itemized_deductions: "0",
    } as const;
    expect(optimizeW4({ ...wages, use_standard_deduction: true }).estimated_tax_liability).toBe(
      "1420.00",
    );
    expect(optimizeW4({ ...wages, use_standard_deduction: false }).estimated_tax_liability).toBe(
      "3352.00",
    );
  });

  it("caps projected income tax withholding at the cash available in the check", () => {
    const wages = {
      ...single,
      paychecks_per_year: 1,
      total_annual_w2_income: "1000",
      target_refund: "950",
    };
    const plan = optimizeW4({ ...wages, available_pay_per_paycheck: "923.50" });
    expect(plan.w4_recommendations[0].step4c_extra_withholding).toBe("923.50");
    expect(plan.projected_total_withholding).toBe("923.50");
    expect(plan.withholding_target_difference).toBe("-26.50");
    expect(plan.target_attainable).toBe(false);
    const conditional = optimizeW4(wages);
    expect(conditional.projected_total_withholding).toBe("950.00");
    expect(conditional.target_attainable).toBeUndefined();
    expect(conditional.notes.join(" ")).toMatch(/confirm.*payroll/i);
  });

  it("reports an unreachable target for a household with no wages", () => {
    const plan = optimizeW4({
      ...single,
      total_annual_w2_income: "0",
      other_annual_income: "20000",
    });
    expect(plan.w4_recommendations).toEqual([]);
    expect(plan.projected_total_withholding).toBe("0.00");
    expect(plan.target_attainable).toBe(false);
    expect(plan.notes.join(" ")).toContain("no remaining taxable W-2 paychecks");
  });

  it("does not invent deductions or negative extra withholding to beat the base", () => {
    const plan = optimizeW4({
      ...single,
      total_annual_w2_income: "78000",
      target_refund: "-1000",
    });
    expect(plan.target_attainable).toBe(false);
    expect(plan.w4_recommendations[0].step4c_extra_withholding).toBe("0.00");
    expect(plan.w4_recommendations[0].step4b_deductions).toBe("0.00");
    expect(plan.withholding_target_difference).toBe("999.88");
  });
});

const employerOne = {
  id: 1,
  name: "Example",
  ein: null,
  start_date: "2026-01-01",
  end_date: null,
  notes: null,
};
const employerTwo = { ...employerOne, id: 2 };

function paycheck(
  id: number,
  employer: PaycheckResponse["employer"],
  date: string,
  grossWages: string,
  federalWithholding: string,
  pretax = "0",
): PaycheckResponse {
  return {
    id,
    employer_id: employer.id,
    employer,
    pay_date: date,
    gross_wages: grossWages,
    bonus: "0",
    taxable_wages: String(Number(grossWages) - Number(pretax)),
    federal_withholding: federalWithholding,
    social_security: "0",
    medicare: "0",
    total_taxes_withheld: federalWithholding,
    total_pretax_deductions: pretax,
    total_posttax_deductions: "0",
    net_pay: String(Number(grossWages) - Number(pretax) - Number(federalWithholding)),
    notes: null,
  };
}

const snapshot: BrowserSnapshot = {
  employers: [employerOne, employerTwo],
  pensions: [],
  non_taxable_income: [],
  config: {
    filing_status: "single",
    num_children: 0,
    age_65_plus: false,
    use_standard_deduction: true,
    itemized_deduction_amount: "0",
    w2_pay_frequency: "biweekly",
  },
  paychecks: [
    paycheck(1, employerOne, "2026-05-29", "2100", "160", "100"),
    paycheck(2, employerOne, "2026-06-12", "2100", "160", "100"),
    paycheck(3, employerTwo, "2026-06-05", "1200", "90"),
    paycheck(4, employerTwo, "2026-06-19", "1500", "90"),
    paycheck(5, employerTwo, "2025-06-19", "9000", "90"),
  ],
};
const midyear = {
  tax_year: 2026,
  as_of_date: "2026-06-12",
  filing_status: "single",
  remaining_pay_periods: 2,
  remaining_pension_periods: 0,
  remaining_non_taxable_periods: 0,
  target_refund: "1200",
} as const;

describe("midyear W-4", () => {
  it("includes fixed paychecks once and projects wages and withholding independently by employer", () => {
    const plan = optimizeMidyearW4(midyear, snapshot);
    expect(plan.total_w2_income).toBe("13500.00");
    expect(plan.ytd_summary.ytd_total_federal_withholding).toBe("410.00");
    expect(plan.projection_summary.projected_remaining_w2_withholding).toBe("590.00");
    expect(plan.projection_summary.projected_annual_w2_withholding).toBe("1000.00");
    const annualByEmployer = new Map(
      plan.w4_recommendations.map(({ employer_name, expected_annual_withholding }) => [
        employer_name,
        Number(expected_annual_withholding),
      ]),
    );
    expect(annualByEmployer.size).toBe(2);
    expect(annualByEmployer.get("Example (#1)")).toBeGreaterThanOrEqual(320);
    expect(annualByEmployer.get("Example (#2)")).toBeGreaterThanOrEqual(180);
    expect(plan.projected_total_withholding).toBe("1200.00");
    expect(plan.withholding_target_difference).toBe("0.00");
    expect(plan.target_attainable).toBeUndefined();
  });

  it("stops extrapolating pay after an employer ends", () => {
    const plan = optimizeMidyearW4(midyear, {
      ...snapshot,
      employers: [{ ...employerOne, end_date: "2026-06-12" }, employerTwo],
    });
    expect(plan.total_w2_income).toBe("9300.00");
    expect(plan.w4_recommendations.map(({ employer_name }) => employer_name)).toEqual([
      "Example (#2)",
    ]);
    expect(plan.projection_summary.projected_annual_w2_withholding).toBe("680.00");
  });

  it("uses a confirmed monthly check that falls before a mid-month employment end", () => {
    const ending = { ...employerOne, end_date: "2026-12-20" };
    const records = {
      ...snapshot,
      employers: [ending],
      paychecks: [
        paycheck(1, ending, "2026-10-10", "4000", "0"),
        paycheck(2, ending, "2026-11-10", "4000", "0"),
      ],
    };
    const inputs = {
      ...midyear,
      as_of_date: "2026-11-30",
      w2_pay_frequency: "monthly",
      remaining_pay_periods: 1,
    } as const;
    expect(optimizeMidyearW4(inputs, records).total_w2_income).toBe("12000.00");
    expect(
      optimizeMidyearW4({ ...inputs, remaining_pay_periods_is_manual: false }, records)
        .total_w2_income,
    ).toBe("12000.00");
    expect(
      optimizeMidyearW4(
        { ...inputs, remaining_pay_periods_is_manual: false },
        {
          ...records,
          paychecks: [records.paychecks[0], { ...records.paychecks[1], pay_date: "2026-11-12" }],
        },
      ).total_w2_income,
    ).toBe("8000.00");
    expect(
      optimizeMidyearW4(inputs, {
        ...records,
        paychecks: [...records.paychecks, paycheck(3, ending, "2026-12-10", "4000", "0")],
      }).ytd_summary.remaining_w2_pay_periods,
    ).toBe(0);
  });

  it("splits a five-cent adjustment across jobs with two and three remaining checks", () => {
    const ending = { ...employerOne, end_date: "2026-11-30" };
    const plan = optimizeMidyearW4(
      {
        ...midyear,
        as_of_date: "2026-09-30",
        w2_pay_frequency: "monthly",
        remaining_pay_periods: 3,
        target_refund: "31.71",
      },
      {
        ...snapshot,
        employers: [ending, employerTwo],
        paychecks: [
          paycheck(1, ending, "2026-09-30", "1500", "0"),
          paycheck(2, employerTwo, "2026-09-30", "1000", "0"),
        ],
      },
    );
    expect(plan.projected_total_withholding).toBe("31.71");
    expect(plan.withholding_target_difference).toBe("0.00");
    expect(
      plan.w4_recommendations.map(({ step4c_extra_withholding }) => step4c_extra_withholding),
    ).toEqual(["0.01", "0.01"]);
  });

  it("keeps actual records and recommends no changes at year end", () => {
    const plan = optimizeMidyearW4({ ...midyear, as_of_date: "2026-12-31" }, snapshot);
    expect(plan.ytd_summary.remaining_w2_pay_periods).toBe(0);
    expect(plan.total_w2_income).toBe("6900.00");
    expect(plan.projection_summary.projected_remaining_w2_withholding).toBe("0.00");
    expect(plan.w4_recommendations).toEqual([]);
  });
});

it("limits an estimated new job to pay periods after the start date", () => {
  const plan = optimizeMidyearW4(
    {
      ...midyear,
      as_of_date: "2026-10-01",
      w2_pay_frequency: "monthly",
      remaining_pay_periods: 3,
      employer_overrides: [
        { employer_id: employerOne.id, expected_remaining_gross_per_paycheck: "3000" },
      ],
    },
    {
      ...snapshot,
      employers: [{ ...employerOne, start_date: "2026-12-01", end_date: null }],
      paychecks: [],
    },
  );
  expect(Number(plan.total_w2_income)).toBe(3000);
  expect(plan.ytd_summary.remaining_pay_periods).toBe(1);
});

it("rejects a new pension estimate beyond the final pay period", () => {
  expect(() =>
    optimizeMidyearW4(
      {
        ...midyear,
        as_of_date: "2026-12-31",
        expected_remaining_pension_taxable: "10000",
      },
      snapshot,
    ),
  ).toThrow(/remaining pension/i);
});

it("requires some income evidence before offering a plan", () => {
  expect(() =>
    optimizeMidyearW4(midyear, {
      ...snapshot,
      employers: [],
      paychecks: [],
    }),
  ).toThrow(/income record|wage estimate/i);
});

it("credits expected withholding on other income before recommending extra wage withholding", () => {
  const inputs = {
    ...single,
    total_annual_w2_income: "78000",
    other_annual_income: "20000",
  };
  const without = optimizeW4(inputs);
  const withPensionWithholding = optimizeW4({ ...inputs, other_annual_withholding: "2600" });
  expect(Number(without.w4_recommendations[0].step4c_extra_withholding)).toBeCloseTo(169.24, 2);
  expect(Number(withPensionWithholding.w4_recommendations[0].step4c_extra_withholding)).toBeCloseTo(
    69.24,
    2,
  );
  expect(Number(withPensionWithholding.projected_total_withholding)).toBeCloseTo(
    Number(without.projected_total_withholding),
    2,
  );
});

it("can reach a cent-level target by allocating the adjustment to the job with matching pay periods", () => {
  const endingInNovember = { ...employerOne, end_date: "2026-11-30" };
  const plan = optimizeMidyearW4(
    {
      ...midyear,
      as_of_date: "2026-09-30",
      w2_pay_frequency: "monthly",
      remaining_pay_periods: 3,
      target_refund: "131.69",
    },
    {
      ...snapshot,
      employers: [endingInNovember, employerTwo],
      paychecks: [
        paycheck(1, endingInNovember, "2026-09-30", "2000", "0"),
        paycheck(2, employerTwo, "2026-09-30", "1000", "0"),
      ],
    },
  );

  expect(Number(plan.projected_total_withholding)).toBe(131.69);
  expect(plan.withholding_target_difference).toBe("0.00");
});

it("rejects additional pension income when all remaining periods are already booked", () => {
  expect(() =>
    optimizeMidyearW4(
      {
        ...midyear,
        as_of_date: "2026-10-31",
        expected_remaining_pension_taxable: "8000",
        remaining_pension_periods: 2,
      },
      {
        ...snapshot,
        pensions: ["2026-11-30", "2026-12-31"].map((pay_date, index) => ({
          id: index + 1,
          pay_date,
          gross_amount: "1000",
          pretax_deductions: "0",
          posttax_deductions: "0",
          taxable_amount: "1000",
          federal_withholding: "100",
          net_amount: "900",
          source_description: "Example pension",
          notes: null,
          created_at: "2026-10-31T00:00:00.000Z",
          updated_at: "2026-10-31T00:00:00.000Z",
        })),
      },
    ),
  ).toThrow(/remaining pension/i);
});

it("uses each employer cadence for projected wages and W-4 annualization", () => {
  const monthly = { ...employerOne, name: "Example Monthly" };
  const weekly = { ...employerTwo, name: "Example Weekly", pay_frequency: "weekly" as const };
  const input = {
    ...midyear,
    as_of_date: "2026-11-30",
    w2_pay_frequency: "monthly" as const,
    remaining_pay_periods: 4,
    remaining_pay_periods_is_manual: false,
  };
  const records = {
    ...snapshot,
    employers: [monthly, weekly],
    paychecks: [
      paycheck(1, monthly, "2026-10-10", "4000", "0"),
      paycheck(2, monthly, "2026-11-10", "4000", "0"),
      paycheck(3, weekly, "2026-11-20", "1000", "0"),
      paycheck(4, weekly, "2026-11-27", "1000", "0"),
    ],
  };

  // December adds one $4,000 monthly check and four $1,000 Friday checks.
  const plan = optimizeMidyearW4(input, records);
  expect(plan.total_w2_income).toBe("18000.00");
  expect(
    plan.w4_recommendations.map(({ employer_name, expected_paychecks_per_year }) => ({
      employer_name,
      expected_paychecks_per_year,
    })),
  ).toEqual(
    expect.arrayContaining([
      { employer_name: "Example Monthly", expected_paychecks_per_year: 12 },
      { employer_name: "Example Weekly", expected_paychecks_per_year: 52 },
    ]),
  );
  expect(suggestMidyearPeriods(input, records, input.as_of_date).remaining_pay_periods).toBe(4);
  expect(
    optimizeMidyearW4(
      { ...input, remaining_pay_periods: 2, remaining_pay_periods_is_manual: true },
      records,
    ).total_w2_income,
  ).toBe("16000.00");
});

it.each([
  { pensionIncome: "0", booked: false, expectedWithholding: "0.00" },
  { pensionIncome: "500", booked: false, expectedWithholding: "50.00" },
  { pensionIncome: "100", booked: true, expectedWithholding: "10.00" },
])(
  "projects withholding consistently with a $pensionIncome pension estimate (booked=$booked)",
  ({ pensionIncome, booked, expectedWithholding }) => {
    const previousPayment = {
      id: 1,
      pay_date: "2026-10-15",
      gross_amount: "1000",
      pretax_deductions: "0",
      posttax_deductions: "0",
      taxable_amount: "1000",
      federal_withholding: "100",
      net_amount: "900",
      source_description: "Example pension",
      notes: null,
      created_at: "2026-10-15",
      updated_at: "2026-10-15",
    };
    const futurePayment = {
      ...previousPayment,
      id: 2,
      pay_date: "2026-11-15",
      gross_amount: "100",
      taxable_amount: "100",
      federal_withholding: "10",
      net_amount: "90",
    };
    const plan = optimizeMidyearW4(
      {
        ...midyear,
        as_of_date: "2026-10-31",
        remaining_pay_periods: 0,
        remaining_pension_periods: 2,
        expected_remaining_pension_taxable: pensionIncome,
      },
      {
        ...snapshot,
        employers: [],
        paychecks: [],
        pensions: booked ? [previousPayment, futurePayment] : [previousPayment],
      },
    );

    expect(plan.ytd_summary.ytd_pension_federal_withholding).toBe("100.00");
    expect(plan.projection_summary.projected_remaining_pension_withholding).toBe(
      expectedWithholding,
    );
  },
);
