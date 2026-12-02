import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { CaseMonitor, digest } from "../src/services/caseMonitor.js";
import { exampleDocuments } from "../src/monitorRoutes.js";
import { createApp } from "../src/app.js";

const fixed = new Date("2026-12-02T09:00:00Z");
const opened: CaseMonitor[] = [];
function monitor(path = ":memory:", clock = () => fixed) {
  const m = new CaseMonitor(path, clock);
  opened.push(m);
  return m;
}
afterEach(() => {
  for (const m of opened.splice(0)) m.close();
});
function ready(m: CaseMonitor, invoice = "INV-DEMO-001") {
  const c = m.create(
    {
      title: "Invoice review",
      requestedMinor: 10_000_000,
      currency: "USD",
      synthetic: true,
    },
    "analyst",
  );
  return m.putDocuments(
    c.id,
    c.version,
    exampleDocuments(fixed, invoice),
    "analyst",
  );
}
const codes = (m: CaseMonitor, id: string) =>
  m.get(id).assessment.findings.map((f) => f.code);

describe("Evidence monitoring and review lifecycle", () => {
  it("requires four linked document types, then permits named review without settlement authority", () => {
    const m = monitor();
    const c = ready(m);
    expect(c.assessment.outcome).toBe("ready");
    expect(m.authorization(c.id).valid).toBe(false);
    const approved = m.review(
      c.id,
      c.version,
      "approve",
      "Checked all source records",
      "reviewer-1",
    );
    expect(approved.reviewTask.state).toBe("resolved");
    expect(m.authorization(c.id)).toMatchObject({
      valid: true,
      principalCapMinor: 10_000_000,
      settlementEnabled: false,
      chainAnchored: false,
    });
  });
  it("binds an amount conflict to both exact source rows and forbids approval", () => {
    const m = monitor();
    const c = ready(m);
    const documents = exampleDocuments(fixed);
    documents[2]!.rows[0]!.amountMinor = 10_000_000;
    const updated = m.putDocuments(c.id, c.version, documents, "analyst");
    const finding = updated.assessment.findings.find(
      (f) => f.code === "mismatch_amountMinor",
    )!;
    expect(
      finding.references.map((r) => [r.documentId, r.row, r.field, r.value]),
    ).toEqual([
      ["invoice", 1, "amountMinor", "12500000"],
      ["delivery", 1, "amountMinor", "10000000"],
    ]);
    expect(() =>
      m.review(
        c.id,
        updated.version,
        "approve",
        "Override conflict",
        "reviewer",
      ),
    ).toThrow("不能批准");
  });
  it("invalidates approved version on changed evidence; correction never silently reapproves", () => {
    const m = monitor();
    const c = ready(m);
    const approved = m.review(
      c.id,
      c.version,
      "approve",
      "Verified current evidence",
      "reviewer",
    );
    const docs = exampleDocuments(fixed);
    docs[2]!.rows[0]!.amountMinor = 10_000_000;
    const changed = m.putDocuments(c.id, approved.version, docs, "analyst");
    expect(changed.approval?.state).toBe("invalidated");
    expect(m.authorization(c.id).principalCapMinor).toBe(0);
    const corrected = m.putDocuments(
      c.id,
      changed.version,
      exampleDocuments(fixed),
      "analyst",
    );
    expect(corrected.assessment.outcome).toBe("ready");
    expect(m.authorization(c.id).valid).toBe(false);
    m.review(
      c.id,
      corrected.version,
      "approve",
      "Reviewed corrected documents",
      "reviewer",
    );
    expect(m.authorization(c.id).valid).toBe(true);
  });
  it("detects duplicate invoice across cases and invalidates the previous approval", () => {
    const m = monitor();
    const c = ready(m);
    m.review(
      c.id,
      c.version,
      "approve",
      "Checked first application",
      "reviewer",
    );
    const other = ready(m);
    expect(codes(m, c.id)).toContain("duplicate_cross_case");
    expect(codes(m, other.id)).toContain("duplicate_cross_case");
    expect(m.get(c.id).approval?.state).toBe("invalidated");
    expect(m.history(c.id).at(-1)?.kind).toBe("monitor_reassessment");
  });
  it("does not merge invoices with the same number from different sellers", () => {
    const m = monitor();
    const c = ready(m);
    const other = m.create(
      {
        title: "Other seller",
        requestedMinor: 10_000_000,
        currency: "USD",
        synthetic: true,
      },
      "analyst",
    );
    const docs = exampleDocuments(fixed);
    docs.forEach((d) => d.rows.forEach((r) => (r.seller = "Another seller")));
    m.putDocuments(other.id, other.version, docs, "analyst");
    expect(codes(m, c.id)).not.toContain("duplicate_cross_case");
  });
  it("normalizes whitespace and case for internal duplicate matching", () => {
    const m = monitor();
    const c = ready(m);
    const other = m.create(
      {
        title: "Disguised duplicate",
        requestedMinor: 10_000_000,
        currency: "USD",
        synthetic: true,
      },
      "analyst",
    );
    const docs = exampleDocuments(fixed, "  inv-demo-001  ");
    docs.forEach((d) =>
      d.rows.forEach((r) => (r.seller = " HARBOR   COMPONENTS ")),
    );
    m.putDocuments(other.id, other.version, docs, "analyst");
    expect(codes(m, c.id)).toContain("duplicate_cross_case");
  });
  it("treats identical evidence retries as no-ops and preserves approval", () => {
    const m = monitor();
    const c = ready(m);
    const approved = m.review(
      c.id,
      c.version,
      "approve",
      "Reviewed source",
      "reviewer",
    );
    const again = m.putDocuments(
      c.id,
      approved.version,
      exampleDocuments(fixed),
      "analyst",
    );
    expect(again.version).toBe(approved.version);
    expect(again.approval).toEqual(approved.approval);
  });
  it("rejects stale writes rather than overwriting a newer review", () => {
    const m = monitor();
    const c = ready(m);
    m.review(c.id, c.version, "approve", "Reviewed source", "reviewer");
    expect(() =>
      m.putDocuments(c.id, c.version, exampleDocuments(fixed), "analyst"),
    ).toThrow("案件已更新");
  });
  it("invalidates when documents age out, even without incoming evidence", () => {
    let now = fixed;
    const m = monitor(":memory:", () => now);
    const c = ready(m);
    m.review(c.id, c.version, "approve", "Reviewed source", "reviewer");
    now = new Date("2027-04-01T09:00:00Z");
    m.scan();
    expect(codes(m, c.id)).toContain("document_date");
    expect(m.authorization(c.id).valid).toBe(false);
    const count = m.history(c.id).length;
    m.scan();
    expect(m.history(c.id).length).toBe(count);
  });
  it("does not grant approval for missing payment history or accept unknown source fields as proof", () => {
    const m = monitor();
    const c = m.create(
      {
        title: "Incomplete",
        requestedMinor: 1000,
        currency: "USD",
        synthetic: false,
      },
      "analyst",
    );
    const updated = m.putDocuments(
      c.id,
      c.version,
      exampleDocuments(fixed).slice(0, 3),
      "analyst",
    );
    expect(updated.assessment.outcome).toBe("review");
    expect(() =>
      m.review(c.id, updated.version, "approve", "Trust me anyway", "reviewer"),
    ).toThrow();
  });
  it.each([
    ["buyer", "Different Buyer", "mismatch_buyer"],
    ["currency", "EUR", "mismatch_currency"],
    ["orderNumber", "PO-OTHER", "mismatch_orderNumber"],
    ["accepted", false, "delivery_not_accepted"],
  ])("checks %s independently of document count", (field, value, code) => {
    const m = monitor();
    const c = ready(m);
    const docs = exampleDocuments(fixed);
    (docs[2]!.rows[0]! as unknown as Record<string, unknown>)[field as string] =
      value;
    const updated = m.putDocuments(c.id, c.version, docs, "analyst");
    expect(updated.assessment.findings.map((f) => f.code)).toContain(code);
  });
  it("retains prior source snapshots and a verifiable audit hash chain", () => {
    const m = monitor();
    const c = ready(m);
    m.review(c.id, c.version, "approve", "Reviewed source", "reviewer");
    const events = m.history(c.id);
    let previous = "0".repeat(64);
    for (const event of events) {
      const { sequence, hash, ...unsigned } = event;
      expect(unsigned.previousHash).toBe(previous);
      expect(digest(unsigned)).toBe(hash);
      previous = hash;
    }
    const receipt = m.receipt(c.id);
    const { receiptHash, ...unsigned } = receipt;
    expect(digest(unsigned)).toBe(receiptHash);
    expect(events[0]!.snapshot.documents).toHaveLength(0);
    expect(events[1]!.snapshot.documents).toHaveLength(4);
  });
  it("survives restart and serializes updates from separate database connections", () => {
    const dir = mkdtempSync(join(tmpdir(), "sentinel-"));
    const path = join(dir, "cases.sqlite");
    try {
      const first = new CaseMonitor(path, () => fixed);
      const c = ready(first);
      const approved = first.review(
        c.id,
        c.version,
        "approve",
        "Reviewed source",
        "reviewer",
      );
      first.close();
      const second = new CaseMonitor(path, () => fixed);
      const third = new CaseMonitor(path, () => fixed);
      try {
        expect(second.get(c.id).approval).toEqual(approved.approval);
        const docs = exampleDocuments(fixed);
        docs[2]!.rows[0]!.accepted = false;
        second.putDocuments(c.id, approved.version, docs, "analyst");
        expect(() =>
          third.review(
            c.id,
            approved.version,
            "approve",
            "Stale screen review",
            "reviewer",
          ),
        ).toThrow("案件已更新");
        expect(third.authorization(c.id).valid).toBe(false);
      } finally {
        second.close();
        third.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Monitor API trust boundary", () => {
  const analyst = "test-analyst-access-token";
  const reviewer = "test-reviewer-access-token";
  function app() {
    const m = monitor();
    return {
      m,
      api: createApp({
        monitor: m,
        monitorAccess: {
          analystToken: analyst,
          reviewerToken: reviewer,
          reviewerName: "configured-reviewer",
        },
      }),
    };
  }
  it("rejects unauthenticated reads and role escalation", async () => {
    const { api, m } = app();
    const c = ready(m);
    expect((await request(api).get("/api/monitor/cases")).status).toBe(401);
    expect(
      (
        await request(api)
          .post(`/api/monitor/cases/${c.id}/review`)
          .auth(analyst, { type: "bearer" })
          .send({
            version: c.version,
            action: "approve",
            reason: "I approve this",
          })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(api)
          .post("/api/monitor/cases")
          .auth(reviewer, { type: "bearer" })
          .send({ title: "foo", requestedMinor: 1, currency: "USD" })
      ).status,
    ).toBe(403);
  });
  it("rejects client-invented verification fields and impossible dates", async () => {
    const { api, m } = app();
    const c = ready(m);
    const docs = exampleDocuments(fixed);
    docs[0]!.issuedAt = "2026-02-30";
    expect(
      (
        await request(api)
          .put(`/api/monitor/cases/${c.id}/evidence`)
          .auth(analyst, { type: "bearer" })
          .send({ version: c.version, documents: docs })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(api)
          .post(`/api/monitor/cases/${c.id}/review`)
          .auth(reviewer, { type: "bearer" })
          .send({
            version: c.version,
            action: "approve",
            reason: "Checked sources",
            credentialVerified: true,
          })
      ).status,
    ).toBe(400);
  });
  it("uses configured reviewer identity, records changes, and returns zero invalidated authority", async () => {
    const { api, m } = app();
    const c = ready(m);
    const approved = await request(api)
      .post(`/api/monitor/cases/${c.id}/review`)
      .auth(reviewer, { type: "bearer" })
      .send({
        version: c.version,
        action: "approve",
        reason: "Cross-checked all source rows",
      });
    expect(approved.status).toBe(200);
    expect(approved.body.approval.reviewer).toBe("configured-reviewer");
    const docs = exampleDocuments(fixed);
    docs[2]!.rows[0]!.amountMinor = 1;
    expect(
      (
        await request(api)
          .put(`/api/monitor/cases/${c.id}/evidence`)
          .auth(analyst, { type: "bearer" })
          .send({ version: approved.body.version, documents: docs })
      ).status,
    ).toBe(200);
    const authorization = await request(api)
      .get(`/api/monitor/cases/${c.id}/authorization`)
      .auth(reviewer, { type: "bearer" });
    expect(authorization.body).toMatchObject({
      valid: false,
      principalCapMinor: 0,
    });
    expect(
      (
        await request(api)
          .get(`/api/monitor/cases/${c.id}/receipt`)
          .auth(analyst, { type: "bearer" })
      ).body.receiptHash,
    ).toHaveLength(64);
  });
});
