/** Public API of the hrm module. */
export {
  listDepartments,
  listDepartmentHeadOptions,
  createDepartment,
  updateDepartment,
  deleteDepartment,
  type Department,
} from "./service/departments";
export {
  listDesignations,
  createDesignation,
  updateDesignation,
  deleteDesignation,
  type Designation,
} from "./service/designations";
