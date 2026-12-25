import { randomBytes } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { PLATFORM_ADMIN_EMAIL, PLATFORM_ADMIN_PASSWORD } from "./env";
import { assertMailpitReachable, clearMailFor, waitForLink } from "./mail";

const run = randomBytes(4).toString("hex");
const OWNER = { name: "Olivia Owner", email: `owner-${run}@e2e.test`, password: "Tangerine-Orbit-Quill-847" };
const MEMBER = { name: "Sam Member", email: `member-${run}@e2e.test`, password: "Juniper-Vessel-Marsh-529" };
const BUSINESS = "Test Co";

test.describe.configure({ mode: "serial" });

let browserRef: Browser;
let baseURL: string;
let ownerCtx: BrowserContext;
let owner: Page;
let memberCtx: BrowserContext;
let member: Page;
let platformCtx: BrowserContext;
let platform: Page;

async function login(page: Page, who: { email: string; password: string }) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password", { exact: true }).fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

const mainNav = (page: Page) => page.locator("aside").getByRole("navigation", { name: "Main" });

test.beforeAll(async ({ browser, baseURL: url }) => {
  await assertMailpitReachable();
  browserRef = browser;
  baseURL = url!;
  ownerCtx = await browser.newContext({ baseURL });
  owner = await ownerCtx.newPage();
});

test.afterAll(async () => {
  await Promise.allSettled([ownerCtx?.close(), memberCtx?.close(), platformCtx?.close()]);
  await Promise.allSettled([clearMailFor(OWNER.email), clearMailFor(MEMBER.email)]);
});

test("unauthenticated visitors are sent to the login page", async ({ page }) => {
  await page.goto("/dashboard");
  // Plain redirect today; a deep-link `next` parameter is accepted if present.
  await expect(page).toHaveURL(/\/login(\?next=%2Fdashboard)?$/);
  await page.goto("/platform/tenants");
  await expect(page).toHaveURL(/\/platform\/login$/);
});

test("1a. owner registers and verifies the email from the mail link", async () => {
  await clearMailFor(OWNER.email);
  await owner.goto("/register");
  await owner.getByLabel("Full name").fill(OWNER.name);
  await owner.getByLabel("Email").fill(OWNER.email);
  await owner.getByLabel("Password", { exact: true }).fill(OWNER.password);
  await owner.getByRole("button", { name: "Create account" }).click();
  await expect(owner.getByText("Check your email")).toBeVisible();

  const link = await waitForLink(OWNER.email, "/verify");
  await owner.goto(link);
  await owner.getByRole("button", { name: "Confirm email" }).click();
  await expect(owner).toHaveURL(/\/login\?verified=1/);
});

test("1b. owner signs in and creates the business", async () => {
  await login(owner, OWNER);
  await expect(owner).toHaveURL(/\/onboarding$/);
  await owner.getByLabel("Business name").fill(BUSINESS);
  await owner.getByRole("button", { name: "Create business" }).click();
  await expect(owner).toHaveURL(/\/dashboard$/);
  await expect(owner.getByRole("heading", { name: `Welcome, ${OWNER.name}` })).toBeVisible();
  await expect(owner.getByText("Members", { exact: true })).toBeVisible();
  await expect(mainNav(owner).getByRole("link", { name: "Settings" })).toBeVisible();
});

test("2a. owner creates a dashboard-only role and invites a second user", async () => {
  await owner.goto("/settings/roles/new");
  await owner.getByLabel("Role name").fill("Dashboard Viewer");
  await owner.locator('input[name="perm:core.dashboard.read"]').check();
  await owner.getByRole("button", { name: "Create role" }).click();
  await expect(owner).toHaveURL(/\/settings\/roles$/);
  await expect(owner.getByText("Dashboard Viewer")).toBeVisible();

  await clearMailFor(MEMBER.email);
  await owner.goto("/settings/users");
  await owner.getByRole("button", { name: "Invite user" }).click();
  const dialog = owner.getByRole("dialog");
  await dialog.getByLabel("Email").fill(MEMBER.email);
  await dialog.getByRole("checkbox", { name: /Dashboard Viewer/ }).check();
  await dialog.getByRole("button", { name: "Send invitation" }).click();
  await expect(dialog).toBeHidden();
});

test("2b. the invitee accepts in a fresh browser context and signs in", async () => {
  const link = await waitForLink(MEMBER.email, "/accept-invite");
  memberCtx = await browserRef.newContext({ baseURL });
  member = await memberCtx.newPage();
  await member.goto(link);
  await member.getByLabel("Full name").fill(MEMBER.name);
  await member.getByLabel("Password", { exact: true }).fill(MEMBER.password);
  await member.getByRole("button", { name: "Accept invitation" }).click();
  await expect(member).toHaveURL(/\/login\?invited=1/);

  await login(member, MEMBER);
  await expect(member).toHaveURL(/\/dashboard$/);
  await expect(member.getByRole("heading", { name: `Welcome, ${MEMBER.name}` })).toBeVisible();
});

