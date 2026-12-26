import { readdirSync, readFileSync } from "node:fs";
import { type BrowserContext, expect, test as base } from "@playwright/test";

function watchStaticRequests(context: BrowserContext, appURL: string) {
  const { origin } = new URL(appURL);
  const assetTypes = new Map(
    readdirSync(new URL("../dist/assets", import.meta.url)).map((filename) => [
      `/assets/${filename}`,
      filename.endsWith(".css") ? "stylesheet" : "script",
    ]),
  );
  assetTypes.set("/favicon.svg", "image");
  const appRoutes = new Set([
    "/",
    "/income",
    "/taxes",
    "/projections",
    "/w4",
    "/imports",
    "/settings",
  ]);
  const unexpected: string[] = [];
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (!["http:", "https:"].includes(url.protocol)) return;
    const type = request.resourceType();
    const isAppNavigation =
      request.isNavigationRequest() &&
      appRoutes.has(url.pathname) &&
      context.pages().some((page) => page.mainFrame() === request.frame());
    if (
      request.method() !== "GET" ||
      url.origin !== origin ||
      url.search ||
      (!isAppNavigation && assetTypes.get(url.pathname) !== type)
    ) {
      unexpected.push(`${request.method()} ${type}`);
    }
  });
  return unexpected;
}

const test = base.extend<{ staticRequests: void }>({
  staticRequests: [
    async ({ context, baseURL }, use) => {
      if (!baseURL) throw new Error("The local app URL is required.");
      const unexpected = watchStaticRequests(context, baseURL);
      await use();
      expect(unexpected, "Only static app requests should leave the browser").toEqual([]);
    },
    { auto: true },
  ],
});

test.use({ timezoneId: "Pacific/Kiritimati" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-07-01T06:00:00Z"));
});

