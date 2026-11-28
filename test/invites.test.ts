import test from "node:test";
import assert from "node:assert/strict";
import {
  InviteInputError,
  NotInviteAdminError,
  createInvitationService,
  normalizeInviteEmail,
  normalizeInviteName,
  renderInviteEmail,
  type InviteMail,
  type InviteStore,
} from "../src/index.ts";

const URL = "https://example.web.app/mcp";

test("normalizes invite email addresses", () => {
  assert.equal(normalizeInviteEmail("  Friend@Example.COM "), "friend@example.com");
  for (const bad of ["", "no-at", "a@b", "a b@c.com", "a@@c.com", "a@c..com", "@c.com", "a@", `${"x".repeat(250)}@c.com`, "a@c.com\nBcc: x@y.com"]) {
    assert.throws(() => normalizeInviteEmail(bad), InviteInputError, bad);
  }
});

test("normalizes the invitee's first name", () => {
  assert.equal(normalizeInviteName(undefined), undefined);
  assert.equal(normalizeInviteName("   "), undefined);
  assert.equal(normalizeInviteName("  Sam   Lee "), "Sam Lee");
  assert.throws(() => normalizeInviteName("x".repeat(41)), InviteInputError);
  assert.equal(normalizeInviteName("Sam\u0000\n"), "Sam");
});

test("renders the invitation with the connector URL and every client's steps", () => {
  const mail = renderInviteEmail({ connectorUrl: URL, firstName: "Sam" });
  assert.match(mail.subject, /NoteDude/);
  for (const part of [mail.text, mail.html]) {
    assert.ok(part.includes(URL));
    assert.match(part, /Claude/);
    assert.match(part, /ChatGPT/);
    assert.match(part, /Gemini/);
  }
  assert.match(mail.text, /^Hi Sam,/);
  assert.match(renderInviteEmail({ connectorUrl: URL }).text, /^Hi there,/);
});

test("escapes the name in HTML and refuses a non-https connector URL", () => {
  const mail = renderInviteEmail({ connectorUrl: URL, firstName: `<b>"Sam"</b>` });
  assert.ok(!mail.html.includes("<b>"));
  assert.ok(mail.html.includes("&lt;b&gt;"));
  assert.throws(() => renderInviteEmail({ connectorUrl: "http://example.com/mcp" }), InviteInputError);
  assert.throws(() => renderInviteEmail({ connectorUrl: "javascript:alert(1)" }), InviteInputError);
});

function fixture(options: { admin?: boolean; exists?: boolean; sendFails?: boolean; gate?: () => Promise<void> } = {}) {
  const sent: InviteMail[] = [];
  const reserved: Array<{ email: string; invitedBy: string; invitedAt: number }> = [];
  const released: string[] = [];
  const store: InviteStore = {
    async reserve(invite) {
      if (options.exists) return "exists";
      reserved.push(invite);
      return "reserved";
    },
    async release(email) {
      released.push(email);
    },
  };
  const service = createInvitationService({
    adminId: "admin-1",
    admins: { isAdmin: async (uid) => (options.admin ?? true) && uid === "admin-1" },
    store,
    mailer: {
      async send(mail) {
        if (options.sendFails) throw new Error("smtp down");
        sent.push(mail);
      },
    },
    connectorUrl: URL,
    clock: { now: () => 1234 },
    ...(options.gate ? { gate: options.gate } : {}),
  });
  return { service, sent, reserved, released };
}

test("an admin invite reserves the address, then sends the rendered email", async () => {
  const { service, sent, reserved } = fixture();
  const result = await service.invite({ email: " Friend@Example.com ", firstName: "Sam" });
  assert.deepEqual(result, { email: "friend@example.com", status: "sent" });
  assert.deepEqual(reserved, [{ email: "friend@example.com", invitedBy: "admin-1", invitedAt: 1234 }]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, "friend@example.com");
  assert.ok(sent[0]?.text.includes(URL));
});

test("a non-admin is refused before anything is stored or sent", async () => {
  const { service, sent, reserved } = fixture({ admin: false });
  await assert.rejects(service.invite({ email: "a@b.com" }), NotInviteAdminError);
  assert.equal(sent.length + reserved.length, 0);
});

test("an address already invited is not emailed again", async () => {
  const { service, sent } = fixture({ exists: true });
  assert.deepEqual(await service.invite({ email: "a@b.com" }), { email: "a@b.com", status: "already_invited" });
  assert.equal(sent.length, 0);
});

test("a failed send releases the reservation so the admin can retry", async () => {
  const { service, released } = fixture({ sendFails: true });
  await assert.rejects(service.invite({ email: "a@b.com" }), /smtp down/);
  assert.deepEqual(released, ["a@b.com"]);
});

test("invalid input and an exhausted quota stop before reserving", async () => {
  const quota = fixture({ gate: async () => { throw new Error("quota"); } });
  await assert.rejects(quota.service.invite({ email: "a@b.com" }), /quota/);
  assert.equal(quota.reserved.length, 0);
  const bad = fixture();
  await assert.rejects(bad.service.invite({ email: "nope" }), InviteInputError);
  assert.equal(bad.reserved.length, 0);
});