test("2c. a user without core.user.read has no Users item and gets a 403 panel", async () => {
  await expect(mainNav(member).getByRole("link", { name: "Dashboard" })).toBeVisible();
  await expect(mainNav(member).getByRole("link", { name: "Settings" })).toHaveCount(0);
  await member.goto("/settings/users");
  await expect(member.getByTestId("forbidden-panel")).toContainText("You don't have access to this page");
  await expect(member.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Users" })).toHaveCount(0);
});

test("2d. a tenant user cannot open the platform console", async () => {
  await member.goto("/platform/tenants");
  await expect(member).toHaveURL(/\/platform\/login$/);
});

test("3. owner grants core.user.read through a new role and the Users item appears", async () => {
  await owner.goto("/settings/roles/new");
  await owner.getByLabel("Role name").fill("User Viewer");
  await owner.locator('input[name="perm:core.dashboard.read"]').check();
  await owner.locator('input[name="perm:core.user.read"]').check();
  await owner.getByRole("button", { name: "Create role" }).click();
  await expect(owner).toHaveURL(/\/settings\/roles$/);

  await owner.goto("/settings/users");
  await owner.getByRole("button", { name: `Edit roles for ${MEMBER.name}` }).click();
  const dialog = owner.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: /User Viewer/ }).check();
  await dialog.getByRole("checkbox", { name: /Dashboard Viewer/ }).uncheck();
  await dialog.getByRole("button", { name: "Save roles" }).click();
  await expect(dialog).toBeHidden();

  await member.goto("/dashboard");
  await expect(mainNav(member).getByRole("link", { name: "Settings" })).toBeVisible();
  await member.goto("/settings/users");
  await expect(member.getByRole("heading", { name: "Users", exact: true })).toBeVisible();
  await expect(member.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Users" })).toBeVisible();
  await expect(member.getByTestId("forbidden-panel")).toHaveCount(0);
});

test("4. owner disables the member and their next request is rejected", async () => {
  await owner.goto("/settings/users");
  await owner.getByRole("button", { name: `Disable ${MEMBER.name}` }).click();
  await owner.getByRole("button", { name: "Disable member" }).click();
  await expect(owner.getByRole("row", { name: new RegExp(MEMBER.email) })).toContainText("disabled");

  await member.goto("/dashboard");
  await expect(member).toHaveURL(/\/onboarding$/); // no remaining workspace -> create-business page
  await expect(member.getByRole("heading", { name: `Welcome, ${MEMBER.name}` })).toHaveCount(0);
});

test("5a. a platform admin suspends the tenant and the owner lands on the suspended page", async () => {
  platformCtx = await browserRef.newContext({ baseURL });
  platform = await platformCtx.newPage();
  await platform.goto("/platform/login");
  await platform.getByLabel("Email").fill(PLATFORM_ADMIN_EMAIL);
  await platform.getByLabel("Password", { exact: true }).fill(PLATFORM_ADMIN_PASSWORD);
  await platform.getByRole("button", { name: "Sign in" }).click();
  await expect(platform).toHaveURL(/\/platform\/tenants$/);

  await platform.getByRole("button", { name: `Suspend ${BUSINESS}` }).click();
  const dialog = platform.getByRole("dialog");
  await dialog.getByLabel("Reason").fill("e2e: payment overdue");
  await dialog.getByRole("button", { name: "Suspend", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(platform.getByRole("row", { name: new RegExp(BUSINESS) })).toContainText("suspended");

  await owner.goto("/dashboard");
  await expect(owner).toHaveURL(/\/suspended$/);
  await expect(owner.getByText("This workspace is suspended")).toBeVisible();
});

test("5b. reactivating the tenant restores the owner's dashboard", async () => {
  await platform.getByRole("button", { name: `Reactivate ${BUSINESS}` }).click();
  const dialog = platform.getByRole("dialog");
  await dialog.getByLabel("Reason").fill("e2e: paid");
  await dialog.getByRole("button", { name: "Reactivate", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(platform.getByRole("row", { name: new RegExp(BUSINESS) })).toContainText("active");

  await owner.goto("/dashboard");
  await expect(owner).toHaveURL(/\/dashboard$/);
  await expect(owner.getByRole("heading", { name: `Welcome, ${OWNER.name}` })).toBeVisible();
});
