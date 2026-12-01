import { Router } from "express";
import { withSession } from "../_shared/index.js";
import { listGuideApplications } from "./handlers.js";

/**
 * Admin reads. Core enforces the ADMIN role. Only the exact GET path is served here, so
 * `POST /v1/admin/guides/:userId/decision` still goes through the Core proxy.
 *
 * `withSession` rather than `withMutation`: the response contains applicants' emails, and
 * `withSession` also ends the session when Core reports a suspended or deleted account.
 */
export const adminRoutes: Router = Router();

adminRoutes.get("/admin/guides", withSession(listGuideApplications));
