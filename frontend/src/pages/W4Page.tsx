import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { apiClient } from "../lib/api/client";
import type {
  EmployerRemainingOverride,
  FilingStatus,
  MidYearDBW4OptimizeRequest,
  MidYearPeriodSuggestionRequest,
  MidYearW4OptimizeResponse,
  W2PayFrequency,
  W4OptimizeRequest,
  W4OptimizeResponse,
  WithholdingCalcRequest,
} from "../lib/api/types";
import { FILING_STATUSES } from "../lib/constants";
import { useAppConfig } from "../lib/hooks";
import { formatCurrency, parseDecimalString } from "../lib/money";

import { selectedTaxYear, taxYears } from "../lib/taxYears";

const PAY_FREQUENCIES = [
  { value: "weekly", label: "Weekly (52×/yr)" },
  { value: "biweekly", label: "Biweekly (26×/yr)" },
  { value: "semimonthly", label: "Semi-monthly (24×/yr)" },
  { value: "monthly", label: "Monthly (12×/yr)" },
];

const frequencyToCount = (freq: string): number =>
  ({ weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 })[freq] ?? 26;

// ---------------------------------------------------------------------------
// W-4 optimizer result display
// ---------------------------------------------------------------------------

const SeparateFilingDeductionHint = () => (
  <p className="helper-text">
    If your spouse itemizes on a separate federal return, choose itemized deductions even if your
    amount is $0. See <a href="https://www.irs.gov/publications/p501">IRS Publication 501</a>.
  </p>
);

