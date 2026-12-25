"use client";

import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { SelectField } from "../../settings/_components/fields";
import { createEmployeeAction, updateEmployeeAction } from "../actions";
import { EMPLOYMENT_TYPES, GENDERS, MARITAL_STATUSES, humanize } from "./helpers";

export type EmployeeFormOptions = {
  departments: { id: string; name: string }[];
  designations: { id: string; title: string }[];
  branches: { id: string; name: string }[];
  managers: { id: string; label: string }[];
  canSensitive: boolean;
};

/** Current values (with display labels) that must stay selectable even when absent from the pickers. */
export type CurrentLabels = {
  departmentName: string | null;
  designationTitle: string | null;
  branchName: string | null;
  managerName: string | null;
};

export type EmployeeFormValues = {
  id: string;
  employeeNo: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  gender: string | null;
  maritalStatus: string | null;
  departmentId: string | null;
  designationId: string | null;
  branchId: string | null;
  managerEmployeeId: string | null;
  employmentType: string;
  joinedOn: string;
  probationEndsOn: string | null;
  nic: string | null;
  dob: string | null;
  bankName: string | null;
  bankBranch: string | null;
  /** Full value: only ever passed for holders of hrm.employee.sensitive.read. */
  bankAccountNo: string | null;
};

const none = (label: string) => ({ value: "", label });
const opts = (xs: readonly string[]) => xs.map((x) => ({ value: x, label: humanize(x) }));

function withCurrent(list: { value: string; label: string }[], id: string | null | undefined, label: string) {
  return id && !list.some((o) => o.value === id) ? [...list, { value: id, label }] : list;
}

export function EmployeeForm({
  options,
  employee,
  current,
}: {
  options: EmployeeFormOptions;
  employee?: EmployeeFormValues;
  current?: CurrentLabels;
}) {
  const editing = !!employee;
  return (
    <ActionForm
      action={editing ? updateEmployeeAction : createEmployeeAction}
      submitLabel={editing ? "Save changes" : "Create employee"}
      pendingLabel="Saving..."
      hidden={
        editing
          ? {
              employeeId: employee.id,
              original_departmentId: employee.departmentId ?? "",
              original_designationId: employee.designationId ?? "",
              original_branchId: employee.branchId ?? "",
              original_managerEmployeeId: employee.managerEmployeeId ?? "",
            }
          : undefined
      }
      className="max-w-2xl"
    >
      <fieldset className="grid gap-4">
        <legend className="mb-2 text-base font-medium">Personal</legend>
        {!editing && (
          <FormField
            name="employeeNo"
            label="Employee number"
            maxLength={30}
            hint="Optional. Leave blank to generate the next number (EMP-0001 style)."
          />
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField name="firstName" label="First name" required maxLength={80} defaultValue={employee?.firstName} />
          <FormField name="lastName" label="Last name" required maxLength={80} defaultValue={employee?.lastName} />
          <FormField name="email" label="Email" type="email" autoComplete="off" maxLength={254} defaultValue={employee?.email ?? ""} />
          <FormField name="phone" label="Phone" type="tel" autoComplete="off" maxLength={20} defaultValue={employee?.phone ?? ""} />
          <SelectField name="gender" label="Gender" defaultValue={employee?.gender ?? ""} options={[none("Not set"), ...opts(GENDERS)]} />
          <SelectField
            name="maritalStatus"
            label="Marital status"
            defaultValue={employee?.maritalStatus ?? ""}
            options={[none("Not set"), ...opts(MARITAL_STATUSES)]}
          />
        </div>
        <FormField name="address" label="Address" maxLength={500} defaultValue={employee?.address ?? ""} />
      </fieldset>

      <fieldset className="grid gap-4">
        <legend className="mb-2 text-base font-medium">Job</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            name="departmentId"
            label="Department"
            defaultValue={employee?.departmentId ?? ""}
            options={[none("None"), ...withCurrent(options.departments.map((d) => ({ value: d.id, label: d.name })), employee?.departmentId, current?.departmentName ?? "Current department (unchanged)")]}
          />
          <SelectField
            name="designationId"
            label="Designation"
            defaultValue={employee?.designationId ?? ""}
            options={[none("None"), ...withCurrent(options.designations.map((d) => ({ value: d.id, label: d.title })), employee?.designationId, current?.designationTitle ?? "Current designation (unchanged)")]}
          />
          <SelectField
            name="branchId"
            label="Branch"
            defaultValue={employee?.branchId ?? ""}
            options={[none("None"), ...withCurrent(options.branches.map((b) => ({ value: b.id, label: b.name })), employee?.branchId, current?.branchName ?? "Current branch (unchanged)")]}
          />
          <SelectField
            name="managerEmployeeId"
            label="Manager"
            defaultValue={employee?.managerEmployeeId ?? ""}
            options={[none("None"), ...withCurrent(options.managers.filter((m) => m.id !== employee?.id).map((m) => ({ value: m.id, label: m.label })), employee?.managerEmployeeId, current?.managerName ?? "Current manager (unchanged)")]}
          />
          <SelectField
            name="employmentType"
            label="Employment type"
            defaultValue={employee?.employmentType ?? "permanent"}
            options={opts(EMPLOYMENT_TYPES)}
          />
          <FormField name="joinedOn" label="Joined on" type="date" required defaultValue={employee?.joinedOn} />
          <FormField name="probationEndsOn" label="Probation ends on" type="date" defaultValue={employee?.probationEndsOn ?? ""} />
          {editing && (
            <FormField
              name="effectiveOn"
              label="Change effective on"
              type="date"
              hint="Optional. Date for any job change in the history; defaults to today."
            />
          )}
        </div>
      </fieldset>

      {options.canSensitive && (
        <fieldset className="grid gap-4">
          <legend className="mb-2 text-base font-medium">Sensitive details</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField name="nic" label="NIC" hint="If saving fails, re-enter this value." autoComplete="off" maxLength={12} defaultValue={employee?.nic ?? ""} />
            <FormField name="dob" label="Date of birth" type="date" hint="If saving fails, re-enter this value." defaultValue={employee?.dob ?? ""} />
            <FormField name="bankName" label="Bank name" autoComplete="off" maxLength={120} defaultValue={employee?.bankName ?? ""} />
            <FormField name="bankBranch" label="Bank branch" autoComplete="off" maxLength={120} defaultValue={employee?.bankBranch ?? ""} />
            <FormField name="bankAccountNo" label="Bank account number" hint="If saving fails, re-enter this value." autoComplete="off" maxLength={40} defaultValue={employee?.bankAccountNo ?? ""} />
          </div>
        </fieldset>
      )}
    </ActionForm>
  );
}
