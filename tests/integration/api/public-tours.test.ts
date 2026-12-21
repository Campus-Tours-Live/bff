import { jest } from "@jest/globals";
import request from "supertest";
import { app } from "@/app.js";
import { coreErr, mockCoreByPath } from "../_helpers.js";

const tourSummary = {
  id: "8cc1d6ed-dad7-45bc-b0f1-6e1c8b177ec3",
  title: "North Campus highlights",
  slug: "north-campus-highlights",
  topic: "GENERAL_CAMPUS",
  universityId: "4cc1d6ed-dad7-45bc-b0f1-6e1c8b177ec3",
  universityName: "North Coast University",
  guideId: "6cc1d6ed-dad7-45bc-b0f1-6e1c8b177ec3",
  guideDisplayName: "Maya Chen",
  durationMin: 60,
  priceCents: 4200,
  currency: "USD",
  avgRating: 4.8,
  reviewCount: 24,
};

const coreMeta = {
  requestId: "4b9cb75a-2c07-4dd6-9f38-437d0c49f6f5",
  timestamp: "2026-07-18T21:00:00Z",
};

const availabilityPreview = {
  hasAvailability: true,
  totalSlots: 2,
  nextStartAt: "2026-10-01T17:00:00Z",
  nextEndAt: "2026-10-01T18:00:00Z",
  sampleSlots: [
    { startAt: "2026-10-01T17:00:00Z", endAt: "2026-10-01T18:00:00Z" },
    { startAt: "2026-10-02T17:00:00Z", endAt: "2026-10-02T18:00:00Z" },
  ],
};

function coreTourOk(data: unknown): Response {
  const body = { data, meta: coreMeta };
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe("public tour discovery", () => {
  it("proxies the catalog and filters without a BFF session or bearer token", async () => {
    const mock = mockCoreByPath({ "/tours": coreTourOk([tourSummary]) });

    const res = await request(app).get("/v1/tours?topic=GENERAL_CAMPUS&limit=3");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [tourSummary], meta: coreMeta });
    const [url, init] = mock.mock.calls[0]!;
    expect(String(url)).toBe("http://core.test/tours?topic=GENERAL_CAMPUS&limit=3");
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(headers.Accept).toBe("application/json");
    expect(headers["X-Request-Id"]).toBeDefined();
  });

  it("relays the price bounds to Core verbatim", async () => {
    const mock = mockCoreByPath({ "/tours": coreTourOk([tourSummary]) });

    const res = await request(app).get("/v1/tours?minPriceCents=3000&maxPriceCents=7000");

    expect(res.status).toBe(200);
    const [url] = mock.mock.calls[0]!;
    expect(String(url)).toBe("http://core.test/tours?minPriceCents=3000&maxPriceCents=7000");
  });

  it("relays repeated durations to Core verbatim", async () => {
    const mock = mockCoreByPath({ "/tours": coreTourOk([tourSummary]) });

    const res = await request(app).get("/v1/tours?durationMin=30&durationMin=45");

    expect(res.status).toBe(200);
    const [url] = mock.mock.calls[0]!;
    expect(String(url)).toBe("http://core.test/tours?durationMin=30&durationMin=45");
  });

  it("relays repeated languages to Core verbatim", async () => {
    const mock = mockCoreByPath({ "/tours": coreTourOk([tourSummary]) });

    const res = await request(app).get("/v1/tours?language=es&language=zh");

    expect(res.status).toBe(200);
    const [url] = mock.mock.calls[0]!;
    expect(String(url)).toBe("http://core.test/tours?language=es&language=zh");
  });

  it("proxies an individual tour without a BFF session or bearer token", async () => {
    const tourId = tourSummary.id;
    const tourDetail = {
      ...tourSummary,
      description: "A student-led walk through North Coast University's most popular landmarks.",
      languages: ["en-US"],
      features: ["Q_AND_A"],
      universitySlug: "north-coast",
      universityCity: "Arcata",
      universityRegion: "CA",
      guideBio: "Computer science student and campus ambassador.",
    };
    const mock = mockCoreByPath({ [`/tours/${tourId}`]: coreTourOk(tourDetail) });

    const res = await request(app).get(`/v1/tours/${tourId}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: tourDetail, meta: coreMeta });
    const [, init] = mock.mock.calls[0]!;
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  it("relays an anonymous bounded availability preview with UTC instants and no-store", async () => {
    const tourId = tourSummary.id;
    const mock = mockCoreByPath({
      [`/tours/${tourId}/availability-preview`]: coreTourOk(availabilityPreview),
    });

    const res = await request(app)
      .get(`/v1/tours/${tourId}/availability-preview?from=2026-10-01&to=2026-10-08&limit=2`)
      .set("Authorization", "Bearer must-not-reach-core");

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({ data: availabilityPreview, meta: coreMeta });
    const [url, init] = mock.mock.calls[0]!;
    expect(String(url)).toBe(
      `http://core.test/tours/${tourId}/availability-preview?from=2026-10-01&to=2026-10-08&limit=2`,
    );
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  it("passes a Core availability-preview validation problem through while retaining no-store", async () => {
    const tourId = tourSummary.id;
    const problem = { type: "about:blank", title: "Invalid preview range", status: 422 };
    mockCoreByPath({ [`/tours/${tourId}/availability-preview`]: coreErr(422, problem) });

    const res = await request(app).get(
      `/v1/tours/${tourId}/availability-preview?from=2026-10-08&to=2026-10-01`,
    );

    expect(res.status).toBe(422);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual(problem);
  });

  it("passes a Core discovery error through verbatim", async () => {
    const problem = {
      type: "about:blank",
      title: "Invalid sort: INVALID",
      status: 422,
    };
    mockCoreByPath({ "/tours": coreErr(422, problem) });

    const res = await request(app).get("/v1/tours?sort=INVALID");

    expect(res.status).toBe(422);
    expect(res.body).toEqual(problem);
  });

  it("returns CORE_UNAVAILABLE when Core cannot be reached", async () => {
    global.fetch = jest
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch;

    const res = await request(app).get("/v1/tours");

    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ code: "CORE_UNAVAILABLE" });
  });

  it("serves nested tour paths anonymously too (the whole /tours/* subtree is public)", async () => {
    // Anything under /tours is public discovery, not just the two documented single-segment
    // routes: the proxy forwards a deeper path like /tours/{id}/slots anonymously, with no BFF
    // session and no bearer. (Session-scoped subtrees live elsewhere — see /offerings below.)
    const mock = mockCoreByPath({ "/tours/a-tour/slots": coreTourOk([]) });

    const res = await request(app).get("/v1/tours/a-tour/slots");

    expect(res.status).toBe(200);
    const [url, init] = mock.mock.calls[0]!;
    expect(String(url)).toBe("http://core.test/tours/a-tour/slots");
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  it("keeps participant slots and bookings session-protected", async () => {
    mockCoreByPath({});

    const slots = await request(app).get("/v1/offerings/offering-1/slots");
    const booking = await request(app).post("/v1/bookings").send({ offeringId: "offering-1" });

    expect(slots.status).toBe(401);
    expect(slots.headers["auth-required"]).toBe("reauthenticate");
    expect(booking.status).toBe(401);
    expect(booking.headers["auth-required"]).toBe("reauthenticate");
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
