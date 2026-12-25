import { randomBytes } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { assertMailpitReachable, clearMailFor, waitForLink } from "./mail";

const run = randomBytes(4).toString("hex");
const OWNER = { name: "Hana Owner", email: `hr-owner-${run}@e2e.test`, password: "Tangerine-Orbit-Quill-847" };
const DANA = { first: "Dana", last: `Head${run}`, email: `dana-${run}@e2e.test`, password: "Juniper-Vessel-Marsh-529", nic: "901234567V" };
const ELI = { first: "Eli", last: `Outsider${run}` };
const RAE = { first: "Rae", last: `Leaver${run}` };
const SALES = `Sales ${run}`;
const SUPPORT = `Support ${run}`;
const DESIGNATION = `Accountant ${run}`;
const IMPORT_SALES = `Ivy Sales${run}`;
const IMPORT_SUPPORT = `Ian Support${run}`;
const IMPORT_NIC = "912345678V";
/** Calendar date `days` from today in the business time zone (Asia/Colombo, the default). */
function dateFromToday(days: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo" }).format(new Date());
  return new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
const PAST = dateFromToday(-90);
const LAST_DAY = dateFromToday(-30);

// 1x1 PNG and a minimal PDF: only the magic bytes matter to the upload validator.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");

test.describe.configure({ mode: "serial" });

let browserRef: Browser;
let baseURL: string;
let ownerCtx: BrowserContext;
let owner: Page;
let managerCtx: BrowserContext;
let manager: Page;
let eliUrl = "";
let iaUrl = "";

const mainNav = (page: Page) => page.locator("aside").getByRole("navigation", { name: "Main" });

async function login(page: Page, who: { email: string; password: string }) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password", { exact: true }).fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function selectByText(page: Page, label: string, text: string) {
  const select = page.getByLabel(label, { exact: true });
  const option = (await select.locator("option", { hasText: text }).first().textContent())!;
  await select.selectOption({ label: option });
}

