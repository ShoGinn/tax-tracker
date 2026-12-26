import Dexie from "dexie";
import { beforeEach, describe, expect, it } from "vitest";

import { dashboardProjection } from "../calculations/projections";
import { browserStore, taxTrackerDatabase } from "./browserStore";

const csvFile = (contents: string, name = "import.csv") => {
  const file = new File([], name);
  Object.defineProperty(file, "text", { value: () => Promise.resolve(contents) });
  return file;
};

describe("browserStore", () => {
  beforeEach(async () => {
    await taxTrackerDatabase.delete();
    await taxTrackerDatabase.open();
  });

  it("cascades employer deletion to its paychecks", async () => {
    const employer = await browserStore.createEmployer({
      name: "Local Corp",
      start_date: "2026-01-01",
    });
    await browserStore.createPaycheck({
      employer_id: employer.id,
      pay_date: "2026-01-15",
      gross_wages: "1000",
    });

    await browserStore.deleteEmployer(employer.id);

    await expect(browserStore.listEmployers()).resolves.toEqual([]);
    await expect(browserStore.listPaychecks()).resolves.toEqual([]);
  });

  it("round-trips a complete portable backup", async () => {
    const employer = await browserStore.createEmployer({
      name: "Backup Corp",
      start_date: "2026-01-01",
    });
    await browserStore.createPaycheck({
      employer_id: employer.id,
      pay_date: "2026-01-15",
      gross_wages: "2500",
      deduction_401k: "250",
    });
    await browserStore.updateConfig({ filing_status: "single", num_children: 1 });
    const backup = await browserStore.exportBackup();
    expect(backup).toMatchObject({ format: "tax-tracker-local-backup", version: 2 });

    await browserStore.deleteEmployer(employer.id);
    await browserStore.updateConfig({ num_children: 0 });
    await browserStore.importBackup(backup);

    await expect(browserStore.listEmployers()).resolves.toHaveLength(1);
    await expect(browserStore.listPaychecks()).resolves.toMatchObject([
      { gross_wages: "2500", total_pretax_deductions: "250.00" },
    ]);
    await expect(browserStore.getConfig()).resolves.toMatchObject({
      filing_status: "single",
      num_children: 1,
    });
  });

  it("reports duplicate CSV records instead of inserting them twice", async () => {
    const employer = await browserStore.createEmployer({
      name: "Import Corp",
      start_date: "2026-01-01",
    });
    const file = csvFile(
      `employer_id,pay_date,gross_wages\n${employer.id},2026-01-15,1000`,
      "paychecks.csv",
    );

    await expect(browserStore.importCsv("paychecks", file)).resolves.toMatchObject({
      imported: 1,
      skipped: 0,
    });
    await expect(browserStore.importCsv("paychecks", file)).resolves.toMatchObject({
      imported: 0,
      skipped: 1,
    });
    await expect(browserStore.listPaychecks()).resolves.toHaveLength(1);
  });

  it("deduplicates equivalent CSV amounts and keeps a same-day payment with different withholding", async () => {
    const employer = await browserStore.createEmployer({
      name: "Example",
      start_date: "2026-01-01",
    });
    const header = "employer_id,pay_date,gross_wages,federal_withholding,deduction_401k\n";
    const csv = (amounts: string) => csvFile(`${header}${employer.id},2026-01-15,${amounts}`);

    await expect(browserStore.importCsv("paychecks", csv("1000,80,"))).resolves.toMatchObject({
      imported: 1,
    });
    await expect(
      browserStore.importCsv("paychecks", csv('"$1,000.00",80.00,0')),
    ).resolves.toMatchObject({
      imported: 0,
      skipped: 1,
    });
    await expect(browserStore.importCsv("paychecks", csv("1000,120,"))).resolves.toMatchObject({
      imported: 1,
    });
    const { paychecks } = await browserStore.snapshot(2026);
    expect(paychecks).toHaveLength(2);
    expect(
      paychecks.map((record) => Number(record.federal_withholding)).sort((a, b) => a - b),
    ).toEqual([80, 120]);
    expect(paychecks.every((record) => record.total_pretax_deductions === "0.00")).toBe(true);
  });

  it("keeps the current database when a backup is missing a referenced employer", async () => {
    const employer = await browserStore.createEmployer({
      name: "Example",
      start_date: "2026-01-01",
    });
    await browserStore.createPaycheck({
      employer_id: employer.id,
      pay_date: "2026-01-15",
      gross_wages: "1000",
    });
    const before = await browserStore.snapshot();
    const backup = await browserStore.exportBackup();
    backup.employers = [];

    await expect(browserStore.importBackup(backup)).rejects.toThrow(/employer/i);
    await expect(browserStore.snapshot()).resolves.toEqual(before);
  });

  it("opens its own database even when this browser has old records", async () => {
    const legacy = new Dexie("tax-tracker");
    legacy.version(1).stores({ employers: "++id" });
    try {
      await legacy.table("employers").add({ name: "Legacy employer" });
      await expect(browserStore.listEmployers()).resolves.toEqual([]);
    } finally {
      legacy.close();
      await legacy.delete();
    }
  });

  it.each([1, 2])(
    "restores local format v%s in a new database with every record type",
    async (version) => {
      const employer = await browserStore.createEmployer({
        name: "Example",
        start_date: "2026-01-01",
      });
      await browserStore.createPaycheck({
        employer_id: employer.id,
        pay_date: "2026-01-15",
        gross_wages: "1000",
      });
      await browserStore.createPension({
        pay_date: "2026-01-20",
        gross_amount: "500",
        source_description: "Example plan",
      });
      await browserStore.createNonTaxableIncome({
        pay_date: "2026-01-31",
        amount: "40.01",
        source_type: "Example benefit",
      });
      await browserStore.updateConfig({ filing_status: "single" });
      const source = await browserStore.snapshot();
      const serialized = JSON.stringify({ ...(await browserStore.exportBackup()), version });

      await taxTrackerDatabase.delete();
      await taxTrackerDatabase.open();
      await browserStore.importBackup(JSON.parse(serialized));
      await expect(browserStore.snapshot()).resolves.toEqual(source);
      await expect(browserStore.exportBackup()).resolves.toMatchObject({ version: 2 });
    },
  );

  it("preserves a valid legacy paycheck when rounding would exceed gross pay", async () => {
    const paycheck = {
      ...legacyBackup.paychecks[0],
      gross_wages: "100.01",
      bonus: "0",
      deduction_401k: "50.005",
      deduction_hsa: "50.005",
    };
    await browserStore.importBackup({ ...legacyBackup, paychecks: [paycheck] });
    const snapshot = await browserStore.snapshot();
    expect(snapshot.paychecks[0]).toMatchObject({
      total_pretax_deductions: "100.01",
      taxable_wages: "0.00",
    });

    await expect(
      browserStore.importBackup({
        ...legacyBackup,
        paychecks: [{ ...paycheck, deduction_hsa: "50.006" }],
      }),
    ).rejects.toThrow(/pre-tax deductions exceed/i);
    await expect(browserStore.snapshot()).resolves.toEqual(snapshot);
  });

  const exportedAt = "2026-01-31T12:00:00.000Z";
  const legacyBackup = {
    format: "tax-tracker-browser-backup",
    version: 1,
    exported_at: exportedAt,
    employers: [{ id: 7, name: "Synthetic Employer", start_date: "2026-01-01" }],
    paychecks: [
      {
        id: 8,
        employer_id: 7,
        employer: { id: 7, name: "Stale embedded employer name" },
        pay_date: "2026-01-15",
        gross_wages: "1000",
        bonus: "100",
        deduction_401k: "100",
        deduction_hsa: "",
        federal_withholding: "100",
        social_security: "62",
        medicare: "14.50",
        net_pay: "1.00",
        taxable_wages: "1.00",
      },
    ],
    pensions: [
      {
        id: 9,
        pay_date: "2026-01-20",
        gross_amount: "500",
        pretax_deductions: "25",
        posttax_deductions: "10",
        federal_withholding: "50",
        taxable_amount: "1",
        created_at: exportedAt,
        updated_at: exportedAt,
      },
    ],
    non_taxable_income: [{ id: 10, pay_date: "2026-01-31", amount: "40.01" }],
    config: {
      filing_status: "single",
      num_children: 1,
      use_standard_deduction: true,
      itemized_deduction_amount: "0",
      age_65_plus: false,
      w2_pay_frequency: "monthly",
    },
  };

  it("restores a sparse legacy v1 export and recalculates its derived amounts", async () => {
    await browserStore.importBackup(JSON.parse(JSON.stringify(legacyBackup)));

    await expect(browserStore.snapshot()).resolves.toMatchObject({
      employers: [{ id: 7, name: "Synthetic Employer" }],
      paychecks: [
        {
          id: 8,
          employer_id: 7,
          employer: { id: 7, name: "Synthetic Employer" },
          deduction_hsa: "0",
          deduction_403b: "0",
          taxable_wages: "1000.00",
          net_pay: "823.50",
        },
      ],
      pensions: [{ id: 9, taxable_amount: "475.00", net_amount: "415.00" }],
      non_taxable_income: [{ id: 10, amount: "40.01" }],
      config: legacyBackup.config,
    });
    await expect(browserStore.exportBackup()).resolves.toMatchObject({
      format: "tax-tracker-local-backup",
      version: 2,
    });
  });

  it("rounds fractional amounts from a legacy browser export to cents and writes local v2", async () => {
    const legacyWithFractionalAmounts = {
      ...legacyBackup,
      paychecks: [
        {
          ...legacyBackup.paychecks[0],
          gross_wages: "1000.001",
          bonus: "100.005",
          deduction_401k: "100.0049",
          federal_withholding: "100.005",
        },
      ],
      pensions: [
        {
          ...legacyBackup.pensions[0],
          gross_amount: "500.995",
          pretax_deductions: "25.005",
        },
      ],
      non_taxable_income: [{ ...legacyBackup.non_taxable_income[0], amount: "40.015" }],
      config: {
        ...legacyBackup.config,
        use_standard_deduction: false,
        itemized_deduction_amount: "12000.012",
      },
    };

    await browserStore.importBackup(JSON.parse(JSON.stringify(legacyWithFractionalAmounts)));

    await expect(browserStore.snapshot()).resolves.toMatchObject({
      paychecks: [{ taxable_wages: "1000.01", net_pay: "823.50" }],
      pensions: [{ taxable_amount: "475.99", net_amount: "415.99" }],
    });

    const exported = await browserStore.exportBackup();
    expect(exported).toMatchObject({
      format: "tax-tracker-local-backup",
      version: 2,
      non_taxable_income: [{ amount: "40.02" }],
      config: { itemized_deduction_amount: "12000.01" },
    });
    const restored = await browserStore.snapshot();
    await browserStore.importBackup(exported);
    await expect(browserStore.snapshot()).resolves.toEqual(restored);
  });

  it.each([1, 2])(
    "rejects a fractional cent in local v%s before replacing records",
    async (version) => {
      await browserStore.importBackup(legacyBackup);
      const before = await browserStore.snapshot();
      const backup = await browserStore.exportBackup();
      backup.paychecks[0].gross_wages = "1000.001";

      await expect(browserStore.importBackup({ ...backup, version })).rejects.toThrow(
        /two decimal places/i,
      );
      await expect(browserStore.snapshot()).resolves.toEqual(before);
    },
  );

  it("restores a legacy settings export with the unused itemized deduction cleared", async () => {
    await browserStore.importBackup({
      ...legacyBackup,
      config: { ...legacyBackup.config, itemized_deduction_amount: "" },
    });

    await expect(browserStore.getConfig()).resolves.toMatchObject(legacyBackup.config);
  });

  it.each([
    ["bonus", undefined],
    ["federal_withholding", undefined],
    ["deduction_hsa", "invalid amount"],
    ["deduction_hsa", "-0.0001"],
  ] as const)(
    "rejects an invalid legacy %s without replacing existing records",
    async (field, value) => {
      await browserStore.createEmployer({ name: "Keep this employer", start_date: "2026-01-01" });
      const before = await browserStore.snapshot();

      await expect(
        browserStore.importBackup({
          ...legacyBackup,
          paychecks: [{ ...legacyBackup.paychecks[0], [field]: value }],
        }),
      ).rejects.toThrow(field);

      await expect(browserStore.snapshot()).resolves.toEqual(before);
    },
  );

  it("rejects a missing legacy itemized deduction field before replacing records", async () => {
    await browserStore.createEmployer({ name: "Keep this employer", start_date: "2026-01-01" });
    const before = await browserStore.snapshot();

    await expect(
      browserStore.importBackup({
        ...legacyBackup,
        config: { ...legacyBackup.config, itemized_deduction_amount: undefined },
      }),
    ).rejects.toThrow(/itemized_deduction_amount/i);

    await expect(browserStore.snapshot()).resolves.toEqual(before);
  });

  it.each(["employers", "paychecks", "pensions", "non_taxable_income"] as const)(
    "rejects a restored %s ID that would exhaust its generated keys",
    async (collection) => {
      await browserStore.importBackup(legacyBackup);
      const before = await browserStore.snapshot();
      const incoming = await browserStore.exportBackup();
      incoming[collection][0].id = Number.MAX_SAFE_INTEGER;
      if (collection === "employers") incoming.paychecks[0].employer_id = incoming.employers[0].id;

      await expect(browserStore.importBackup(incoming)).rejects.toThrow(/ID is too large/i);
      await expect(browserStore.snapshot()).resolves.toEqual(before);

      const employer = await browserStore.createEmployer({
        name: "Another employer",
        start_date: "2026-02-01",
      });
      await browserStore.createPaycheck({
        employer_id: employer.id,
        pay_date: "2026-02-10",
        gross_wages: "1000",
      });
      await browserStore.createPension({ pay_date: "2026-02-10", gross_amount: "100" });
      await browserStore.createNonTaxableIncome({ pay_date: "2026-02-10", amount: "25" });
      const updated = await browserStore.snapshot();
      await browserStore.importBackup(await browserStore.exportBackup());
      await expect(browserStore.snapshot()).resolves.toEqual(updated);
    },
  );

  it("rolls back replacement when a write fails after the old tables have been cleared", async () => {
    const employer = await browserStore.createEmployer({
      name: "Keep this employer",
      start_date: "2026-01-01",
    });
    await browserStore.createPaycheck({
      employer_id: employer.id,
      pay_date: "2026-01-15",
      gross_wages: "2500",
    });
    await browserStore.createPension({ pay_date: "2026-01-20", gross_amount: "300" });
    await browserStore.createNonTaxableIncome({ pay_date: "2026-01-31", amount: "40" });
    await browserStore.updateConfig({ num_children: 2 });
    const before = await browserStore.snapshot();
    const incoming = await browserStore.exportBackup();
    incoming.employers[0].name = "Replacement employer";
    incoming.paychecks[0].gross_wages = "1100";
    incoming.pensions[0].gross_amount = "600";
    incoming.non_taxable_income[0].amount = "80";
    incoming.config.num_children = 1;

    const failWrite = () => {
      throw new Error("Synthetic pension write failure");
    };
    taxTrackerDatabase.pensions.hook("creating", failWrite);
    try {
      await expect(browserStore.importBackup(incoming)).rejects.toThrow(
        /synthetic pension write failure/i,
      );
    } finally {
      taxTrackerDatabase.pensions.hook("creating").unsubscribe(failWrite);
    }

    await expect(browserStore.snapshot()).resolves.toEqual(before);
  });

  it.each([
    "unsupported version",
    "unknown format",
    "legacy format with version 2",
    "duplicate ID",
    "invalid date",
    "missing withholding",
  ])("rejects a %s in a backup before replacing records", async (defect) => {
    const employer = await browserStore.createEmployer({
      name: "Example",
      start_date: "2026-01-01",
    });
    await browserStore.createPaycheck({
      employer_id: employer.id,
      pay_date: "2026-01-15",
      gross_wages: "1000",
    });
    const backup = await browserStore.exportBackup();
    const source = await browserStore.snapshot();
    const bad: unknown = {
      ...backup,
      format:
        defect === "unknown format"
          ? "another-app-backup"
          : defect === "legacy format with version 2"
            ? "tax-tracker-browser-backup"
            : backup.format,
      version: defect === "unsupported version" ? 99 : backup.version,
      paychecks:
        defect === "duplicate ID"
          ? [...backup.paychecks, ...backup.paychecks]
          : [
              {
                ...backup.paychecks[0],
                pay_date: defect === "invalid date" ? "2026-02-30" : backup.paychecks[0].pay_date,
                federal_withholding:
                  defect === "missing withholding"
                    ? undefined
                    : backup.paychecks[0].federal_withholding,
              },
            ],
    };
    await expect(browserStore.importBackup(bad)).rejects.toThrow(/backup/i);
    await expect(browserStore.snapshot()).resolves.toEqual(source);
  });

  it("rejects ambiguous CSV headers without writing records", async () => {
    const file = csvFile("pay_date,gross,gross_amount\n2026-01-15,1000,2000");
    await expect(browserStore.importCsv("pensions", file)).rejects.toThrow(/header.*unique/i);
    await expect(browserStore.listPensions()).resolves.toEqual([]);
  });

  it("rejects unknown CSV columns before creating employers or storing amounts", async () => {
    const file = csvFile(
      "employer_name,pay_date,gross_wages,federal_withholdng\nExample,2026-01-15,1000,250",
    );
    await expect(browserStore.importCsv("paychecks", file)).rejects.toThrow(/federal_withholdng/);
    await expect(browserStore.listEmployers()).resolves.toEqual([]);
    await expect(browserStore.listPaychecks()).resolves.toEqual([]);
  });

  it("accepts quoted multiline text and reports a malformed amount at the source line", async () => {
    const file = csvFile(
      'pay_date,amount,notes\r\n2026-01-15,2.50,"First line\r\nsecond line"\r\n\r\n2026-01-16,"1,00",invalid',
    );
    await expect(browserStore.importCsv("non-taxable", file)).resolves.toMatchObject({
      imported: 1,
      skipped: 1,
      errors: [{ row: 5, error: expect.stringMatching(/invalid amount/i) }],
    });
    await expect(browserStore.listNonTaxableIncome()).resolves.toMatchObject([
      { amount: "2.50", notes: "First line\nsecond line" },
    ]);
  });

  it("rejects repeated currency symbols without creating a paycheck or employer", async () => {
    const file = csvFile("employer_name,pay_date,gross_wages\nExample,2026-01-15,$$100.00");

    await expect(browserStore.importCsv("paychecks", file)).resolves.toMatchObject({
      imported: 0,
      skipped: 1,
      errors: [{ row: 2, error: expect.stringMatching(/invalid amount/i) }],
    });
    await expect(browserStore.listEmployers()).resolves.toEqual([]);
    await expect(browserStore.listPaychecks()).resolves.toEqual([]);
  });

  it("rolls back an employer created solely for a rejected CSV paycheck", async () => {
    const file = csvFile(
      "employer_name,pay_date,gross_wages,deduction_401k\nExample,2026-01-15,100,200",
    );
    await expect(browserStore.importCsv("paychecks", file)).resolves.toMatchObject({
      imported: 0,
      skipped: 1,
    });
    await expect(browserStore.listEmployers()).resolves.toEqual([]);
    await expect(browserStore.listPaychecks()).resolves.toEqual([]);
  });

  it("commits one paycheck when the same CSV is imported in parallel", async () => {
    const file = csvFile("employer_name,pay_date,gross_wages\nExample,2026-01-15,1000");
    const results = await Promise.all([
      browserStore.importCsv("paychecks", file),
      browserStore.importCsv("paychecks", file),
    ]);
    expect(results.reduce((sum, result) => sum + result.imported, 0)).toBe(1);
    await expect(browserStore.listPaychecks()).resolves.toHaveLength(1);
    await expect(browserStore.listEmployers()).resolves.toHaveLength(1);
  });

  it("finishes an in-progress CSV batch before a concurrent restore replaces it", async () => {
    await browserStore.createNonTaxableIncome({ pay_date: "2026-01-01", amount: "100" });
    const backup = await browserStore.exportBackup();
    let restore: Promise<void> | undefined;
    const table = taxTrackerDatabase.nonTaxable;
    const onFirstImport = () => {
      restore ??= Dexie.ignoreTransaction(() => browserStore.importBackup(backup));
    };
    table.hook("creating", onFirstImport);
    try {
      const result = await browserStore.importCsv(
        "non-taxable",
        csvFile("pay_date,amount\n2026-02-01,200\n2026-03-01,300"),
      );
      expect(result.imported).toBe(2);
      expect(restore).toBeDefined();
      await restore;
      await expect(browserStore.listNonTaxableIncome()).resolves.toMatchObject([
        { pay_date: "2026-01-01", amount: "100" },
      ]);
      await expect(browserStore.listNonTaxableIncome()).resolves.toHaveLength(1);
    } finally {
      table.hook("creating").unsubscribe(onFirstImport);
    }
  });

  it("imports legacy paycheck headings and creates employers by name", async () => {
    const file = csvFile(
      'Employer,Pay Date,Gross Pay,Federal Tax,401k,Net Pay\nYurts,01/15/2026,"$2,500.00",300.00,125.00,1.00',
      "paychecks.csv",
    );

    await expect(browserStore.importCsv("paychecks", file)).resolves.toMatchObject({
      imported: 1,
      skipped: 0,
    });
    await expect(browserStore.listEmployers()).resolves.toMatchObject([
      { name: "Yurts", start_date: "2026-01-15" },
    ]);
    await expect(browserStore.listPaychecks(2026)).resolves.toMatchObject([
      {
        pay_date: "2026-01-15",
        gross_wages: "2500.00",
        federal_withholding: "300.00",
        deduction_401k: "125.00",
        net_pay: "2075.00",
      },
    ]);
  });

  it.each([
    { batches: [["2026-06-19", "2026-12-18"]] },
    { batches: [["2026-12-18", "2026-06-19"]] },
    { batches: [["2026-12-18"], ["2026-06-19"]] },
  ])(
    "projects imported paychecks regardless of CSV order or batches ($batches)",
    async ({ batches }) => {
      for (const batch of batches) {
        const file = csvFile(
          [
            "employer_name,pay_date,gross_wages",
            ...batch.map((date) => `Example Payroll,${date},4000`),
          ].join("\n"),
        );
        await expect(browserStore.importCsv("paychecks", file)).resolves.toMatchObject({
          imported: batch.length,
          skipped: 0,
        });
      }
      const snapshot = await browserStore.snapshot(2026);
      expect(snapshot.employers).toMatchObject([{ start_date: "2026-06-19" }]);
      // The two recorded checks and twelve additional biweekly checks total $56,000.
      const result = dashboardProjection(2026, snapshot, "2026-06-19");
      expect(Number(result.projected.w2_gross)).toBe(56000);
    },
  );

  it("preserves an explicitly entered employer start date when importing older paychecks", async () => {
    const employer = await browserStore.createEmployer({
      name: "Example Payroll",
      start_date: "2026-12-01",
    });
    await expect(
      browserStore.importCsv(
        "paychecks",
        csvFile("employer_name,pay_date,gross_wages\nExample Payroll,2026-06-19,4000"),
      ),
    ).resolves.toMatchObject({ imported: 1, skipped: 0 });
    await expect(browserStore.listEmployers()).resolves.toMatchObject([
      { id: employer.id, start_date: "2026-12-01" },
    ]);
  });

  it("preserves the inferred start across backup restore until explicitly changed", async () => {
    const importPaycheck = (date: string) =>
      browserStore.importCsv(
        "paychecks",
        csvFile(`employer_name,pay_date,gross_wages\nExample Payroll,${date},4000`),
      );
    await importPaycheck("2026-12-18");
    await browserStore.importBackup(await browserStore.exportBackup());
    await importPaycheck("2026-06-19");
    const [employer] = await browserStore.listEmployers();
    expect(employer.start_date).toBe("2026-06-19");

    await browserStore.updateEmployer(employer.id, { start_date: "2026-06-01" });
    await importPaycheck("2026-05-22");
    await expect(browserStore.listEmployers()).resolves.toMatchObject([
      { id: employer.id, start_date: "2026-06-01" },
    ]);
  });

  it("normalizes legacy pension dates so imported records appear in year filters", async () => {
    const file = csvFile(
      "Date,Gross,Pre-Tax Deductions,Source Description,Net\n1/1/2026,2400.00,120.00,Example pension,1.00",
      "ussf.csv",
    );

    await expect(browserStore.importCsv("pensions", file)).resolves.toMatchObject({
      imported: 1,
      skipped: 0,
    });
    await expect(browserStore.listPensions(2026)).resolves.toMatchObject([
      {
        pay_date: "2026-01-01",
        gross_amount: "2400.00",
        pretax_deductions: "120.00",
        net_amount: "2280.00",
      },
    ]);
  });

  it("reports actionable validation errors without inserting invalid rows", async () => {
    const file = csvFile("pay_date,amount\nnot-a-date,1500.00", "nontaxable.csv");

    await expect(browserStore.importCsv("non-taxable", file)).resolves.toMatchObject({
      imported: 0,
      skipped: 1,
      errors: [{ row: 2, error: expect.stringContaining("Invalid date") }],
    });
    await expect(browserStore.listNonTaxableIncome()).resolves.toEqual([]);
  });
});

it("includes bonuses exactly once and subtracts pre-tax deductions from taxable wages", async () => {
  await taxTrackerDatabase.delete();
  await taxTrackerDatabase.open();
  const employer = await browserStore.createEmployer({
    name: "Synthetic Bonus Corp",
    start_date: "2026-01-01",
  });
  const paycheck = await browserStore.createPaycheck({
    employer_id: employer.id,
    pay_date: "2026-01-15",
    gross_wages: "5000",
    bonus: "2000",
    deduction_401k: "700",
    federal_withholding: "900",
    deduction_roth_401k: "100",
  });
  expect(paycheck.taxable_wages).toBe("6300.00");
  expect(paycheck.total_pretax_deductions).toBe("700.00");
  expect(paycheck.net_pay).toBe("5300.00");
});
