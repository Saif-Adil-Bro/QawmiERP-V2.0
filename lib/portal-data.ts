import { cache } from "react";
import { linkedStudents, webIdentity, hasRole } from "./portal/identity";
import { studentRoles } from "./portal/rules";
import { createClient } from "./supabase/server";

export const getPortalStudentData = cache(
  async (requestedStudentId?: string) => {
    const i = await webIdentity();
    if (!i || !hasRole(i, [...studentRoles, "super_admin", "admin", "muhtamim"])) return null;
    const { students, child, meta, madrasaPrefix, showStudentIdPrefix } = await linkedStudents(
      i,
      requestedStudentId,
    );
    return {
      students,
      child,
      meta,
      user: i.user,
      userData: i.userRow,
      madrasaId: i.tenant,
      madrasaPrefix:
        showStudentIdPrefix === false
          ? ""
          : madrasaPrefix || meta.id_prefix || meta.prefix || meta.short_code || "",
      showStudentIdPrefix,
      adminClient: i.db,
      supabase: await createClient(),
    };
  },
);