test("record income and run every calculation from the static app", async ({ page }) => {
  const app = await page.goto("/income");
  expect(app?.headers()["content-security-policy"]).toContain("connect-src 'none'");
  await expect(page.getByRole("heading", { name: "Income records" })).toBeVisible();
  await page.getByRole("button", { name: "+ Add paycheck" }).click();
  await page.getByRole("button", { name: "+ Add employer" }).click();
  await page.getByPlaceholder("Employer name").fill("Synthetic Employer");
  await page.getByRole("button", { name: "Add employer" }).click();
  await expect(page.getByRole("option", { name: "Synthetic Employer" })).toBeAttached();
  await page.getByLabel("Pay date").fill("2026-06-15");
  await page.getByLabel("Gross wages").fill("3000");
  await page.getByLabel("Fed. withholding").fill("300");
  await page.getByRole("button", { name: "Save paycheck" }).click();
  await expect(page.getByText("$3,000.00").first()).toBeVisible();

  await page.goto("/taxes");
  await page.getByLabel("Filing status").selectOption("single");
  await page.getByLabel("W-2 gross wages").fill("60000");
  await page.getByRole("button", { name: "Calculate taxes" }).click();
  await expect(page.getByText("$5,020.00", { exact: true }).first()).toBeVisible();
  await page.getByLabel("W-2 pre-tax deductions").fill("10000");
  await page.getByRole("button", { name: "Calculate taxes" }).click();
  await expect(page.getByText("$3,820.00", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("$4,590.00", { exact: true })).toBeVisible();

  await page.goto("/projections");
  await page.getByLabel("Expected W-2 gross wages").fill("60000");
  await page.getByRole("button", { name: "Project taxes" }).click();
  await expect(page.getByRole("heading", { name: "2026 Projection" })).toBeVisible();
  await page.getByRole("button", { name: "Year Comparison" }).click();
  await page.getByLabel("Base year W-2 gross").fill("60000");
  await page.getByLabel("Comparison year W-2 gross").fill("61000");
  await page.getByRole("button", { name: "Compare years" }).click();
  await expect(page.getByRole("heading", { name: /2025.*2026/ }).first()).toBeVisible();

  await page.goto("/w4");
  await page.getByLabel("Annual federal taxable W-2 wages").fill("78000");
  await page.getByLabel("Filing status").selectOption("single");
  await page.getByRole("button", { name: "Optimize W-4" }).click();
  await expect(page.getByText("Projected withholding with this plan")).toBeVisible();

  await page.getByRole("button", { name: "Mid-Year Optimizer", exact: true }).click();
  await page.getByRole("button", { name: "Optimize Mid-Year W-4" }).click();
  await expect(page.getByRole("heading", { name: "Year-to-Date Summary" })).toBeVisible();

  await page.getByRole("button", { name: "Per-Paycheck Calculator" }).click();
  await page.getByLabel("Federal taxable wages per paycheck").fill("4000");
  await page.getByLabel("Filing status").selectOption("single");
  await page.getByLabel(/Step 2.*Multiple Jobs/i).check();
  await page.getByRole("button", { name: "Calculate withholding" }).click();
  await expect(page.getByText("$743.35", { exact: true })).toBeVisible();
  await expect(
    page
      .getByText("Effective rate", { exact: true })
      .locator("..")
      .getByText("18.58%", { exact: true }),
  ).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Withholding plan" })).toBeVisible();
});

test("import a paycheck CSV using an employer name", async ({ page }) => {
  const taxYear = 2026;
  const employer = `CSV Employer ${Date.now()}`;
  const csv = [
    "employer_name,pay_date,gross_wages,federal_withholding,social_security,medicare",
    `${employer},01/15/${taxYear},2500.00,300.00,155.00,36.25`,
  ].join("\n");

  await page.goto("/imports");
  await expect(page.getByRole("heading", { name: "Import records" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Download example CSV" })).toHaveAttribute(
    "download",
    "paychecks_example.csv",
  );

  await page.locator('input[type="file"]').setInputFiles({
    name: "paychecks.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.getByRole("button", { name: "Import" }).click();
  await expect(page.locator(".csv-result")).toContainText("Imported: 1");
  await expect(page.locator(".csv-result")).toContainText("Skipped: 0");

  await page.goto("/income");
  const importedRow = page.getByRole("row").filter({ hasText: employer });
  await expect(importedRow).toContainText(`${taxYear}-01-15`);
  await expect(importedRow).toContainText("$2,500.00");
});

test("downloads and imports the example CSV for each record type", async ({ page }) => {
  await page.goto("/imports");
  for (const tab of ["W-2 Paychecks", "1099-R Pensions", "Non-Taxable Income"]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    const downloaded = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download example CSV" }).click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toMatch(/\.csv$/i);
    await page.locator('input[type="file"]').setInputFiles(await file.path());
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await expect(page.locator(".csv-result")).toContainText(/Imported: [1-9]/);
    await expect(page.locator(".csv-result")).toContainText("Skipped: 0");
  }
});

test("overview and reconciliation show federal balances and valid brackets", async ({ page }) => {
  const year = 2026;
  // December 31 locally, December 30 in UTC.
  await page.clock.setFixedTime(new Date("2026-12-30T10:30:00Z"));
  await page.goto("/imports");
  await page.locator('input[type="file"]').setInputFiles({
    name: "synthetic-paychecks.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      `employer_name,pay_date,gross_wages,federal_withholding,social_security,medicare\nSynthetic Corp,12/31/${year},60000,10000,3720,870`,
    ),
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.locator(".csv-result")).toContainText("Imported: 1");
  await page.goto("/");
  await expect(
    page.getByText("Projected federal income tax refund", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".plan-status-value")).toHaveText("$7,160.00");
  await expect(page.getByText(/\$10,000\.00 projected federal withholding/)).toBeVisible();
  await expect(
    page.getByText("Projected payroll taxes (includes Additional Medicare)"),
  ).toBeVisible();
  await page.goto("/taxes");
  await page.getByRole("button", { name: "Reconciliation from DB" }).click();
  await page.getByRole("button", { name: "Run reconciliation" }).click();
  await expect(page.getByText("Estimated federal income tax refund")).toBeVisible();
  await page.getByRole("button", { name: "Show bracket breakdown" }).click();
  await expect(page.locator(".data-table")).not.toContainText("NaN");
  await expect(page.locator(".data-table tbody tr")).toHaveCount(2);
  await expect(page.getByText("$4,590.00", { exact: true }).first()).toBeVisible();
});

test("bonus paychecks show consistent gross, deductions, and taxable wages", async ({ page }) => {
  const year = 2026;
  await page.goto("/imports");
  await page.locator('input[type="file"]').setInputFiles({
    name: "synthetic-bonus.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      `employer_name,pay_date,gross_wages,bonus,deduction_401k\nSynthetic Bonus Corp,01/15/${year},5000,2000,700`,
    ),
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.locator(".csv-result")).toContainText("Imported: 1");
  await page.goto("/income");
  await expect(page.getByRole("columnheader", { name: "Gross including bonuses" })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: "Synthetic Bonus Corp" });
  await expect(row).toContainText("$7,000.00");
  await expect(row).toContainText("$2,000.00");
  await expect(row).toContainText("$700.00");
  await expect(row).toContainText("$6,300.00");
  await expect(page.locator("tfoot")).toContainText("$7,000.00");
  await expect(page.locator("tfoot")).toContainText("$6,300.00");
});

test("projects weekly and monthly employers on their saved payroll schedules", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-30T06:00:00Z"));
  await page.goto("/imports");
  await page.locator('input[type="file"]').setInputFiles({
    name: "synthetic-pay-schedules.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      [
        "employer_name,pay_date,gross_wages",
        "Monthly Example,2026-10-10,4000",
        "Monthly Example,2026-11-10,4000",
        "Weekly Example,2026-11-20,1000",
        "Weekly Example,2026-11-27,1000",
      ].join("\n"),
    ),
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.locator(".csv-result")).toContainText("Imported: 4");

  await page.goto("/income");
  await page.getByRole("button", { name: "Edit employer schedules" }).click();
  const monthly = page.locator("form").filter({ has: page.getByLabel("Monthly Example end date") });
  await monthly.getByLabel("Monthly Example end date").fill("2026-12-20");
  await monthly.getByLabel("Monthly Example pay frequency").selectOption("monthly");
  await monthly.getByRole("button", { name: "Save schedule" }).click();
  await expect(monthly.getByRole("status")).toBeVisible();

  const weekly = page
    .locator("form")
    .filter({ has: page.getByLabel("Weekly Example pay frequency") });
  await weekly.getByLabel("Weekly Example pay frequency").selectOption("weekly");
  await weekly.getByRole("button", { name: "Save schedule" }).click();
  await expect(weekly.getByRole("status")).toBeVisible();

  // Recorded $10,000, plus one $4,000 monthly and four $1,000 weekly checks.
  await page.goto("/");
  await expect(page.getByText("Projected household income").locator("..")).toContainText(
    "$18,000.00",
  );
});

test("exports and restores a backup in a fresh browser profile", async ({ browser, page }) => {
  await page.goto("/imports");
  await page.locator('input[type="file"]').setInputFiles({
    name: "synthetic.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "employer_name,pay_date,gross_wages,deduction_401k\nBackup Corp,2026-02-01,1000,",
    ),
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.locator(".csv-result")).toContainText("Imported: 1");

  await page.goto("/settings");
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export Backup" }).click();
  const backupPath = await (await downloaded).path();
  const backup = JSON.parse(readFileSync(backupPath, "utf8"));
  expect(backup.version).toBe(2);

  const freshProfile = await browser.newContext();
  const unexpected = watchStaticRequests(freshProfile, page.url());
  try {
    const restored = await freshProfile.newPage();
    await restored.clock.setFixedTime(new Date("2026-07-01T12:00:00Z"));
    await restored.goto(new URL("/income", page.url()).href);
    await expect(restored.getByRole("row").filter({ hasText: "Backup Corp" })).toHaveCount(0);
    await restored.goto(new URL("/settings", page.url()).href);
    const chooser = restored.waitForEvent("filechooser");
    await restored.getByRole("button", { name: "Choose Backup" }).press("Enter");
    await (await chooser).setFiles(backupPath);
    await restored.getByRole("button", { name: "Replace Local Data" }).click();
    await expect(restored.getByRole("status")).toHaveText("Backup restored in this browser.");
    await restored.goto(new URL("/income", page.url()).href);
    await expect(restored.getByRole("row").filter({ hasText: "Backup Corp" })).toContainText(
      "$1,000.00",
    );

    await restored.goto(new URL("/settings", page.url()).href);
    await restored.locator('input[type="file"]').setInputFiles({
      name: "empty-backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ ...backup, employers: [], paychecks: [] })),
    });
    await expect(restored.getByRole("button", { name: "Replace Local Data" })).toBeVisible();
    await restored.getByRole("button", { name: "Cancel", exact: true }).click();
    await restored.goto(new URL("/income", page.url()).href);
    await expect(restored.getByRole("row").filter({ hasText: "Backup Corp" })).toContainText(
      "$1,000.00",
    );

    await restored.goto(new URL("/settings", page.url()).href);
    await restored.locator('input[type="file"]').setInputFiles({
      name: "invalid-backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          ...backup,
          employers: [{ ...backup.employers[0], id: Number.MAX_SAFE_INTEGER }],
          paychecks: [],
        }),
      ),
    });
    await expect(restored.getByRole("status")).toHaveText(/employer.*id/i);
    await restored.goto(new URL("/income", page.url()).href);
    await expect(restored.getByRole("row").filter({ hasText: "Backup Corp" })).toContainText(
      "$1,000.00",
    );
  } finally {
    await freshProfile.close();
  }
  expect(unexpected, "Only static app requests should leave the restore profile").toEqual([]);
});
