// Invitations for people who only want NoteDude through an MCP-capable AI assistant.
// Pure validation, pure email rendering, and a service written against explicit ports.
// No Firebase, email SDK, network or Node-only code: adapters live in each host service.

import type { Clock } from "./service.ts";

export class InviteInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InviteInputError";
  }
}

export class NotInviteAdminError extends Error {
  constructor() {
    super("Only a NoteDude administrator can send invitations.");
    this.name = "NotInviteAdminError";
  }
}

const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 40;
// One "@", no whitespace or control characters, and a dotted domain without empty labels.
const EMAIL_PATTERN = /^[^\s@\u0000-\u001f]+@[^\s@\u0000-\u001f.]+(\.[^\s@\u0000-\u001f.]+)+$/;

/** Trims and lowercases an address, rejecting anything that is not a plain mailbox. */
export function normalizeInviteEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) {
    throw new InviteInputError("Enter a valid email address.");
  }
  return email;
}

/** Strips control characters and collapses whitespace; undefined when nothing is left. */
export function normalizeInviteName(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (name === "") return undefined;
  if (name.length > MAX_NAME_LENGTH) {
    throw new InviteInputError(`A first name can be at most ${MAX_NAME_LENGTH} characters.`);
  }
  return name;
}

export interface InviteMail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Gemini CLI reads remote MCP servers from `mcpServers` in settings.json. */
function geminiSettings(connectorUrl: string): string {
  return JSON.stringify({ mcpServers: { notedude: { httpUrl: connectorUrl } } }, null, 2);
}

/**
 * The invitation, with a fixed body so a caller can choose the recipient but never the
 * content. The connector URL must be https because it is shown as the place to sign in.
 */
export function renderInviteEmail(input: {
  connectorUrl: string;
  firstName?: string;
}): Omit<InviteMail, "to"> {
  if (!/^https:\/\/[^\s]+$/.test(input.connectorUrl)) {
    throw new InviteInputError("The connector URL must be an https address.");
  }
  const url = input.connectorUrl;
  const name = normalizeInviteName(input.firstName);
  const subject = "Connect NoteDude to your AI assistant";
  const settings = geminiSettings(url);

  const text = [
    `Hi ${name ?? "there"},`,
    "",
    "You have been invited to NoteDude's MCP connector. It lets your AI assistant save notes to NoteDude and read them back.",
    "",
    "Your connector URL:",
    url,
    "",
    "How to set it up",
    "",
    "Claude (claude.ai or the Claude app)",
    "1. Open Settings, then Connectors.",
    "2. Choose Add custom connector and paste the URL above.",
    "3. When asked, sign in with your Google account and allow access.",
    "",
    "ChatGPT",
    "1. Open Settings, then Connectors, then Advanced settings, and turn on Developer mode.",
    "2. Create a connector, paste the URL above and choose OAuth.",
    "3. Sign in with your Google account and allow access. Availability depends on your ChatGPT plan.",
    "",
    "Gemini (Gemini CLI)",
    "1. Add this to ~/.gemini/settings.json:",
    settings,
    "2. Start Gemini CLI, run /mcp auth notedude, then sign in with your Google account.",
    "",
    "Good to know",
    "- You sign in with Google, and your notes belong to that account.",
    "- Notes you dictate are saved as text. Server-side audio transcription is a paid feature.",
    "",
    "If you were not expecting this invitation, you can ignore this email.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="en"><body style="font-family:system-ui,sans-serif;max-width:36rem;margin:0 auto;padding:1rem;line-height:1.5">
<p>Hi ${escapeHtml(name ?? "there")},</p>
<p>You have been invited to NoteDude's MCP connector. It lets your AI assistant save notes to NoteDude and read them back.</p>
<p><strong>Your connector URL</strong><br><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>
<h3>How to set it up</h3>
<h4>Claude (claude.ai or the Claude app)</h4>
<ol><li>Open Settings, then Connectors.</li><li>Choose Add custom connector and paste the URL above.</li><li>When asked, sign in with your Google account and allow access.</li></ol>
<h4>ChatGPT</h4>
<ol><li>Open Settings, then Connectors, then Advanced settings, and turn on Developer mode.</li><li>Create a connector, paste the URL above and choose OAuth.</li><li>Sign in with your Google account and allow access. Availability depends on your ChatGPT plan.</li></ol>
<h4>Gemini (Gemini CLI)</h4>
<ol><li>Add this to <code>~/.gemini/settings.json</code>:<pre>${escapeHtml(settings)}</pre></li><li>Start Gemini CLI, run <code>/mcp auth notedude</code>, then sign in with your Google account.</li></ol>
<h3>Good to know</h3>
<ul><li>You sign in with Google, and your notes belong to that account.</li><li>Notes you dictate are saved as text. Server-side audio transcription is a paid feature.</li></ul>
<p style="color:#555">If you were not expecting this invitation, you can ignore this email.</p>
</body></html>`;

  return { subject, text, html };
}

export interface InviteAdmins {
  isAdmin(userId: string): Promise<boolean>;
}

export interface InviteStore {
  /** Create-only: "exists" when this address was already invited, so nothing is overwritten. */
  reserve(invite: {
    email: string;
    invitedBy: string;
    invitedAt: number;
  }): Promise<"reserved" | "exists">;
  /** Frees a reservation made by this call, used when the email could not be queued. */
  release(email: string): Promise<void>;
}

export interface InviteMailer {
  send(mail: InviteMail): Promise<void>;
}

export interface InvitationServiceDependencies {
  readonly adminId: string;
  readonly admins: InviteAdmins;
  readonly store: InviteStore;
  readonly mailer: InviteMailer;
  readonly connectorUrl: string;
  readonly clock: Clock;
  /** Throws when the caller's quota is spent; runs before anything is stored. */
  readonly gate?: () => Promise<void>;
}

export type InviteResult = { email: string; status: "sent" | "already_invited" };

export function createInvitationService(deps: InvitationServiceDependencies) {
  return {
    async invite(input: { email: string; firstName?: string }): Promise<InviteResult> {
      if (!(await deps.admins.isAdmin(deps.adminId))) throw new NotInviteAdminError();
      const email = normalizeInviteEmail(input.email);
      const firstName = normalizeInviteName(input.firstName);
      const rendered = renderInviteEmail({
        connectorUrl: deps.connectorUrl,
        ...(firstName === undefined ? {} : { firstName }),
      });
      await deps.gate?.();
      const reservation = await deps.store.reserve({
        email,
        invitedBy: deps.adminId,
        invitedAt: deps.clock.now(),
      });
      if (reservation === "exists") return { email, status: "already_invited" };
      try {
        await deps.mailer.send({ to: email, ...rendered });
      } catch (error) {
        await deps.store.release(email);
        throw error;
      }
      return { email, status: "sent" };
    },
  };
}