async function createEmployee(
  page: Page,
  e: { first: string; last: string; email?: string; nic?: string },
  dept: string,
): Promise<string> {
  await page.goto("/employees/new");
  await page.getByLabel("First name").fill(e.first);
  await page.getByLabel("Last name").fill(e.last);
  if (e.email) await page.getByLabel("Email", { exact: true }).fill(e.email);
  await selectByText(page, "Department", dept);
  await selectByText(page, "Designation", DESIGNATION);
  await page.getByLabel("Joined on").fill(PAST);
  if (e.nic) {
    await page.getByLabel("NIC").fill(e.nic);
    await page.getByLabel("Bank name").fill("Test Bank");
    await page.getByLabel("Bank account number").fill("123456789012");
  }
  await page.getByRole("button", { name: "Create employee" }).click();
  await expect(page).toHaveURL(/\/employees\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(`${e.first} ${e.last}`);
  return page.url();
}

test.beforeAll(async ({ browser, baseURL: url }) => {
  await assertMailpitReachable();
  browserRef = browser;
  baseURL = url!;
  ownerCtx = await browser.newContext({ baseURL });
  owner = await ownerCtx.newPage();
});

test.afterAll(async () => {
  await Promise.allSettled([ownerCtx?.close(), managerCtx?.close()]);
  await Promise.allSettled([clearMailFor(OWNER.email), clearMailFor(DANA.email)]);
});

test("1. owner registers, verifies and creates a business", async () => {
  await clearMailFor(OWNER.email);
  await owner.goto("/register");
  await owner.getByLabel("Full name").fill(OWNER.name);
  await owner.getByLabel("Email").fill(OWNER.email);
  await owner.getByLabel("Password", { exact: true }).fill(OWNER.password);
  await owner.getByRole("button", { name: "Create account" }).click();
  await owner.goto(await waitForLink(OWNER.email, "/verify"));
  await owner.getByRole("button", { name: "Confirm email" }).click();
  await expect(owner).toHaveURL(/\/login\?verified=1/);
  await login(owner, OWNER);
  await expect(owner).toHaveURL(/\/onboarding$/);
  await owner.getByLabel("Business name").fill("HR Test Co");
  await owner.getByRole("button", { name: "Create business" }).click();
  await expect(owner).toHaveURL(/\/dashboard$/);
  await expect(mainNav(owner).getByRole("link", { name: "Employees" })).toBeVisible();
});

test("2. owner creates two departments and a designation", async () => {
  await owner.goto("/departments");
  for (const name of [SALES, SUPPORT]) {
    await owner.getByRole("button", { name: "New department" }).first().click();
    const dialog = owner.getByRole("dialog");
    await dialog.getByLabel("Department name").fill(name);
    await dialog.getByRole("button", { name: "Create department" }).click();
    await expect(dialog).toBeHidden();
    await expect(owner.getByRole("cell", { name, exact: true })).toBeVisible();
  }
  await owner.goto("/designations");
  await owner.getByRole("button", { name: "New designation" }).first().click();
  const dialog = owner.getByRole("dialog");
  await dialog.getByLabel("Title").fill(DESIGNATION);
  await dialog.getByRole("button", { name: "Create designation" }).click();
  await expect(dialog).toBeHidden();
  await expect(owner.getByRole("cell", { name: DESIGNATION, exact: true })).toBeVisible();
});

test("3. owner creates employees in different departments and makes Dana head of Sales", async () => {
  await createEmployee(owner, { first: DANA.first, last: DANA.last, email: DANA.email, nic: DANA.nic }, SALES);
  eliUrl = await createEmployee(owner, ELI, SUPPORT);
  await createEmployee(owner, RAE, SUPPORT);

  await owner.goto("/departments");
  await owner.getByRole("button", { name: `Edit ${SALES}` }).click();
  const dialog = owner.getByRole("dialog");
  await selectByText(dialog.page(), "Department head", `${DANA.first} ${DANA.last}`);
  await dialog.getByRole("button", { name: "Save department" }).click();
  await expect(dialog).toBeHidden();
  await expect(owner.getByRole("row", { name: new RegExp(SALES) })).toContainText(`${DANA.first} ${DANA.last}`);
});

test("4. owner uploads a document and a photo", async () => {
  await owner.goto(eliUrl);
  await owner.locator("summary", { hasText: "Upload document" }).click();
  await owner.getByLabel("Title", { exact: true }).fill("Employment contract");
  await owner.getByLabel("File", { exact: true }).setInputFiles({ name: "contract.pdf", mimeType: "application/pdf", buffer: PDF });
  await owner.getByRole("button", { name: "Upload document" }).click();
  await expect(owner.getByRole("row", { name: /Employment contract/ })).toContainText("contract.pdf");

  const res = await owner.request.get(await owner.getByRole("link", { name: "Download Employment contract" }).getAttribute("href").then((h) => new URL(h!, baseURL).toString()));
  expect(res.status()).toBe(200);
  expect(res.headers()["content-disposition"]).toContain("attachment");
  expect(res.headers()["x-content-type-options"]).toBe("nosniff");

  await owner.getByLabel("Photo", { exact: true }).setInputFiles({ name: "me.png", mimeType: "image/png", buffer: PNG });
  await owner.getByRole("button", { name: "Upload photo" }).click();
  await expect(owner.getByRole("button", { name: "Remove photo" })).toBeVisible();
});

test("5. a file that is not really a PDF is rejected", async () => {
  await owner.goto(eliUrl);
  await owner.locator("summary", { hasText: "Upload document" }).click();
  await owner.getByLabel("Title", { exact: true }).fill("Not a pdf");
  await owner.getByLabel("File", { exact: true }).setInputFiles({ name: "evil.pdf", mimeType: "application/pdf", buffer: Buffer.from("MZ\x90\x00 not a pdf") });
  await owner.getByRole("button", { name: "Upload document" }).click();
  await expect(owner.getByText("Only PDF, PNG, JPEG and WebP files are allowed.").first()).toBeVisible();
  await expect(owner.getByRole("row", { name: /Not a pdf/ })).toHaveCount(0);
});

test("6. owner resigns an employee through the lifecycle case", async () => {
  await owner.goto("/employees");
  await owner.getByRole("link", { name: `${RAE.first} ${RAE.last}` }).click();
  await owner.locator("summary", { hasText: "Start a case" }).click();
  await owner.getByLabel("Case type").selectOption("resignation");
  await owner.getByLabel("Last working day").fill(LAST_DAY);
  await owner.getByRole("button", { name: "Start case" }).click();
  await owner.getByRole("button", { name: "Complete exit" }).click();
  await owner.getByRole("alertdialog").getByRole("button", { name: "Complete exit" }).click();
  await expect(owner.getByText("Resigned").first()).toBeVisible();
  await expect(owner.getByRole("link", { name: "Edit", exact: true })).toHaveCount(0);
});

test("7. owner imports a 3-row CSV (one row is rejected first, then the fixed file is committed)", async () => {
  const header = "first_name,last_name,nic,department,designation,joined_on";
  const good = [
    `Ivy,Sales${run},${IMPORT_NIC},${SALES},${DESIGNATION},${PAST}`,
    `Ian,Support${run},,${SUPPORT},${DESIGNATION},${PAST}`,
    `Ida,Third${run},,${SUPPORT},${DESIGNATION},${PAST}`,
  ];
  const bad = [...good.slice(0, 2), `Ida,Third${run},,${SUPPORT},${DESIGNATION},not-a-date`];

  await owner.goto("/employees/import");
  const csv = (rows: string[]) => ({ name: "people.csv", mimeType: "text/csv", buffer: Buffer.from([header, ...rows].join("\n")) });
  await owner.getByLabel("CSV file").setInputFiles(csv(bad));
  await owner.getByRole("button", { name: "Check file" }).click();
  await expect(owner.getByTestId("import-preview")).toContainText("Row");
  await expect(owner.getByRole("button", { name: /^Import \d+/ })).toHaveCount(0);

  await owner.getByLabel("CSV file").setInputFiles(csv(good));
  await owner.getByRole("button", { name: "Check file" }).click();
  await expect(owner.getByTestId("import-preview")).toContainText("3 rows read; 3 ready to import");
  await owner.getByRole("button", { name: "Import 3 employees" }).click();
  await expect(owner.getByText("Imported 3 employees.")).toBeVisible();

  await owner.goto("/employees");
  await expect(owner.getByRole("link", { name: IMPORT_SALES })).toBeVisible();
  await expect(owner.getByRole("link", { name: IMPORT_SUPPORT })).toBeVisible();
  await owner.getByRole("link", { name: IMPORT_SALES }).click();
  await expect(owner).toHaveURL(/\/employees\/[0-9a-f-]{36}$/);
  iaUrl = owner.url();
  await expect(owner.getByText(IMPORT_NIC)).toBeVisible(); // the owner holds hrm.employee.sensitive.read
});

test("8. owner invites Dana's login from her employee record", async () => {
  await clearMailFor(DANA.email);
  await owner.goto("/employees");
  await owner.getByRole("link", { name: `${DANA.first} ${DANA.last}` }).click();
  await owner.locator("summary", { hasText: "Invite by email" }).click();
  await owner.getByLabel("Email", { exact: true }).fill(DANA.email);
  await owner.getByRole("checkbox", { name: /Department Manager/ }).check();
  await owner.getByRole("button", { name: "Send invitation" }).click();
  await expect(owner.getByRole("status").filter({ hasText: "Invitation sent." })).toBeVisible();
  await expect(owner.getByRole("alert").filter({ hasText: /.+/ })).toHaveCount(0);
});

test("9. Dana accepts in a fresh context and signs in", async () => {
  const link = await waitForLink(DANA.email, "/accept-invite");
  managerCtx = await browserRef.newContext({ baseURL });
  manager = await managerCtx.newPage();
  await manager.goto(link);
  await manager.getByLabel("Full name").fill(`${DANA.first} ${DANA.last}`);
  await manager.getByLabel("Password", { exact: true }).fill(DANA.password);
  await manager.getByRole("button", { name: "Accept invitation" }).click();
  await expect(manager).toHaveURL(/\/login\?invited=1/);
  await login(manager, DANA);
  await expect(manager).toHaveURL(/\/dashboard$/);
});

test("10. as department manager Dana sees only her department, no sensitive fields of others, no Users", async () => {
  await manager.goto("/employees");
  await expect(manager.getByRole("link", { name: `${DANA.first} ${DANA.last}` })).toBeVisible();
  await expect(manager.getByRole("link", { name: IMPORT_SALES })).toBeVisible();
  for (const hidden of [`${ELI.first} ${ELI.last}`, IMPORT_SUPPORT, `${RAE.first} ${RAE.last}`]) {
    await expect(manager.getByRole("link", { name: hidden })).toHaveCount(0);
  }

  // A colleague's record: NIC is hidden even inside her own department.
  await manager.goto(iaUrl);
  await expect(manager.getByRole("heading", { level: 1 })).toContainText(IMPORT_SALES);
  await expect(manager.getByText(IMPORT_NIC)).toHaveCount(0);
  await expect(manager.getByText("Hidden").first()).toBeVisible();

  // Her own record shows her own NIC (sensitive fields are visible on one's own record).
  await manager.goto("/employees");
  await manager.getByRole("link", { name: `${DANA.first} ${DANA.last}` }).click();
  await expect(manager.getByText(DANA.nic)).toBeVisible();
});

test("11. another department's employee URL is not found, and Users is absent", async () => {
  await manager.goto(eliUrl);
  await expect(manager.getByText("This page could not be found")).toBeVisible();
  await expect(manager.getByText(ELI.last)).toHaveCount(0);

  await expect(mainNav(manager).getByRole("link", { name: "Settings" })).toHaveCount(0);
  await manager.goto("/settings/users");
  await expect(manager.getByTestId("forbidden-panel")).toContainText("You don't have access to this page");
  await expect(manager.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Users" })).toHaveCount(0);
});
