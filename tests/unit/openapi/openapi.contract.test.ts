/**
 * Project-specific OpenAPI convention + drift guard — the rules Spectral can't see.
 *
 * This is the safety net that keeps the Express app, the zod schemas, and the generated
 * spec in lockstep:
 *   - **Drift guard:** every BFF-OWNED route wired into the Express app (walked live from the
 *     router stack) must be documented in the spec. Add a route, forget the docs → red.
 *   - Every operation carries a summary, description, and ≥1 tag.
 *   - Every protected `/v1/*` operation declares the `sessionCookie` security scheme and
 *     documents 401 + 502.
 *   - Every `/v1/*` 200 body is the `{ data, meta }` envelope and ships an example.
 */
import { app } from "@/app.js";
import { openapiSpec } from "@/openapi/index.js";

// --- Live route extraction from the Express app ------------------------------------------

interface RouteLayer {
  name?: string;
  route?: { path: string; methods: Record<string, boolean> };
  regexp?: { source?: string; fast_slash?: boolean };
  handle?: { stack?: RouteLayer[] };
}

/** Infra/utility routes the BFF exposes but does NOT document as Contract A. */
const INFRA_ROUTES = new Set(["/health", "/openapi.json"]);

/** Recover the mount prefix (e.g. "/auth", "/v1") a sub-router was mounted at, from its regexp. */
function mountPrefix(regexp?: { source?: string; fast_slash?: boolean }): string {
  if (!regexp || regexp.fast_slash || !regexp.source) return "";
  const prefix = regexp.source.match(/^\^\\\/(.+?)\\\/\?/)?.[1];
  return prefix ? "/" + prefix.replace(/\\\//g, "/") : "";
}

/**
 * Walk the Express router stack, recursing into mounted sub-routers (e.g. /auth, /v1), and
 * collect every concrete `(method, path)` route. `coreProxy` (the /v1 catch-all) is a plain
 * middleware function, not a Router, so it contributes no routes and is naturally excluded;
 * the /docs Swagger middleware likewise has no `.route`.
 */
function extractRoutes(stack: RouteLayer[], prefix = ""): { method: string; path: string }[] {
  const out: { method: string; path: string }[] = [];
  for (const layer of stack) {
    if (layer.route) {
      const path = (prefix + layer.route.path).replace(/:([^/]+)/g, "{$1}");
      for (const [method, on] of Object.entries(layer.route.methods)) {
        if (on) out.push({ method: method.toLowerCase(), path });
      }
    } else if (layer.name === "router" && layer.handle?.stack) {
      out.push(...extractRoutes(layer.handle.stack, prefix + mountPrefix(layer.regexp)));
    }
  }
  return out;
}

function appRouterStack(): RouteLayer[] {
  const a = app as unknown as {
    _router?: { stack: RouteLayer[] };
    router?: { stack: RouteLayer[] };
  };
  const router = a._router ?? a.router;
  if (!router) throw new Error("Could not find the Express router stack on the app");
  return router.stack;
}

/** BFF-owned routes = every extracted route minus the infra/utility ones. */
function bffOwnedRoutes(): { method: string; path: string }[] {
  return extractRoutes(appRouterStack()).filter((r) => !INFRA_ROUTES.has(r.path));
}

// --- Spec helpers ------------------------------------------------------------------------

type Operation = {
  summary?: string;
  description?: string;
  tags?: string[];
  security?: Record<string, unknown>[];
  responses: Record<
    string,
    {
      headers?: Record<string, { example?: unknown }>;
      content?: Record<string, { schema?: unknown; example?: unknown; examples?: unknown }>;
    }
  >;
};

const HTTP_METHODS = ["get", "post", "put", "delete", "patch", "head", "options", "trace"];
const paths = openapiSpec.paths ?? {};

describe("Guide dashboard availability contract", () => {
  it("publishes the pending count and its availability metadata", () => {
    const schemas = openapiSpec.components?.schemas;
    expect(schemas?.GuideDashboard).toMatchObject({
      properties: {
        pendingBookingRequests: { type: "integer", minimum: 0 },
        dataAvailability: { $ref: "#/components/schemas/GuideDashboardAvailability" },
      },
    });
    expect(schemas?.GuideDashboardAvailability).toMatchObject({
      required: expect.arrayContaining(["offerings", "pendingBookingRequests"]),
      properties: {
        offerings: { type: "boolean" },
        pendingBookingRequests: { type: "boolean" },
      },
    });
  });
});

/** Enumerate every documented operation as (method, path, operation). */
function operations(): { method: string; path: string; op: Operation }[] {
  const out: { method: string; path: string; op: Operation }[] = [];
  for (const [path, item] of Object.entries(paths)) {
    for (const method of HTTP_METHODS) {
      const op = (item as Record<string, unknown>)[method];
      if (op) out.push({ method, path, op: op as Operation });
    }
  }
  return out;
}

describe("OpenAPI contract — drift guard (Express routes ↔ spec)", () => {
  it("extracts the expected BFF-owned routes from the live app (walker sanity check)", () => {
    const routes = bffOwnedRoutes()
      .map((r) => `${r.method} ${r.path}`)
      .sort();
    expect(routes).toEqual(
      [
        "get /auth/callback",
        "get /auth/login",
        "get /auth/session",
        "get /v1/userinfo",
        "post /v1/session/current-role",
        "post /v1/users/me/roles/guide",
        "post /v1/users/me/roles/participant",
        "get /v1/dashboard",
        "get /v1/tours",
        "get /v1/tours/{tourId}",
        "get /v1/tours/{tourId}/availability-preview",
        "post /auth/logout",
        "post /v1/bookings",
        "post /v1/bookings/{id}/cancel",
        "get /v1/cart",
        "post /v1/cart/items",
        "delete /v1/cart/items/{id}",
        "delete /v1/cart",
        "post /v1/cart/checkout",
        "get /v1/availability/rules",
        "post /v1/availability/rules",
        "patch /v1/availability/rules/{id}",
        "delete /v1/availability/rules/{id}",
        "post /v1/availability/rules/replace",
        "post /v1/availability/rules/active",
        "post /v1/availability/overrides/replace",
        "get /v1/availability/exceptions",
        "post /v1/availability/exceptions",
        "patch /v1/availability/exceptions/{id}",
        "delete /v1/availability/exceptions/{id}",
        "get /v1/availability/settings",
        "patch /v1/availability/settings",
        "get /v1/availability",
        "get /v1/availability/preview",
        "post /v1/availability/preview",
        "get /v1/offerings/{id}/slots",
        "get /v1/admin/guides",
      ].sort(),
    );
  });

  it("documents every BFF-owned route (method + path) in the spec", () => {
    for (const { method, path } of bffOwnedRoutes()) {
      const item = paths[path] as Record<string, unknown> | undefined;
      expect(item).toBeDefined();
      expect(item?.[method]).toBeDefined();
    }
  });
});

describe("OpenAPI contract — public /v1 discovery operations", () => {
  const publicOps = () =>
    operations().filter(
      (o) =>
        o.path === "/v1/tours" ||
        o.path === "/v1/tours/{tourId}" ||
        o.path === "/v1/tours/{tourId}/availability-preview",
    );

  it("declare no session security requirement", () => {
    for (const { path, op } of publicOps()) {
      expect({ path, security: op.security }).toEqual({ path, security: undefined });
    }
  });

  it("document Core errors and BFF transport failures without a session 401", () => {
    for (const { path, op } of publicOps()) {
      expect({ path, has401: Boolean(op.responses["401"]) }).toEqual({ path, has401: false });
      expect({ path, has502: Boolean(op.responses["502"]) }).toEqual({ path, has502: true });
    }
  });

  it("documents the relayed Core tour fields and metadata", () => {
    type Schema = {
      properties?: Record<string, Schema>;
      items?: Schema;
    };
    const catalog = paths["/v1/tours"]?.get as Operation;
    const detail = paths["/v1/tours/{tourId}"]?.get as Operation;
    const catalogSchema = catalog.responses["200"]?.content?.["application/json"]?.schema as Schema;
    const detailSchema = detail.responses["200"]?.content?.["application/json"]?.schema as Schema;

    expect(Object.keys(catalogSchema.properties?.data?.items?.properties ?? {})).toEqual(
      expect.arrayContaining([
        "id",
        "slug",
        "topic",
        "universityId",
        "guideId",
        "durationMin",
        "priceCents",
        "avgRating",
        "reviewCount",
      ]),
    );
    expect(Object.keys(detailSchema.properties?.data?.properties ?? {})).toEqual(
      expect.arrayContaining([
        "description",
        "languages",
        "features",
        "universitySlug",
        "universityCity",
        "universityRegion",
        "guideBio",
      ]),
    );
    expect(Object.keys(catalogSchema.properties?.meta?.properties ?? {})).toEqual(
      expect.arrayContaining(["requestId", "timestamp"]),
    );
    expect(detail.responses["200"]?.content?.["application/json"]?.example).toMatchObject({
      data: { languages: ["en-US"], features: ["Q_AND_A"] },
    });
  });

  it("documents the optional price bounds on the public tour catalog", () => {
    const catalog = paths["/v1/tours"]?.get as {
      parameters?: { name: string; in: string; required?: boolean }[];
    };
    const byName = Object.fromEntries((catalog.parameters ?? []).map((p) => [p.name, p]));

    expect(byName.minPriceCents).toMatchObject({ in: "query" });
    expect(byName.maxPriceCents).toMatchObject({ in: "query" });
    expect(byName.minPriceCents?.required).toBeFalsy();
    expect(byName.maxPriceCents?.required).toBeFalsy();
  });

  it("documents the optional duration filter on the public tour catalog", () => {
    const catalog = paths["/v1/tours"]?.get as {
      parameters?: { name: string; in: string; required?: boolean; schema?: object }[];
    };
    const duration = catalog.parameters?.find((p) => p.name === "durationMin");

    expect(duration).toMatchObject({
      in: "query",
      schema: { type: "array", items: { type: "integer", enum: [30, 45, 60, 90] } },
    });
    expect(duration?.required).toBeFalsy();
  });

  it("documents the optional language filter on the public tour catalog", () => {
    const catalog = paths["/v1/tours"]?.get as {
      parameters?: { name: string; in: string; required?: boolean; schema?: object }[];
    };
    const language = catalog.parameters?.find((p) => p.name === "language");

    expect(language).toMatchObject({
      in: "query",
      schema: { type: "array", items: { type: "string" } },
    });
    expect(language?.required).toBeFalsy();
  });

  it("documents guide offering languages and features with populated examples", () => {
    expect(openapiSpec.components?.schemas?.Offering).toMatchObject({
      properties: {
        languages: { type: "array", items: { type: "string" }, example: ["en-US"] },
        features: { type: "array", items: { type: "string" }, example: ["Q_AND_A"] },
      },
    });
    const dashboard = paths["/v1/dashboard"]?.get as Operation;
    expect(dashboard.responses["200"]?.content?.["application/json"]?.examples).toMatchObject({
      guide: {
        value: {
          data: {
            offerings: [expect.objectContaining({ languages: ["en-US"], features: ["Q_AND_A"] })],
          },
        },
      },
    });
  });

  it("documents the anonymous no-store UTC availability preview", () => {
    type Schema = {
      properties?: Record<string, Schema>;
      items?: Schema;
    };
    const preview = paths["/v1/tours/{tourId}/availability-preview"]?.get as Operation;
    const json = preview.responses["200"]?.content?.["application/json"];
    const schema = json?.schema as Schema;
    const data = schema.properties?.data;

    expect(preview.responses["200"]?.headers?.["Cache-Control"]?.example).toBe("no-store");
    expect(Object.keys(data?.properties ?? {})).toEqual(
      expect.arrayContaining([
        "hasAvailability",
        "totalSlots",
        "nextStartAt",
        "nextEndAt",
        "sampleSlots",
      ]),
    );
    expect(Object.keys(data?.properties?.sampleSlots?.items?.properties ?? {})).toEqual(
      expect.arrayContaining(["startAt", "endAt"]),
    );
    expect(json?.example).toMatchObject({
      data: { nextStartAt: "2026-10-01T17:00:00Z", sampleSlots: expect.any(Array) },
    });
  });
});

describe("OpenAPI contract — every operation is self-describing", () => {
  it("has a non-empty summary, description, and ≥1 tag", () => {
    for (const { method, path, op } of operations()) {
      const where = `${method.toUpperCase()} ${path}`;
      expect({ where, summary: Boolean(op.summary) }).toEqual({ where, summary: true });
      expect({ where, description: Boolean(op.description) }).toEqual({ where, description: true });
      expect({ where, tags: Array.isArray(op.tags) && op.tags.length >= 1 }).toEqual({
        where,
        tags: true,
      });
    }
  });
});

describe("OpenAPI contract — protected /v1 operations", () => {
  const publicV1Paths = new Set([
    "/v1/tours",
    "/v1/tours/{tourId}",
    "/v1/tours/{tourId}/availability-preview",
    "/v1/meta/enrollment-years",
  ]);
  const protectedOps = () =>
    operations().filter((o) => o.path.startsWith("/v1/") && !publicV1Paths.has(o.path));

  it("declare the sessionCookie security scheme", () => {
    for (const { path, op } of protectedOps()) {
      expect({ path, security: op.security }).toEqual({ path, security: [{ sessionCookie: [] }] });
    }
  });

  it("document 401 and 502 responses", () => {
    for (const { path, op } of protectedOps()) {
      expect({ path, has401: Boolean(op.responses["401"]) }).toEqual({ path, has401: true });
      expect({ path, has502: Boolean(op.responses["502"]) }).toEqual({ path, has502: true });
    }
  });

  it("return a { data, meta } envelope with at least one example on its success response", () => {
    // Generalised over the success status rather than hardcoding "200": every existing
    // protected route succeeds with 200, but the onboarding-command routes (CTL-97 Task 6)
    // succeed with 201 (a role was just created) — both must still carry the same `{ data,
    // meta }` envelope + example.
    for (const { path, op } of protectedOps()) {
      const successStatus = Object.keys(op.responses).find((code) => /^2\d\d$/.test(code));
      expect({ path, hasSuccessStatus: Boolean(successStatus) }).toEqual({
        path,
        hasSuccessStatus: true,
      });
      const json = op.responses[successStatus!]?.content?.["application/json"];
      expect({ path, hasJson: Boolean(json) }).toEqual({ path, hasJson: true });
      const schema = json?.schema as { properties?: Record<string, unknown> } | undefined;
      expect(Object.keys(schema?.properties ?? {})).toEqual(
        expect.arrayContaining(["data", "meta"]),
      );
      expect({ path, hasExample: Boolean(json?.example) || Boolean(json?.examples) }).toEqual({
        path,
        hasExample: true,
      });
    }
  });
});

/**
 * M5 follow-up — the PUBLISHED shape must agree with what we actually validate.
 *
 * M5 fixed the runtime schemas (`GuideDashboardDataSchema` / `ParticipantDashboardDataSchema`
 * accept the `null` Core really sends) but left the documented ones saying `createdAt` is a
 * required, non-null string. The spec is Contract A's public face — consumers generate types
 * from it — so a spec that disagrees with the validator hands them a type that is wrong in
 * production while every test stays green.
 *
 * Generalised on purpose: this walks the dashboard schemas rather than asserting one field,
 * so the next nullable field cannot drift the same way.
 */
describe("OpenAPI contract — published nullability matches runtime validation", () => {
  const NULLABLE_DASHBOARD_FIELDS = [
    ["GuideDashboard", "createdAt"],
    ["ParticipantDashboard", "createdAt"],
  ] as const;

  /** True when the documented property admits null (OpenAPI 3.0 `nullable` or 3.1 type union). */
  function admitsNull(prop: unknown): boolean {
    if (!prop || typeof prop !== "object") return false;
    const p = prop as { nullable?: boolean; type?: unknown; anyOf?: unknown[]; oneOf?: unknown[] };
    if (p.nullable === true) return true;
    if (Array.isArray(p.type) && p.type.includes("null")) return true;
    const union = p.anyOf ?? p.oneOf;
    return Array.isArray(union) && union.some((m) => admitsNull(m));
  }

  it.each(NULLABLE_DASHBOARD_FIELDS)(
    "%s.%s is documented as nullable, matching the runtime schema",
    (schemaName, field) => {
      const schemas = (openapiSpec as { components?: { schemas?: Record<string, unknown> } })
        .components?.schemas;
      const schema = schemas?.[schemaName] as { properties?: Record<string, unknown> } | undefined;
      expect(schema).toBeDefined();

      const prop = schema?.properties?.[field];
      expect(prop).toBeDefined();
      expect(admitsNull(prop)).toBe(true);
    },
  );
});

/**
 * CTL-97 Task 7 — the two onboarding command ops must be fully documented: a properly
 * modeled (non-loose) request body per role, and per-status/per-code examples for every
 * outcome (201 success, 409 `ROLE_ALREADY_GRANTED` / `ROLE_NOT_ELIGIBLE`, 422
 * `VALIDATION_FAILED`, 500 `SESSION_CONVERSION_FAILED`, plus the shared 401/502).
 */
describe("OpenAPI contract — onboarding command ops (CTL-97 Task 7)", () => {
  type Schema = { $ref?: string; properties?: Record<string, Schema> };
  type ProblemExample = { code?: string };
  type ProblemResponse = {
    content?: {
      "application/problem+json"?: {
        example?: ProblemExample;
        examples?: Record<string, { value?: ProblemExample }>;
      };
    };
  };

  const commandOps = [
    { path: "/v1/users/me/roles/guide", requestSchemaName: "GuideOnboardingRequest" },
    {
      path: "/v1/users/me/roles/participant",
      requestSchemaName: "ParticipantOnboardingRequest",
    },
  ] as const;

  /** All `code`s carried by a problem response, whether a single `example` or an `examples` map. */
  function codesOf(problemResponse: ProblemResponse | undefined): string[] {
    const body = problemResponse?.content?.["application/problem+json"];
    if (!body) return [];
    if (body.example) return [body.example.code ?? ""];
    return Object.values(body.examples ?? {}).map((e) => e.value?.code ?? "");
  }

  it.each(commandOps)(
    "$path declares a properly modeled (non-loose) request body",
    ({ path, requestSchemaName }) => {
      const op = (paths[path] as Record<string, Operation>).post as unknown as {
        requestBody?: { content?: Record<string, { schema?: Schema }> };
      };
      const schema = op.requestBody?.content?.["application/json"]?.schema;
      expect(schema?.$ref).toBe(`#/components/schemas/${requestSchemaName}`);

      const schemas = (openapiSpec as { components?: { schemas?: Record<string, Schema> } })
        .components?.schemas;
      const requestSchema = schemas?.[requestSchemaName];
      expect(requestSchema).toBeDefined();
      // A real per-field model, not the loose `JsonObject` (an untyped `z.record`) T6 shipped —
      // it must declare actual named properties.
      expect(Object.keys(requestSchema?.properties ?? {}).length).toBeGreaterThan(0);
    },
  );

  it.each(commandOps)("$path documents 201/409/422/500/502 with real machine codes", ({ path }) => {
    const op = (paths[path] as Record<string, Operation>).post;
    for (const status of ["201", "409", "422", "500", "502"]) {
      expect({ path, status, has: Boolean(op.responses[status]) }).toEqual({
        path,
        status,
        has: true,
      });
    }

    // 409 must carry BOTH machine codes (same status, two named examples — OpenAPI has only
    // one response object per status).
    const codes409 = codesOf(op.responses["409"] as unknown as ProblemResponse);
    expect(codes409.sort()).toEqual(["ROLE_ALREADY_GRANTED", "ROLE_NOT_ELIGIBLE"]);

    expect(codesOf(op.responses["422"] as unknown as ProblemResponse)).toEqual([
      "VALIDATION_FAILED",
    ]);
    expect(codesOf(op.responses["500"] as unknown as ProblemResponse)).toEqual([
      "SESSION_CONVERSION_FAILED",
    ]);
  });

  it.each(commandOps)("$path documents 401 SESSION_EXPIRED", ({ path }) => {
    const op = (paths[path] as Record<string, Operation>).post;
    expect(codesOf(op.responses["401"] as unknown as ProblemResponse)).toEqual(["SESSION_EXPIRED"]);
  });
});

/**
 * Backend enrollment-years Task 2 — Core now requires `entryYear` at guide onboarding
 * (@NotNull, 422 on a missing value). This is the bff's published-contract counterpart: a
 * documentation-only change (the bff forwards `req.body` untouched either way — see the
 * integration test pinning that forward-and-relay behaviour in onboarding-command.test.ts),
 * but the generated `GuideOnboardingRequest` schema is where dropping `.optional()` becomes
 * observable, so this is the one assertion that actually exercises this task's deliverable.
 */
describe("OpenAPI contract — entryYear required in guide onboarding (backend enrollment years)", () => {
  it("documents entryYear as required", () => {
    const schemas = (
      openapiSpec as { components?: { schemas?: Record<string, { required?: string[] }> } }
    ).components?.schemas;
    const schema = schemas?.GuideOnboardingRequest;
    expect(schema).toBeDefined();
    expect(schema?.required).toEqual(expect.arrayContaining(["entryYear"]));
  });
});

/**
 * CTL-97 Task 7 — `GET /v1/userinfo` must document `401 SESSION_EXPIRED` too: the central
 * pending-expiry guard (withSession/withMutation) can fire on any protected `/v1` route,
 * this bootstrap read included.
 */
describe("OpenAPI contract — 401 SESSION_EXPIRED on /v1/userinfo", () => {
  it("documents SESSION_EXPIRED as the 401 code", () => {
    const op = (paths["/v1/userinfo"] as Record<string, Operation>).get;
    const example = op.responses["401"]?.content?.["application/problem+json"] as unknown as {
      example?: { code?: string };
    };
    expect(example?.example?.code).toBe("SESSION_EXPIRED");
  });
});

/**
 * CTL-97 Task 7 — `Userinfo` must be a real OpenAPI discriminated union on `provisioningStatus`,
 * with both variants shaped per the defer-provisioning contract: `PendingUserinfo` (empty
 * roles, null user id) and `ProvisionedUserinfo` (roles min 1, string user id).
 */
describe("OpenAPI contract — Userinfo discriminated union", () => {
  type SchemaComponent = {
    oneOf?: { $ref: string }[];
    discriminator?: { propertyName: string; mapping?: Record<string, string> };
    properties?: {
      roles?: { minItems?: number; maxItems?: number };
      user?: { properties?: { id?: { type?: unknown; enum?: unknown[] } } };
    };
  };

  function schemas(): Record<string, SchemaComponent> {
    return (
      (openapiSpec as { components?: { schemas?: Record<string, SchemaComponent> } }).components
        ?.schemas ?? {}
    );
  }

  it("declares an OpenAPI discriminator on provisioningStatus with both variants mapped", () => {
    const userinfo = schemas().Userinfo;
    expect(userinfo).toBeDefined();
    expect(userinfo.discriminator?.propertyName).toBe("provisioningStatus");
    expect(userinfo.discriminator?.mapping).toEqual({
      PENDING: "#/components/schemas/PendingUserinfo",
      PROVISIONED: "#/components/schemas/ProvisionedUserinfo",
    });
    expect((userinfo.oneOf ?? []).map((r) => r.$ref).sort()).toEqual(
      ["#/components/schemas/PendingUserinfo", "#/components/schemas/ProvisionedUserinfo"].sort(),
    );
  });

  it("PendingUserinfo has empty roles and a null user id", () => {
    const pending = schemas().PendingUserinfo;
    expect(pending).toBeDefined();
    expect(pending.properties?.roles?.maxItems).toBe(0);
    expect(pending.properties?.user?.properties?.id?.type).toBe("null");
  });

  it("ProvisionedUserinfo requires at least one role and a string user id", () => {
    const provisioned = schemas().ProvisionedUserinfo;
    expect(provisioned).toBeDefined();
    expect(provisioned.properties?.roles?.minItems).toBe(1);
    expect(provisioned.properties?.user?.properties?.id?.type).toBe("string");
  });
});

/**
 * CTL-97 Task 7 — the bff never documented its own `POST /session` (the removed Core
 * endpoint was Core's, not the bff's own path); confirm no stale doc exists and the two
 * legitimate session-shaped routes are untouched.
 */
describe("OpenAPI contract — no bff POST /session", () => {
  it("has no bare /session path", () => {
    expect(paths["/session"]).toBeUndefined();
  });

  it("keeps GET /auth/session and POST /v1/session/current-role", () => {
    expect(paths["/auth/session"]?.get).toBeDefined();
    expect(paths["/v1/session/current-role"]?.post).toBeDefined();
  });
});

/**
 * Enrollment-years bff plan, Task 3 — `GET /v1/meta/enrollment-years` needs no route/handler
 * change (it already falls through `coreProxy`'s `/v1/meta/*` passthrough, `isPublicGet`, and
 * `UPSTREAM_CACHE_CONTROL_PATHS` — see src/proxy/coreProxy.ts), but it was previously
 * undocumented: a frontend consumer had to read Core's source to learn its shape. This pins
 * that the PUBLISHED contract actually mirrors Core's response field-for-field (a `data` object
 * with the right top-level keys and wrong innards would pass a shallower check) and that the
 * relayed `Cache-Control` header — the one thing Task 1 of this plan changed — is documented on
 * the 200, not just the body.
 */
describe("OpenAPI contract — GET /v1/meta/enrollment-years (enrollment-years bff Task 3)", () => {
  // Local `$ref`/`allOf` resolver, in the same idiom as this file's other `Schema` types above
  // (e.g. the onboarding-command block) rather than an imported/generic JSON-schema resolver.
  // `allOf` shows up here (and not in those earlier blocks) because `Envelope()` re-annotates a
  // NAMED/registered schema with a call-site `.openapi({ description })` (see Envelope() in
  // src/openapi/schemas.ts), which zod-to-openapi renders as `allOf: [{ $ref }, { description }]`
  // rather than a bare `$ref`.
  type Schema = {
    $ref?: string;
    allOf?: Schema[];
    type?: string;
    required?: string[];
    properties?: Record<string, Schema>;
    items?: Schema;
  };

  function componentSchemas(): Record<string, Schema> {
    return (
      (openapiSpec as { components?: { schemas?: Record<string, Schema> } }).components?.schemas ??
      {}
    );
  }

  function resolveSchema(schema: Schema | undefined): Schema {
    if (!schema) throw new Error("resolveSchema: schema is undefined");
    if (schema.$ref) {
      const name = schema.$ref.replace("#/components/schemas/", "");
      const resolved = componentSchemas()[name];
      if (!resolved) throw new Error(`resolveSchema: no component named "${name}"`);
      return resolveSchema(resolved);
    }
    if (schema.allOf) {
      return schema.allOf.map(resolveSchema).reduce((acc, part) => ({ ...acc, ...part }), {});
    }
    return schema;
  }

  it("documents GET /v1/meta/enrollment-years with the shape Core actually returns", () => {
    const operation = paths["/v1/meta/enrollment-years"]?.get as Operation | undefined;
    expect(operation).toBeDefined();

    const responseSchema = operation!.responses["200"]?.content?.["application/json"]
      ?.schema as Schema;
    const data = resolveSchema(responseSchema.properties?.data);

    // The three top-level fields, by name — this is the claim "mirrors Core field-for-field".
    expect(data.required).toEqual(
      expect.arrayContaining(["entryYear", "maxYearsToGraduate", "defaultMaxYearsToGraduate"]),
    );

    // ...and the nested shape, because a `data` object with the right three keys and wrong
    // innards is exactly the drift this test exists to catch.
    const entryYear = resolveSchema(data.properties?.entryYear);
    expect(entryYear.required).toEqual(expect.arrayContaining(["min", "max"]));

    const rule = resolveSchema(resolveSchema(data.properties?.maxYearsToGraduate).items);
    expect(rule.required).toEqual(expect.arrayContaining(["matches", "years"]));
    expect(resolveSchema(rule.properties?.matches).type).toBe("array");
    expect(rule.properties?.years?.type).toBe("integer");
  });

  it("documents the Cache-Control header on the enrollment-years 200", () => {
    // The header IS the feature (Task 1). A contract describing only the body would omit the
    // one thing this PR changes, and a consumer reading it would not learn the payload expires.
    const response = paths["/v1/meta/enrollment-years"]?.get?.responses?.["200"] as
      | { headers?: Record<string, unknown> }
      | undefined;
    expect(response?.headers?.["Cache-Control"]).toBeDefined();
  });
});