const W4ResultCard = ({ result }: { result: W4OptimizeResponse }) => (
  <div className="card result-card">
    <h3 className="card-title">W-4 Optimization — {result.year}</h3>

    <div className="result-grid mb-4">
      <div className="result-row">
        <span>Estimated federal income tax</span>
        <strong>{formatCurrency(parseDecimalString(result.estimated_tax_liability))}</strong>
      </div>
      <div className="result-row">
        <span>Target federal income tax withholding</span>
        <strong>{formatCurrency(parseDecimalString(result.target_total_withholding))}</strong>
      </div>
      {result.projected_total_withholding !== undefined && (
        <div className="result-row">
          <span>Projected withholding with this plan</span>
          <strong>{formatCurrency(parseDecimalString(result.projected_total_withholding))}</strong>
        </div>
      )}
      <div className="result-row result-divider">
        <span>Adjustment from modeled baseline</span>
        <strong
          className={
            parseDecimalString(result.adjustment_needed) > 0
              ? "text-owed"
              : parseDecimalString(result.adjustment_needed) < 0
                ? "text-refund"
                : ""
          }
        >
          {formatCurrency(Math.abs(parseDecimalString(result.adjustment_needed)))}
        </strong>
      </div>
      <div className="result-row">
        <span>Direction</span>
        <strong
          className={
            parseDecimalString(result.adjustment_needed) > 0
              ? "text-owed"
              : parseDecimalString(result.adjustment_needed) < 0
                ? "text-refund"
                : ""
          }
        >
          {parseDecimalString(result.adjustment_needed) > 0
            ? "Need to withhold more from W-2 paychecks"
            : parseDecimalString(result.adjustment_needed) < 0
              ? "Target is below the modeled baseline"
              : "Target matches the modeled baseline"}
        </strong>
      </div>
    </div>

    {result.target_attainable === false &&
      parseDecimalString(result.withholding_target_difference) !== 0 && (
        <p role="status" className="helper-text">
          Projected withholding differs from the target by{" "}
          {formatCurrency(Math.abs(parseDecimalString(result.withholding_target_difference)))}.
        </p>
      )}
    <p className="helper-text">
      This plan adjusts federal income tax withholding on W-2 paychecks. It includes taxable pension
      income and excludes Additional Medicare Tax and the credit for any Additional Medicare Tax
      withheld. See <a href="https://www.irs.gov/instructions/i8959">IRS Form 8959 instructions</a>.
    </p>

    {result.w4_recommendations.map((rec) => (
      <div key={rec.employer_name} className="w4-rec-card">
        <h4 className="w4-rec-title">{rec.employer_name}</h4>

        <div className="w4-steps">
          <div className="w4-step">
            <span className="w4-step-label">Step 2 — Multiple jobs</span>
            <span className="w4-step-value">
              {rec.step2_checkbox ? "Check the box" : "Leave blank"}
            </span>
            {rec.step2_note && <p className="w4-step-note">{rec.step2_note}</p>}
          </div>

          <div className="w4-step">
            <span className="w4-step-label">Step 3 — Dependents</span>
            <span className="w4-step-value">
              {formatCurrency(parseDecimalString(rec.step3_amount))}
            </span>
            {rec.step3_explanation && <p className="w4-step-note">{rec.step3_explanation}</p>}
          </div>

          <div className="w4-step">
            <span className="w4-step-label">Step 4a — Other income / pension</span>
            <span className="w4-step-value">
              {formatCurrency(parseDecimalString(rec.step4a_other_income))}
            </span>
            {rec.step4a_explanation && <p className="w4-step-note">{rec.step4a_explanation}</p>}
          </div>

          <div className="w4-step">
            <span className="w4-step-label">Step 4b — Deductions</span>
            <span className="w4-step-value">
              {formatCurrency(parseDecimalString(rec.step4b_deductions))}
            </span>
            {rec.step4b_explanation && <p className="w4-step-note">{rec.step4b_explanation}</p>}
          </div>

          <div className="w4-step result-highlight">
            <span className="w4-step-label">Step 4c — Extra per paycheck (W-2 only)</span>
            <span
              className={`w4-step-value ${
                parseDecimalString(rec.step4c_extra_withholding) > 0 ? "text-owed" : "text-refund"
              }`}
            >
              {formatCurrency(parseDecimalString(rec.step4c_extra_withholding))}
            </span>
            {rec.step4c_explanation && <p className="w4-step-note">{rec.step4c_explanation}</p>}
          </div>

          <div className="w4-step">
            <span className="w4-step-label">Expected annual withholding</span>
            <span className="w4-step-value">
              {formatCurrency(parseDecimalString(rec.expected_annual_withholding))}
            </span>
          </div>
        </div>
      </div>
    ))}

    {result.notes.length > 0 && (
      <ul className="result-notes">
        {result.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    )}
  </div>
);

// ---------------------------------------------------------------------------
// W-4 optimizer tab
// ---------------------------------------------------------------------------

const OptimizerTab = () => {
  const { config, isLoading: configLoading } = useAppConfig();
  const didInitialSync = useRef(false);

  const [fields, setFields] = useState<W4OptimizeRequest>({
    total_annual_w2_income: "",
    paychecks_per_year: 26,
    filing_status: config.filing_status,
    num_children: config.num_children,
    age_65_plus: config.age_65_plus,
    other_annual_income: "0",
    other_annual_withholding: "0",
    use_standard_deduction: config.use_standard_deduction,
    itemized_deductions: config.itemized_deduction_amount,
    target_refund: "0",
    year: selectedTaxYear,
  });

  const [payFreq, setPayFreq] = useState<W2PayFrequency>(() => config.w2_pay_frequency);

  // Sync profile fields from DB config once it loads (no-op if already cached at mount)
  useEffect(() => {
    if (!configLoading && !didInitialSync.current) {
      didInitialSync.current = true;
      setPayFreq(config.w2_pay_frequency);
      setFields((prev) => ({
        ...prev,
        filing_status: config.filing_status,
        num_children: config.num_children,
        age_65_plus: config.age_65_plus,
        use_standard_deduction: config.use_standard_deduction,
        itemized_deductions: config.itemized_deduction_amount,
        paychecks_per_year: frequencyToCount(config.w2_pay_frequency),
      }));
    }
  }, [
    configLoading,
    config.filing_status,
    config.num_children,
    config.age_65_plus,
    config.use_standard_deduction,
    config.itemized_deduction_amount,
    config.w2_pay_frequency,
  ]);

  const mutation = useMutation({
    mutationFn: (data: W4OptimizeRequest) => apiClient.optimizeW4(data),
  });

  const set = <K extends keyof W4OptimizeRequest>(key: K, val: W4OptimizeRequest[K]) =>
    setFields((prev) => ({ ...prev, [key]: val }));

  return (
    <div className="tab-panel">
      <div className="panel-header">
        <h2 className="panel-title">W-4 Optimizer</h2>
      </div>

      <form
        className="card income-form mb-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate(fields);
        }}
      >
        <div className="form-grid">
          <label className="form-label">
            Tax year
            <select
              className="form-input"
              value={fields.year}
              onChange={(e) => set("year", Number(e.target.value))}
            >
              {taxYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>

          <label className="form-label">
            Filing status
            <select
              className="form-input"
              value={fields.filing_status}
              onChange={(e) => set("filing_status", e.target.value as FilingStatus)}
            >
              {FILING_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>

          <label className="form-label">
            Annual federal taxable W-2 wages
            <input
              type="number"
              step="0.01"
              min="0"
              className="form-input"
              value={fields.total_annual_w2_income}
              onChange={(e) => set("total_annual_w2_income", e.target.value)}
              required
              placeholder="0.00"
            />
          </label>

          <label className="form-label">
            Pay frequency
            <select
              className="form-input"
              value={payFreq}
              onChange={(e) => {
                setPayFreq(e.target.value as W2PayFrequency);
                set("paychecks_per_year", frequencyToCount(e.target.value));
              }}
            >
              {PAY_FREQUENCIES.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>

          <label className="form-label">
            Annual pension / other taxable income
            <input
              type="number"
              step="0.01"
              min="0"
              className="form-input"
              value={fields.other_annual_income}
              onChange={(e) => set("other_annual_income", e.target.value)}
              placeholder="0.00"
            />
          </label>

          <label className="form-label">
            Expected federal withholding on pension or other income
            <input
              type="number"
              step="0.01"
              min="0"
              className="form-input"
              value={fields.other_annual_withholding}
              onChange={(e) => set("other_annual_withholding", e.target.value)}
              placeholder="0.00"
            />
          </label>

          <label className="form-label">
            Qualifying children
            <input
              type="number"
              min="0"
              max="20"
              className="form-input"
              value={fields.num_children}
              onChange={(e) => set("num_children", Number(e.target.value))}
            />
          </label>

          <label
            className="form-label"
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <input
              type="checkbox"
              checked={fields.age_65_plus ?? false}
              onChange={(e) => set("age_65_plus", e.target.checked)}
            />
            Age 65+
          </label>

          <label className="form-label">
            Deduction method
            <select
              className="form-input"
              value={fields.use_standard_deduction ? "standard" : "itemized"}
              onChange={(e) => set("use_standard_deduction", e.target.value === "standard")}
            >
              <option value="standard">Standard deduction</option>
              <option value="itemized">Itemized deductions</option>
            </select>
          </label>
          {!fields.use_standard_deduction && (
            <label className="form-label">
              Itemized deductions
              <input
                type="number"
                step="0.01"
                min="0"
                className="form-input"
                value={fields.itemized_deductions}
                onChange={(e) => set("itemized_deductions", e.target.value)}
                placeholder="0.00"
              />
            </label>
          )}

          <div>
            <label className="form-label">
              Available pay before federal income tax (optional)
              <input
                type="number"
                step="0.01"
                min="0"
                className="form-input"
                aria-describedby="w4-available-pay"
                value={fields.available_pay_per_paycheck ?? ""}
                onChange={(e) => set("available_pay_per_paycheck", e.target.value)}
              />
            </label>
            <p id="w4-available-pay" className="helper-text">
              Per paycheck, after Social Security, Medicare, and other payroll deductions.
            </p>
          </div>

          <label className="form-label">
            Target refund (0 = break even)
            <input
              type="number"
              step="0.01"
              className="form-input"
              value={fields.target_refund}
              onChange={(e) => set("target_refund", e.target.value)}
              placeholder="0.00"
            />
          </label>
        </div>

        {fields.filing_status === "married_filing_separately" && <SeparateFilingDeductionHint />}
        {mutation.isError && <p className="form-error">{mutation.error.message}</p>}

        <button type="submit" className="btn-primary mt-2" disabled={mutation.isPending}>
          {mutation.isPending ? "Optimizing…" : "Optimize W-4"}
        </button>
      </form>

      {mutation.data && <W4ResultCard result={mutation.data} />}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Mid-year optimizer tab
// ---------------------------------------------------------------------------

const MidYearResultDetails = ({ result }: { result: MidYearW4OptimizeResponse }) => {
  const sumDecimals = (values: string[]) =>
    values.reduce((total, value) => total + parseDecimalString(value), 0);

  const ytdPension = parseDecimalString(result.ytd_summary.ytd_pension_taxable);
  const remainingPension = parseDecimalString(
    result.projection_summary.projected_remaining_pension_taxable,
  );
  const annualPension = parseDecimalString(
    result.projection_summary.projected_full_year_pension_taxable,
  );
  const ytdNonTaxable = parseDecimalString(result.ytd_summary.ytd_non_taxable_income);
  const annualNonTaxable = parseDecimalString(
    result.projection_summary.projected_full_year_non_taxable_income,
  );
  const remainingNonTaxable = annualNonTaxable - ytdNonTaxable;

  const ytdW2Gross = sumDecimals(
    result.ytd_summary.employers.map((employer) => employer.ytd_gross),
  );
  const projectedAnnualW2Gross = sumDecimals(
    result.ytd_summary.employers.map((employer) => employer.projected_annual_gross),
  );
  const projectedRemainingW2Gross = projectedAnnualW2Gross - ytdW2Gross;
  const ytdW2Pretax = sumDecimals(
    result.ytd_summary.employers.map((employer) => employer.ytd_pretax_deductions),
  );

  const ytdW2Withholding =
    parseDecimalString(result.ytd_summary.ytd_total_federal_withholding) -
    parseDecimalString(result.ytd_summary.ytd_pension_federal_withholding);
  const ytdPensionWithholding = parseDecimalString(
    result.ytd_summary.ytd_pension_federal_withholding,
  );
  const projectedRemainingW2Withholding = parseDecimalString(
    result.projection_summary.projected_remaining_w2_withholding,
  );
  const remainingPensionWithholding = parseDecimalString(
    result.projection_summary.projected_remaining_pension_withholding,
  );
  const annualW2Withholding = parseDecimalString(
    result.projection_summary.projected_annual_w2_withholding,
  );
  const annualPensionWithholding = parseDecimalString(
    result.projection_summary.projected_annual_pension_withholding,
  );
  const annualTotalWithholding = parseDecimalString(
    result.projection_summary.projected_annual_total_withholding,
  );
  const estimatedTaxLiability = parseDecimalString(result.estimated_tax_liability);
  const projectedTaxBalance = annualTotalWithholding - estimatedTaxLiability;
  const projectedTaxBalanceLabel =
    projectedTaxBalance >= 0 ? "Income tax surplus" : "Income tax shortfall";
  const projectedTaxBalanceClass = projectedTaxBalance >= 0 ? "text-refund" : "text-owed";

  return (
    <div className="card result-card mt-2">
      <h3 className="card-title">Year-to-Date Summary</h3>

      <div className="result-grid mb-4">
        <div className="result-row">
          <span>As-of date</span>
          <strong>{result.ytd_summary.as_of_date ?? "All records for tax year"}</strong>
        </div>
        <div className="result-row">
          <span>Remaining periods in use</span>
          <strong>
            W-2 {result.ytd_summary.remaining_w2_pay_periods} • Pension{" "}
            {result.ytd_summary.remaining_pension_periods} • Non-taxable{" "}
            {result.ytd_summary.remaining_non_taxable_periods}
          </strong>
        </div>
        <div className="result-row">
          <span>YTD total federal withholding</span>
          <strong>
            {formatCurrency(parseDecimalString(result.ytd_summary.ytd_total_federal_withholding))}
          </strong>
        </div>
      </div>

      <h4 className="w4-rec-title">W-2 Projection Summary</h4>
      <div className="result-grid mb-4">
        <div className="result-row">
          <span>YTD W-2 gross</span>
          <strong>{formatCurrency(ytdW2Gross)}</strong>
        </div>
        <div className="result-row">
          <span>YTD W-2 pretax deductions</span>
          <strong>{formatCurrency(ytdW2Pretax)}</strong>
        </div>
        <div className="result-row">
          <span>Projected remaining W-2 gross</span>
          <strong>{formatCurrency(projectedRemainingW2Gross)}</strong>
        </div>
        <div className="result-row result-divider">
          <span>Projected annual W-2 gross</span>
          <strong>{formatCurrency(projectedAnnualW2Gross)}</strong>
        </div>
        <div className="result-row">
          <span>YTD W-2 withholding</span>
          <strong>{formatCurrency(ytdW2Withholding)}</strong>
        </div>
        <div className="result-row">
          <span>Projected remaining W-2 withholding</span>
          <strong>{formatCurrency(projectedRemainingW2Withholding)}</strong>
        </div>
        <div className="result-row result-divider">
          <span>Projected annual W-2 withholding</span>
          <strong>{formatCurrency(annualW2Withholding)}</strong>
        </div>
      </div>

      {result.ytd_summary.employers.length === 0 ? (
        <p className="helper-text">
          No paycheck records found for the selected year and as-of date.
        </p>
      ) : (
        <div className="midyear-grid mb-4">
          {result.ytd_summary.employers.map((employer) => (
            <article key={employer.employer_id} className="w4-rec-card midyear-employer-card">
              <h5 className="midyear-employer-title">{employer.employer_name}</h5>
              <p className="helper-text midyear-meta">
                Paychecks recorded: {employer.paychecks_recorded}
              </p>
              <div className="equation-grid">
                <div className="equation-cell">
                  <span>YTD gross</span>
                  <strong>{formatCurrency(parseDecimalString(employer.ytd_gross))}</strong>
                </div>
                <div className="equation-operator">+</div>
                <div className="equation-cell">
                  <span>Projected remaining</span>
                  <strong>
                    {formatCurrency(parseDecimalString(employer.projected_remaining_gross))}
                  </strong>
                </div>
                <div className="equation-operator">=</div>
                <div className="equation-cell equation-total">
                  <span>Projected annual gross</span>
                  <strong>
                    {formatCurrency(parseDecimalString(employer.projected_annual_gross))}
                  </strong>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      <h4 className="w4-rec-title">Pension Projection Summary</h4>
      <div className="equation-grid mb-4">
        <div className="equation-cell">
          <span>YTD pension taxable</span>
          <strong>{formatCurrency(ytdPension)}</strong>
        </div>
        <div className="equation-operator">+</div>
        <div className="equation-cell">
          <span>Projected remaining pension</span>
          <strong>{formatCurrency(remainingPension)}</strong>
        </div>
        <div className="equation-operator">=</div>
        <div className="equation-cell equation-total">
          <span>Projected full-year pension</span>
          <strong>{formatCurrency(annualPension)}</strong>
        </div>
      </div>

      <h4 className="w4-rec-title">Non-taxable Projection Summary</h4>
      <div className="equation-grid mb-4">
        <div className="equation-cell">
          <span>YTD non-taxable income</span>
          <strong>{formatCurrency(ytdNonTaxable)}</strong>
        </div>
        <div className="equation-operator">+</div>
        <div className="equation-cell">
          <span>Projected remaining non-taxable</span>
          <strong>{formatCurrency(remainingNonTaxable)}</strong>
        </div>
        <div className="equation-operator">=</div>
        <div className="equation-cell equation-total">
          <span>Projected full-year non-taxable</span>
          <strong>{formatCurrency(annualNonTaxable)}</strong>
        </div>
      </div>

      <h4 className="w4-rec-title">W-2 Federal Withholding Projection</h4>
      <div className="equation-grid mb-4">
        <div className="equation-cell">
          <span>YTD federal withholding</span>
          <strong>{formatCurrency(ytdW2Withholding)}</strong>
        </div>
        <div className="equation-operator">+</div>
        <div className="equation-cell">
          <span>Projected remaining</span>
          <strong>{formatCurrency(projectedRemainingW2Withholding)}</strong>
        </div>
        <div className="equation-operator">=</div>
        <div className="equation-cell equation-total">
          <span>Projected annual</span>
          <strong>{formatCurrency(annualW2Withholding)}</strong>
        </div>
      </div>

      <h4 className="w4-rec-title">Pension Federal Withholding Projection</h4>
      <div className="equation-grid mb-4">
        <div className="equation-cell">
          <span>YTD federal withholding</span>
          <strong>{formatCurrency(ytdPensionWithholding)}</strong>
        </div>
        <div className="equation-operator">+</div>
        <div className="equation-cell">
          <span>Projected remaining</span>
          <strong>{formatCurrency(remainingPensionWithholding)}</strong>
        </div>
        <div className="equation-operator">=</div>
        <div className="equation-cell equation-total">
          <span>Projected annual</span>
          <strong>{formatCurrency(annualPensionWithholding)}</strong>
        </div>
      </div>

      <h4 className="w4-rec-title">Projected Total Federal Withholding</h4>
      <div
        className="result-row"
        style={{ fontSize: "1.1em", fontWeight: "bold", padding: "0.75rem 0" }}
      >
        <span>W-2 + Pension</span>
        <strong className="text-good">{formatCurrency(annualTotalWithholding)}</strong>
      </div>

      <h4 className="w4-rec-title" style={{ marginTop: "1.5rem" }}>
        Projected Federal Income Tax
      </h4>
      <div className="equation-grid mb-4">
        <div className="equation-cell">
          <span>Projected annual income tax withholding</span>
          <strong>{formatCurrency(annualTotalWithholding)}</strong>
        </div>
        <div className="equation-operator">−</div>
        <div className="equation-cell">
          <span>Estimated annual income tax liability</span>
          <strong>{formatCurrency(estimatedTaxLiability)}</strong>
        </div>
        <div className="equation-operator">=</div>
        <div className="equation-cell equation-total">
          <span>{projectedTaxBalanceLabel}</span>
          <strong className={projectedTaxBalanceClass}>
            {formatCurrency(Math.abs(projectedTaxBalance))}
          </strong>
        </div>
      </div>
      <p className="helper-text">
        This projection uses current withholding patterns. It excludes Additional Medicare Tax and
        any credit for Additional Medicare Tax withheld.
      </p>

      {result.assumptions.length > 0 && (
        <>
          <h4 className="w4-rec-title">Assumptions</h4>
          <ul className="result-notes">
            {result.assumptions.map((assumption) => (
              <li key={assumption}>{assumption}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
};

const periodFields = [
  "remaining_pay_periods",
  "remaining_pension_periods",
  "remaining_non_taxable_periods",
] as const;
type PeriodField = (typeof periodFields)[number];

const MidYearTab = () => {
  type OverrideRow = EmployerRemainingOverride & { row_id: string };

  const createOverrideRow = (): OverrideRow => ({
    row_id: crypto.randomUUID(),
    employer_id: 0,
    expected_remaining_gross_per_paycheck: "",
  });

  const { config, isLoading: configLoading } = useAppConfig();
  const didInitialSync = useRef(false);

  const [fields, setFields] = useState<MidYearDBW4OptimizeRequest>(() => {
    return {
      tax_year: selectedTaxYear,
      filing_status: config.filing_status,
      remaining_pay_periods: 1,
      remaining_pay_periods_is_manual: false,
      remaining_pension_periods: 1,
      remaining_non_taxable_periods: 1,
      num_children: config.num_children,
      age_65_plus: config.age_65_plus,
      target_refund: "0",
      use_standard_deduction: config.use_standard_deduction,
      itemized_deductions: config.itemized_deduction_amount,
      employer_overrides: [],
    };
  });

  const [asOfDate, setAsOfDate] = useState("");
  const [expectedRemainingPensionTaxable, setExpectedRemainingPensionTaxable] = useState("");
  const [w2PayFrequency, setW2PayFrequency] = useState<W2PayFrequency>(
    () => config.w2_pay_frequency,
  );

  // Sync profile fields from DB config once it loads (no-op if already cached at mount)
  useEffect(() => {
    if (!configLoading && !didInitialSync.current) {
      didInitialSync.current = true;
      setW2PayFrequency(config.w2_pay_frequency);
      setFields((prev) => ({
        ...prev,
        filing_status: config.filing_status,
        num_children: config.num_children,
        age_65_plus: config.age_65_plus,
        use_standard_deduction: config.use_standard_deduction,
        itemized_deductions: config.itemized_deduction_amount,
      }));
    }
  }, [
    configLoading,
    config.filing_status,
    config.num_children,
    config.age_65_plus,
    config.use_standard_deduction,
    config.itemized_deduction_amount,
    config.w2_pay_frequency,
  ]);
  const [employerOverrides, setEmployerOverrides] = useState<OverrideRow[]>([]);

  const employersQuery = useQuery({
    queryKey: ["employers"],
    queryFn: apiClient.listEmployers,
  });

  const suggestionMutation = useMutation({
    mutationFn: (data: MidYearPeriodSuggestionRequest) => apiClient.suggestMidyearPeriods(data),
  });

  const mutation = useMutation({
    mutationFn: (data: MidYearDBW4OptimizeRequest) => apiClient.optimizeMidyearW4(data),
  });

  const set = useCallback(
    <K extends keyof MidYearDBW4OptimizeRequest>(key: K, val: MidYearDBW4OptimizeRequest[K]) => {
      setFields((prev) => ({ ...prev, [key]: val }));
    },
    [],
  );

  const suggestionVersion = useRef(0);
  const manualPeriodEdits = useRef(new Map<PeriodField, number>());
  const setPeriod = (key: PeriodField, value: number) => {
    manualPeriodEdits.current.set(key, suggestionVersion.current);
    setFields((prev) => ({
      ...prev,
      [key]: value,
      remaining_pay_periods_is_manual:
        key === "remaining_pay_periods" || prev.remaining_pay_periods_is_manual,
    }));
  };
  const fetchSuggestedPeriods = useCallback(
    async (preserveManual = false) => {
      const version = ++suggestionVersion.current;
      try {
        const suggestion = await suggestionMutation.mutateAsync({
          tax_year: fields.tax_year,
          as_of_date: asOfDate || undefined,
          w2_pay_frequency: w2PayFrequency,
        });

        if (version !== suggestionVersion.current) return;
        const updates: Partial<MidYearDBW4OptimizeRequest> = {};
        for (const key of periodFields) {
          const editedAt = manualPeriodEdits.current.get(key);
          if (editedAt !== undefined && (preserveManual || editedAt === version)) continue;
          updates[key] = suggestion[key];
          manualPeriodEdits.current.delete(key);
        }
        setFields((prev) => ({
          ...prev,
          ...updates,
          remaining_pay_periods_is_manual: !("remaining_pay_periods" in updates),
        }));
      } catch {
        // Keep the user’s current values if the date cannot be used.
      }
    },
    [asOfDate, fields.tax_year, suggestionMutation.mutateAsync, w2PayFrequency],
  );

  useEffect(() => {
    void fetchSuggestedPeriods(true);
  }, [fetchSuggestedPeriods]);

  return (
    <div className="tab-panel">
      <div className="panel-header">
        <h2 className="panel-title">Mid-Year W-4 Optimizer</h2>
      </div>

      <form
        className="card income-form mb-4"
        onSubmit={(e) => {
          e.preventDefault();
          const payload: MidYearDBW4OptimizeRequest = {
            ...fields,
            as_of_date: asOfDate || undefined,
            w2_pay_frequency: w2PayFrequency,
            expected_remaining_pension_taxable: expectedRemainingPensionTaxable || undefined,
            itemized_deductions: fields.use_standard_deduction
              ? "0"
              : (fields.itemized_deductions ?? "0"),
            employer_overrides: employerOverrides
              .filter(
                (override) =>
                  override.employer_id > 0 && override.expected_remaining_gross_per_paycheck !== "",
              )
              .map((override) => ({
                employer_id: override.employer_id,
                expected_remaining_gross_per_paycheck:
                  override.expected_remaining_gross_per_paycheck,
              })),
            remaining_pension_periods:
              fields.remaining_pension_periods ?? fields.remaining_pay_periods,
            remaining_non_taxable_periods:
              fields.remaining_non_taxable_periods ?? fields.remaining_pay_periods,
          };

          mutation.mutate(payload);
        }}
      >
        <p className="helper-text">
          Uses year-to-date entries stored in this browser, projects the remaining year, and
          recommends W-4 adjustments.
        </p>
        <p className="helper-text">
          Enter estimated payments you have yet to record for each income stream. A manual W-2 count
          can override inferred paydays within each employer's employment dates. Auto-suggest shows
          the largest count across employer schedules. Set an employer's frequency in Income.
        </p>

        <div className="midyear-autosuggest card">
          <div className="panel-header">
            <h3 className="panel-title">Auto-suggest Remaining Periods</h3>
          </div>
          <div className="midyear-override-row">
            <label className="form-label">
              Default W-2 pay frequency
              <select
                className="form-input"
                value={w2PayFrequency}
                onChange={(e) => {
                  suggestionVersion.current += 1;
                  setW2PayFrequency(e.target.value as W2PayFrequency);
                }}
              >
                {PAY_FREQUENCIES.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="midyear-autosuggest-action">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  void fetchSuggestedPeriods();
                }}
                disabled={suggestionMutation.isPending}
              >
                {suggestionMutation.isPending ? "Suggesting…" : "Auto-suggest"}
              </button>
            </div>
          </div>
        </div>

        <div className="form-grid">
          <label className="form-label">
            Tax year
            <select
              className="form-input"
              value={fields.tax_year}
              onChange={(e) => {
                suggestionVersion.current += 1;
                setAsOfDate("");
                set("tax_year", Number(e.target.value));
              }}
            >
              {taxYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>

          <label className="form-label">
            Filing status
            <select
              className="form-input"
              value={fields.filing_status}
              onChange={(e) => set("filing_status", e.target.value as FilingStatus)}
            >
              {FILING_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>

          <label className="form-label">
            As-of date (optional)
            <input
              type="date"
              className="form-input"
              value={asOfDate}
              min={`${fields.tax_year}-01-01`}
              max={`${fields.tax_year}-12-31`}
              onChange={(e) => {
                suggestionVersion.current += 1;
                setAsOfDate(e.target.value);
              }}
            />
          </label>

          <label className="form-label">
            Remaining W-2 pay periods
            <input
              type="number"
              min="0"
              className="form-input"
              value={fields.remaining_pay_periods}
              onChange={(e) => setPeriod("remaining_pay_periods", Number(e.target.value))}
              required
            />
          </label>

          <label className="form-label">
            Remaining pension periods (monthly typical)
            <input
              type="number"
              min="0"
              className="form-input"
              value={fields.remaining_pension_periods ?? fields.remaining_pay_periods}
              onChange={(e) => setPeriod("remaining_pension_periods", Number(e.target.value))}
              required
            />
          </label>

          <label className="form-label">
            Remaining non-taxable periods (monthly typical)
            <input
              type="number"
              min="0"
              className="form-input"
              value={fields.remaining_non_taxable_periods ?? fields.remaining_pay_periods}
              onChange={(e) => setPeriod("remaining_non_taxable_periods", Number(e.target.value))}
              required
            />
          </label>

          <label className="form-label">
            Qualifying children
            <input
              type="number"
              min="0"
              max="20"
              className="form-input"
              value={fields.num_children ?? 0}
              onChange={(e) => set("num_children", Number(e.target.value))}
            />
          </label>

          <label className="form-label">
            Target refund (0 = break even)
            <input
              type="number"
              step="0.01"
              className="form-input"
              value={fields.target_refund ?? "0"}
              onChange={(e) => set("target_refund", e.target.value)}
            />
          </label>

          <label
            className="form-label"
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <input
              type="checkbox"
              checked={fields.age_65_plus ?? false}
              onChange={(e) => set("age_65_plus", e.target.checked)}
            />
            Age 65+
          </label>

          <label className="form-label">
            Expected remaining pension taxable (optional)
            <input
              type="number"
              step="0.01"
              min="0"
              className="form-input"
              value={expectedRemainingPensionTaxable}
              onChange={(e) => setExpectedRemainingPensionTaxable(e.target.value)}
              placeholder="Auto-project from YTD if blank"
            />
          </label>

          <label
            className="form-label"
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <input
              type="checkbox"
              checked={fields.use_standard_deduction ?? true}
              onChange={(e) => set("use_standard_deduction", e.target.checked)}
            />
            Use standard deduction
          </label>

          {!(fields.use_standard_deduction ?? true) && (
            <label className="form-label">
              Itemized deductions
              <input
                type="number"
                step="0.01"
                min="0"
                className="form-input"
                value={fields.itemized_deductions ?? "0"}
                onChange={(e) => set("itemized_deductions", e.target.value)}
              />
            </label>
          )}
        </div>

        {fields.filing_status === "married_filing_separately" && <SeparateFilingDeductionHint />}

        <div className="midyear-override-section">
          <div className="panel-header">
            <h3 className="panel-title">Employer Gross Overrides (Optional)</h3>
          </div>
          <p className="helper-text">
            Override projected remaining gross per paycheck for a specific employer when YTD
            averages are not accurate.
          </p>

          {employersQuery.isError && (
            <p className="form-error">Unable to load employers for overrides.</p>
          )}

          {employerOverrides.map((override) => (
            <div key={override.row_id} className="midyear-override-row">
              <select
                className="form-input"
                value={override.employer_id}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  setEmployerOverrides((prev) =>
                    prev.map((row) =>
                      row.row_id === override.row_id ? { ...row, employer_id: value } : row,
                    ),
                  );
                }}
              >
                <option value={0}>Select employer</option>
                {(employersQuery.data ?? []).map((employer) => (
                  <option key={employer.id} value={employer.id}>
                    {employer.name}
                  </option>
                ))}
              </select>

              <input
                type="number"
                step="0.01"
                min="0"
                className="form-input"
                value={override.expected_remaining_gross_per_paycheck}
                onChange={(e) => {
                  const value = e.target.value;
                  setEmployerOverrides((prev) =>
                    prev.map((row) =>
                      row.row_id === override.row_id
                        ? {
                            ...row,
                            expected_remaining_gross_per_paycheck: value,
                          }
                        : row,
                    ),
                  );
                }}
                placeholder="Remaining gross/paycheck"
              />

              <button
                type="button"
                className="btn-ghost"
                onClick={() =>
                  setEmployerOverrides((prev) =>
                    prev.filter((row) => row.row_id !== override.row_id),
                  )
                }
              >
                Remove
              </button>
            </div>
          ))}

          <button
            type="button"
            className="btn-ghost"
            onClick={() => setEmployerOverrides((prev) => [...prev, createOverrideRow()])}
            disabled={employersQuery.isLoading}
          >
            Add employer override
          </button>
        </div>

        {mutation.isError && <p className="form-error">{mutation.error.message}</p>}

        <button
          type="submit"
          className="btn-primary mt-2"
          disabled={mutation.isPending || suggestionMutation.isPending}
        >
          {mutation.isPending ? "Optimizing…" : "Optimize Mid-Year W-4"}
        </button>
      </form>

      {mutation.data && (
        <>
          <MidYearResultDetails result={mutation.data} />
          <W4ResultCard result={mutation.data} />
        </>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Withholding calculator tab
// ---------------------------------------------------------------------------

const WithholdingTab = () => {
  const { config, isLoading: configLoading } = useAppConfig();
  const didInitialSync = useRef(false);

  const [fields, setFields] = useState<WithholdingCalcRequest>({
    gross_pay_per_paycheck: "",
    pay_frequency: config.w2_pay_frequency,
    filing_status: config.filing_status,
    multiple_jobs_checkbox: false,
    dependents_amount: "0",
    other_income_annual: "0",
    deductions_annual: "0",
    extra_withholding: "0",
    year: selectedTaxYear,
  });

  // Sync filing status from DB config once it loads (no-op if already cached at mount)
  useEffect(() => {
    if (!configLoading && !didInitialSync.current) {
      didInitialSync.current = true;
      setFields((prev) => ({
        ...prev,
        filing_status: config.filing_status,
        pay_frequency: config.w2_pay_frequency,
      }));
    }
  }, [configLoading, config.filing_status, config.w2_pay_frequency]);

  const mutation = useMutation({
    mutationFn: (data: WithholdingCalcRequest) => apiClient.calculateWithholding(data),
  });

  const set = <K extends keyof WithholdingCalcRequest>(key: K, val: WithholdingCalcRequest[K]) =>
    setFields((prev) => ({ ...prev, [key]: val }));

  return (
    <div className="tab-panel">
      <div className="panel-header">
        <h2 className="panel-title">Per-Paycheck Withholding Calculator</h2>
      </div>

      <form
        className="card income-form mb-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate(fields);
        }}
      >
        <p className="helper-text">
          Calculates withholding using the IRS Publication 15-T percentage method based on current
          W-4 settings.
        </p>

        <div className="form-grid">
          <label className="form-label">
            Tax year
            <select
              className="form-input"
              value={fields.year}
              onChange={(e) => set("year", Number(e.target.value))}
            >
              {taxYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>

          <label className="form-label">
            Federal taxable wages per paycheck
            <input
              type="number"
              step="0.01"
              min="0"
              className="form-input"
              value={fields.gross_pay_per_paycheck}
              onChange={(e) => set("gross_pay_per_paycheck", e.target.value)}
              required
              placeholder="0.00"
            />
          </label>

          <label className="form-label">
            Pay frequency
            <select
              className="form-input"
              value={fields.pay_frequency}
              onChange={(e) => set("pay_frequency", e.target.value)}
            >
              {PAY_FREQUENCIES.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>

          <label className="form-label">
            Filing status (W-4 Step 1)
            <select
              className="form-input"
              value={fields.filing_status}
              onChange={(e) => set("filing_status", e.target.value as FilingStatus)}
            >
              {FILING_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>

          <label className="form-label">
            Step 3 — Dependents amount
            <input
              type="number"
              step="0.01"
              min="0"
              className="form-input"
              value={fields.dependents_amount}
              onChange={(e) => set("dependents_amount", e.target.value)}
              placeholder="0.00"
            />
          </label>

          <label className="form-label">
            Step 4a — Other annual income
            <input
              type="number"
              step="0.01"
              min="0"
              className="form-input"
              value={fields.other_income_annual}
              onChange={(e) => set("other_income_annual", e.target.value)}
              placeholder="0.00"
            />
          </label>

          <label className="form-label">
            Step 4b — Annual deductions
            <input
              type="number"
              step="0.01"
              min="0"
              className="form-input"
              value={fields.deductions_annual}
              onChange={(e) => set("deductions_annual", e.target.value)}
              placeholder="0.00"
            />
          </label>

          <label className="form-label">
            Step 4c — Extra per paycheck
            <input
              type="number"
              step="0.01"
              min="0"
              className="form-input"
              value={fields.extra_withholding}
              onChange={(e) => set("extra_withholding", e.target.value)}
              placeholder="0.00"
            />
          </label>

          <label
            className="form-label"
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <input
              type="checkbox"
              checked={fields.multiple_jobs_checkbox}
              onChange={(e) => set("multiple_jobs_checkbox", e.target.checked)}
            />
            Step 2 — Multiple jobs checkbox
          </label>
        </div>

        {mutation.isError && <p className="form-error">{mutation.error.message}</p>}

        <button type="submit" className="btn-primary mt-2" disabled={mutation.isPending}>
          {mutation.isPending ? "Calculating…" : "Calculate withholding"}
        </button>
      </form>

      {mutation.data && (
        <div className="card result-card">
          <h3 className="card-title">Withholding Result</h3>
          <div className="result-grid">
            <div className="result-row result-highlight">
              <span>Withholding per paycheck</span>
              <strong>
                {formatCurrency(parseDecimalString(mutation.data.withholding_amount))}
              </strong>
            </div>
            <div className="result-row">
              <span>Federal taxable wages</span>
              <strong>{formatCurrency(parseDecimalString(mutation.data.gross_pay))}</strong>
            </div>
            <div className="result-row">
              <span>Annualized taxable wages</span>
              <strong>{formatCurrency(parseDecimalString(mutation.data.annualized_gross))}</strong>
            </div>
            <div className="result-row">
              <span>Annualized withholding</span>
              <strong>
                {formatCurrency(parseDecimalString(mutation.data.annualized_withholding))}
              </strong>
            </div>
            <div className="result-row">
              <span>Effective rate</span>
              <strong>{parseDecimalString(mutation.data.effective_rate).toFixed(2)}%</strong>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Page root
// ---------------------------------------------------------------------------

type W4Tab = "optimize" | "midyear" | "withholding";

export const W4Page = () => {
  const [tab, setTab] = useState<W4Tab>("optimize");

  return (
    <div className="page">
      <div className="tab-bar">
        <button
          type="button"
          className={`tab-btn${tab === "optimize" ? " active" : ""}`}
          onClick={() => setTab("optimize")}
        >
          W-4 Optimizer
        </button>
        <button
          type="button"
          className={`tab-btn${tab === "midyear" ? " active" : ""}`}
          onClick={() => setTab("midyear")}
        >
          Mid-Year Optimizer
        </button>
        <button
          type="button"
          className={`tab-btn${tab === "withholding" ? " active" : ""}`}
          onClick={() => setTab("withholding")}
        >
          Per-Paycheck Calculator
        </button>
      </div>

      {tab === "optimize" && <OptimizerTab />}
      {tab === "midyear" && <MidYearTab />}
      {tab === "withholding" && <WithholdingTab />}
    </div>
  );
};
