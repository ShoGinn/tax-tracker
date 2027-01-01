# Tax Tracker

Tax Tracker is a browser-based federal tax calculator and withholding planner for wages, pensions, and non-taxable household income. It stores records and settings in Dexie and runs the TypeScript calculations on the device. Cloudflare serves the app, code, and published tax tables.

> [!IMPORTANT]
> Results are estimates for planning. Use the applicable IRS forms and instructions for filing and payroll decisions.

## Workflows

- Enter W-2 paychecks, pension payments, and non-taxable income or import records from CSV. Review the import message for unrecognized headers before correcting the file.
- Calculate federal income tax and estimated payroll taxes with separate W-2 and pension pre-tax deductions, or reconcile recorded payments through today's local date. Reconciliation includes the full selected year for past years.
- Project the current year and compare scenarios for supported years.
- Estimate paycheck withholding and plan a full-year or mid-year W-4.
- Export and restore local JSON backups in Settings.

A new browser profile or site address starts with an empty database. Settings exports version 2 backups and can restore either version 1 format, including Railway exports. The Railway importer rounds nonnegative amounts to the nearest cent, rounding half a cent up. It rounds some deductions down when rounding up would make a valid paycheck's deductions exceed its pay. Signed adjustments require review before import. After choosing a backup, confirm the replacement in Settings. A confirmed restore replaces local records and settings. If a restore fails, those records and settings stay intact. Clearing site data removes the local working copy.

## Run locally

Use Node.js 26 and pnpm 11.

```bash
cd frontend
pnpm install --frozen-lockfile
pnpm dev
```

Open the address printed by Vite. Once the app and tax tables have loaded, calculations do not require an API. Opening or refreshing the app requires access to its hosted assets.

## Verify and deploy

```bash
just frontend-check
pnpm --dir frontend exec playwright install chromium
just frontend-test-e2e
just app
```

`just app` serves the built SPA through Wrangler's local Cloudflare runtime. Playwright also uses this runtime, including the SPA fallback and static headers.

GitHub Actions deploys the `tax-tracker` Worker after the required CI checks pass on a push to `main`. Add `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` to the repository's Actions secrets. Grant the CI token **Workers Scripts Write** for the account that owns the Worker and **Workers Routes Write** scoped only to the `shoginn.dev` zone. Wrangler uses the zone permission to apply the production routes. Use one production trigger for this Worker.

The workflow runs `pnpm --dir frontend run deploy`. The command checks that `VITE_BUILD_SHA` matches the checkout's full commit SHA before it audits frontend dependencies, builds the app, and deploys using [frontend/wrangler.jsonc](frontend/wrangler.jsonc). The **Profile & backup** page shows the short commit SHA of the deployed build.

For an authorized manual release, start from a clean checkout and confirm the account and production route. Pass the checkout's commit SHA to the build:

```bash
VITE_BUILD_SHA="$(git rev-parse HEAD)" pnpm --dir frontend run deploy
```

The browser build reads the shared tables in `tax-data/`. Install the Python verification tools with `uv sync --locked --dev` and run `just test` to compare the tables with IRS, SSA, and PSLmodels values. The Cloudflare deployment consists of `frontend/dist`. The Cloudflare build reads the production asset base path from `frontend/wrangler.jsonc` and uses it for browser routing and asset URLs. Keep the production route patterns aligned with that base path. Local development uses `/`.

## Calculation scope

Tax year 2025 and 2026 tables ship with this release. Select a year supported by the bundled data. State and local taxes, preferential investment tax rates, self-employment tax, refundable credits, and the enhanced senior deduction are outside the estimator's scope.

- The federal income tax balance subtracts estimated income tax after supported credits from federal income tax withholding. Payroll tax estimates are shown separately. The balance excludes the liability and withholding reconciliation calculated on [IRS Form 8959](https://www.irs.gov/instructions/i8959).
- Wages are entered before pre-tax deductions, with bonuses in their own field. The paycheck withholding calculator takes federal taxable wages for the pay period.
- The app estimates payroll taxes on aggregate gross W-2 wages. The estimate does not track separate spouses' Social Security caps or payroll-tax exemptions for individual benefits.
- Projections use recorded averages and each employer's schedule. Set an employer's pay frequency and end date in Income. Employers without a frequency use the profile default. For monthly wages, two recent regular checks on the same day of the month provide an estimated payday.
- CSV imports infer a new employer's start from its earliest imported paycheck. Use **Edit employer schedules** in Income to correct an older imported start date or confirm an inferred date so older imports leave it in place.
- W-4 plans show projected withholding and any remaining difference from the target. Enter the cash available before federal income tax withholding to model a payroll cap for a full-year plan. When payroll cash is unknown, an exact modeled match remains conditional. Edit an employer's end date in Income to bound mid-year pay periods.

See [IRS and SSA sources](docs/irs_data_sources.md) and the [annual data update process](docs/annual_tax_data_update.md). The files in [examples](examples) contain synthetic data.

## License

[MIT](LICENSE)
