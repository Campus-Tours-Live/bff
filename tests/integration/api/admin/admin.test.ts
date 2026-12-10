import request from "supertest";
import { app } from "@/app.js";
import { coreErr, coreOk, mintSessionCookie, mockCoreByPath } from "../../_helpers.js";

const university = {
  universityId: "c1a2c3d4-0000-4000-8000-000000000003",
  name: "University of Michigan",
  schoolEmail: "maya@umich.edu",
  degree: "Bachelor's Degree",
  major: "History",
  verificationStatus: "PENDING",
};
const application = {
  userId: "a1a2c3d4-0000-4000-8000-000000000001",
  displayName: "Maya Chen",
  email: "maya@example.com",
  status: "PENDING",
  submittedAt: "2026-11-20T18:30:00.123456Z",
  universities: [university],
};
const pageOf = (items: unknown[]) => ({
  items,
  page: 0,
  size: 20,
  totalElements: items.length,
  totalPages: items.length ? 1 : 0,
});

describe("GET /v1/admin/guides", () => {
  const originalFetch = global.fetch;
  let cookie: string;

  beforeEach(() => {
    cookie = mintSessionCookie();
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("returns the page in the { data, meta } envelope with submittedAt as UTC Z", async () => {
    const mock = mockCoreByPath({ "/admin/guides": coreOk(pageOf([application])) });

    const res = await request(app).get("/v1/admin/guides").set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(
      pageOf([{ ...application, submittedAt: "2026-11-20T18:30:00Z" }]),
    );
    expect(res.body.meta.requestId).toBeDefined();
    const [url, init] = mock.mock.calls[0] as [string, RequestInit];
    expect(new URL(url).search).toBe("");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer fake-id-token");
  });

  it("does not pass on fields Core adds later", async () => {
    const extended = {
      ...application,
      dateOfBirth: "2005-01-01",
      universities: [{ ...university, studentIdUrl: "https://example.com/id.png" }],
    };
    mockCoreByPath({ "/admin/guides": coreOk({ ...pageOf([extended]), internal: "x" }) });

    const res = await request(app).get("/v1/admin/guides").set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.text).not.toContain("dateOfBirth");
    expect(res.text).not.toContain("studentIdUrl");
    expect(res.text).not.toContain("internal");
  });

  it("keeps null optional fields and accepts an empty page", async () => {
    const sparse = {
      ...application,
      email: null,
      universities: [{ ...university, schoolEmail: null, degree: null, major: null }],
    };
    mockCoreByPath({ "/admin/guides": coreOk(pageOf([sparse])) });
    const withNulls = await request(app).get("/v1/admin/guides").set("Cookie", cookie);
    expect(withNulls.status).toBe(200);
    expect(withNulls.body.data.items[0].email).toBeNull();
    expect(withNulls.body.data.items[0].universities[0].schoolEmail).toBeNull();

    mockCoreByPath({ "/admin/guides": coreOk(pageOf([])) });
    const empty = await request(app).get("/v1/admin/guides").set("Cookie", cookie);
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual(pageOf([]));
  });

  it("forwards only status, page and limit, safely encoded", async () => {
    const mock = mockCoreByPath({ "/admin/guides": coreOk(pageOf([])) });

    await request(app)
      .get("/v1/admin/guides")
      .query({ status: "REJECTED&page=9", page: "2", limit: "5", other: "x" })
      .set("Cookie", cookie);

    const [url] = mock.mock.calls[0] as [string];
    expect([...new URL(url).searchParams.entries()]).toEqual([
      ["status", "REJECTED&page=9"],
      ["page", "2"],
      ["limit", "5"],
    ]);
  });

  it.each([403, 422])("keeps Core's %i status", async (status) => {
    mockCoreByPath({ "/admin/guides": coreErr(status, { title: "core detail" }) });

    const res = await request(app).get("/v1/admin/guides").set("Cookie", cookie);

    expect(res.status).toBe(status);
    expect(res.body.code).toBe("UPSTREAM_ERROR");
  });

  it("ends the session when Core reports a suspended account", async () => {
    mockCoreByPath({ "/admin/guides": coreErr(403, { code: "ACCOUNT_SUSPENDED" }) });

    const res = await request(app).get("/v1/admin/guides").set("Cookie", cookie);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("ACCOUNT_SUSPENDED");
    expect(String(res.headers["set-cookie"])).toContain("ctl_sess=;");
  });

  it("returns 502 when Core fails", async () => {
    mockCoreByPath({ "/admin/guides": coreErr(500) });
    const res = await request(app).get("/v1/admin/guides").set("Cookie", cookie);
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("CORE_UNAVAILABLE");
  });

  it("returns 401 without a session and never calls Core", async () => {
    const mock = mockCoreByPath({});
    const res = await request(app).get("/v1/admin/guides");
    expect(res.status).toBe(401);
    expect(mock).not.toHaveBeenCalled();
  });

  it("leaves the decision endpoint on the Core proxy", async () => {
    const path = `/admin/guides/${application.userId}/decision`;
    const decided = { userId: application.userId, status: "VERIFIED" };
    const mock = mockCoreByPath({ [path]: coreOk(decided) });

    const res = await request(app)
      .post(`/v1${path}`)
      .set("Cookie", cookie)
      .send({ decision: "APPROVE" });

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(decided);
    expect((mock.mock.calls[0] as [string, RequestInit])[1].method).toBe("POST");
  });
});
