import type { Request, Response } from "express";
import { sendData, toZ, type CoreClient } from "../_shared/index.js";
import { AdminGuideApplicationPageSchema } from "../../openapi/schemas.js";

/** Core's `AdminGuideApplicationUniversity` (Contract B, CTL-142). */
interface CoreGuideApplicationUniversity {
  universityId: string;
  name: string;
  schoolEmail: string | null;
  degree: string | null;
  major: string | null;
  verificationStatus: string;
}

/** Core's `AdminGuideApplicationResponse` (Contract B, CTL-142). */
interface CoreGuideApplication {
  userId: string;
  displayName: string;
  email: string | null;
  status: string;
  submittedAt: string;
  universities: CoreGuideApplicationUniversity[];
}

interface CorePage<T> {
  items: T[];
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
}

/**
 * Copies named fields instead of spreading Core's object. These rows hold personal data, so a
 * field Core adds later must not reach the browser until Contract A includes it.
 */
function reshapeApplication(a: CoreGuideApplication) {
  return {
    userId: a.userId,
    displayName: a.displayName,
    email: a.email,
    status: a.status,
    submittedAt: toZ(a.submittedAt),
    universities: a.universities.map((u) => ({
      universityId: u.universityId,
      name: u.name,
      schoolEmail: u.schoolEmail,
      degree: u.degree,
      major: u.major,
      verificationStatus: u.verificationStatus,
    })),
  };
}

/**
 * `GET /v1/admin/guides`: a page of guide applications. `status`, `page` and `limit` go to Core
 * unchanged. Core owns the defaults, limits and validation.
 */
export async function listGuideApplications(
  req: Request,
  res: Response,
  core: CoreClient,
): Promise<void> {
  const params = new URLSearchParams();
  for (const key of ["status", "page", "limit"]) {
    const value = req.query[key];
    if (typeof value === "string") params.set(key, value);
  }
  const qs = params.toString();
  const raw = await core.get<CorePage<CoreGuideApplication>>(`/admin/guides${qs ? `?${qs}` : ""}`);
  sendData(
    res,
    {
      items: raw.items.map(reshapeApplication),
      page: raw.page,
      size: raw.size,
      totalElements: raw.totalElements,
      totalPages: raw.totalPages,
    },
    AdminGuideApplicationPageSchema,
  );
}
