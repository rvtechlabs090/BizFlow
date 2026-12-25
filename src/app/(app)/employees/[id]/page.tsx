import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { assertModule, assertPermission, listRoles } from "@/modules/core";
import { getEmployee, getEmployeeLoginState, listDocuments, listEmploymentHistory, listLifecycleCases, type EmployeeDetail, type EmployeeLoginState, type LifecycleCase } from "@/modules/hrm";
import { orForbidden } from "../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { Documents } from "./_components/Documents";
import { PhotoUpload } from "./_components/PhotoUpload";
import { EmergencyContacts } from "../_components/EmergencyContacts";
import { HistoryList } from "../_components/HistoryList";
import { formatIsoDate, humanize, isUuid, maskAccount } from "../_components/helpers";
import { Lifecycle } from "./_components/Lifecycle";
import { LoginAccess } from "./_components/LoginAccess";

export const metadata: Metadata = { title: "Employee" };

const EXITED = ["resigned", "terminated", "retired"];

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-heading`} className="grid gap-3 rounded-xl border p-4">
      <h2 id={`${id}-heading`} className="text-lg font-medium">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k} className="grid gap-0.5">
          <dt className="text-xs text-muted-foreground">{k}</dt>
          <dd className="text-sm">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const orNotSet = (v: string | null | undefined) => v || "Not set";

function Overview({ e }: { e: EmployeeDetail }) {
  const hidden = <span className="text-muted-foreground">Hidden</span>;
  const sens = (v: string | null, fmt: (s: string | null) => ReactNode = orNotSet) => (e.sensitiveHidden ? hidden : fmt(v));
  return (
    <Section id="overview" title="Overview">
      <Facts
        items={[
          ["Email", orNotSet(e.email)],
          ["Phone", orNotSet(e.phone)],
          ["Address", orNotSet(e.address)],
          ["Gender", e.gender ? humanize(e.gender) : "Not set"],
          ["Marital status", e.maritalStatus ? humanize(e.maritalStatus) : "Not set"],
        ]}
      />
      <h3 className="mt-2 text-sm font-medium">Sensitive details</h3>
      <Facts
        items={[
          ["NIC", sens(e.nic)],
          ["Date of birth", sens(e.dob, formatIsoDate)],
          ["Bank name", sens(e.bankName)],
          ["Bank branch", sens(e.bankBranch)],
          ["Bank account", sens(e.bankAccountNo, maskAccount)],
        ]}
      />
    </Section>
  );
}

export default async function EmployeePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const ctx = await getCtxOrRedirect();
  let page: Awaited<ReturnType<typeof orForbidden>>;
  try {
    page = await orForbidden(async () => {
      assertModule(ctx, "hrm");
      assertPermission(ctx, "hrm.employee.read");
      const e = await getEmployee(ctx, id);
      const history = await listEmploymentHistory(ctx, id);
      const canReadDocs = ctx.permissions.has("hrm.document.read");
      const documents = canReadDocs ? await listDocuments(ctx, id).catch((err) => (err instanceof NotFoundError ? [] : Promise.reject(err))) : [];
      const docScope = ctx.permissions.get("hrm.document.manage");
      const canManageDocs =
        docScope === "all" ||
        (docScope === "department" && !!e.departmentId && !!ctx.departmentIds?.includes(e.departmentId)) ||
        (docScope === "branch" && !!e.branchId && !!ctx.branchIds?.includes(e.branchId)) ||
        (docScope === "own" && ctx.employeeId === e.id);
      const exited = EXITED.includes(e.status);
      // Lifecycle read scope may be narrower than employee read scope: hide the section, never 404 the page.
      let cases: LifecycleCase[] | null = null;
      if (ctx.permissions.has("hrm.lifecycle.read")) {
        try {
          cases = await listLifecycleCases(ctx, id);
        } catch (err) {
          if (!(err instanceof NotFoundError)) throw err;
        }
      }
      const canUpdate = ctx.permissions.has("hrm.employee.update");
      // Login access (Task 10): hide the section (never 404 the page) when scope or core permissions do not allow it.
      let login: EmployeeLoginState | null = null;
      let inviteRoles: { id: string; name: string; description: string | null }[] | null = null;
      const canManageLogins = ctx.permissions.has("core.user.manage");
      const canLink = canManageLogins && ctx.permissions.has("hrm.employee.sensitive.read");
      if (canUpdate) {
        try {
          login = await getEmployeeLoginState(ctx, id);
        } catch (err) {
          if (!(err instanceof NotFoundError) && !(err instanceof ForbiddenError)) throw err;
        }
        if (login && !login.linked && !exited && canLink && ctx.permissions.has("core.user.invite")) {
          try {
            inviteRoles = (await listRoles(ctx)).map((r) => ({ id: r.id, name: r.name, description: r.description }));
          } catch (err) {
            if (!(err instanceof ForbiddenError)) throw err;
          }
        }
      }
      const initials = `${e.firstName.charAt(0)}${e.lastName.charAt(0)}`.toUpperCase();
      return (
        <article className="grid gap-4" aria-labelledby="employee-heading">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-4">
              <Avatar className="size-14">
                {e.photoFileId && <AvatarImage src={`/api/hrm/employees/${e.id}/photo?v=${e.photoFileId}`} alt="" />}
                <AvatarFallback>{initials}</AvatarFallback>
              </Avatar>
              <div className="grid gap-1">
                <h1 id="employee-heading" className="text-2xl font-semibold tracking-tight">
                  {e.fullName}
                </h1>
                <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  <span>{e.employeeNo}</span>
                  <span>{e.designationTitle ?? "No designation"}</span>
                  <span>{e.departmentName ?? "No department"}</span>
                  <span>{e.branchName ?? "No branch"}</span>
                  <Badge variant={e.status === "active" ? "default" : e.status === "on_notice" ? "secondary" : "outline"}>
                    {humanize(e.status)}
                  </Badge>
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <Link href="/employees" className={buttonVariants({ variant: "outline" })}>
                Back to employees
              </Link>
              {canUpdate && !exited && (
                <Link href={`/employees/${e.id}/edit`} className={buttonVariants()}>
                  Edit
                </Link>
              )}
            </div>
          </header>

          <Overview e={e} />

          <Section id="job" title="Job and history">
            <Facts
              items={[
                ["Employment type", humanize(e.employmentType)],
                ["Joined", formatIsoDate(e.joinedOn)],
                ["Probation ends", formatIsoDate(e.probationEndsOn)],
                ["Confirmed", formatIsoDate(e.confirmedOn)],
                ...(e.leftOn ? ([["Left", formatIsoDate(e.leftOn)]] as [string, ReactNode][]) : []),
                ["Manager", orNotSet(e.managerName)],
              ]}
            />
            <h3 className="mt-2 text-sm font-medium">History</h3>
            <HistoryList entries={history} />
          </Section>

          <Section id="emergency" title="Emergency contacts">
            <EmergencyContacts employeeId={e.id} contacts={e.emergencyContacts} canEdit={canUpdate && !exited} />
          </Section>

          {/* Photos and documents (Task 8) */}
          {(canUpdate && !exited) || canReadDocs ? (
            <Section id="documents" title="Photo and documents">
              {canUpdate && !exited && <PhotoUpload employeeId={e.id} hasPhoto={!!e.photoFileId} />}
              {canReadDocs && (
                <Documents
                  employeeId={e.id}
                  canManage={canManageDocs}
                  documents={documents.map((d) => ({
                    id: d.id,
                    type: d.type,
                    title: d.title,
                    fileName: d.fileName,
                    size: d.size,
                    visibleToEmployee: d.visibleToEmployee,
                    createdAt: d.createdAt.toISOString(),
                  }))}
                />
              )}
            </Section>
          ) : null}
          {/* end Photos and documents */}

          {cases && (
            <Section id="lifecycle" title="Lifecycle">
              <Lifecycle
                employeeId={e.id}
                status={e.status}
                employmentType={e.employmentType}
                joinedOn={e.joinedOn}
                linkedMembership={e.linkedMembershipId !== null}
                cases={cases.map((c) => ({ ...c, completedAt: c.completedAt ? c.completedAt.toISOString() : null, createdAt: c.createdAt.toISOString() }))}
                canManage={ctx.permissions.has("hrm.lifecycle.manage")}
              />
            </Section>
          )}

          {/* Login access (Task 10) */}
          {login && (
            <Section id="login-access" title="Login access">
              <LoginAccess
                employeeId={e.id}
                exited={exited}
                linked={login.linked}
                linkable={ctx.permissions.has("core.user.read") ? login.linkable : null}
                roles={inviteRoles}
                canUnlink={canManageLogins}
                canLink={canLink}
              />
            </Section>
          )}
          {/* end Login access */}
        </article>
      );
    });
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  return page;
}
