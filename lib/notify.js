import { col, toObjectId } from "./mongo.js";

/**
 * In-app notification writer + transactional email mirror (CONTRACT §2, §6.1,
 * Assignment-10 §4 Notifications + Optional email notifications).
 *
 * `push()` never throws: a failed notification or email must not fail the
 * business action that produced it. When SMTP env vars are present, every
 * notification that carries a recipient email (or whose user document has an
 * email address) is also emailed via SMTP with branded HTML and plain text.
 */

let transporterPromise = null;

async function getTransporter() {
  const { SMTP_HOST, SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;
  if (!transporterPromise) {
    transporterPromise = import("nodemailer")
      .then(({ default: nodemailer }) =>
        nodemailer.createTransport({
          host: SMTP_HOST,
          port: Number(process.env.SMTP_PORT || 587),
          secure: Number(process.env.SMTP_PORT || 587) === 465,
          auth: { user: SMTP_USER, pass: SMTP_PASS },
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 15_000,
        })
      )
      .catch((error) => {
        transporterPromise = null;
        console.warn("[bechedaw] SMTP transport init failed:", error?.message ?? error);
        return null;
      });
  }
  return transporterPromise;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildEmailHtml({ subject, message, absoluteUrl }) {
  const button = absoluteUrl
    ? `<tr><td style="padding:18px 0 6px"><a href="${escapeHtml(absoluteUrl)}" style="display:inline-block;background:#0f766e;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 22px;border-radius:10px">Open in Bechedaw.com</a></td></tr>`
    : "";
  return `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px;background:#f4f9f6;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #dcebe4;overflow:hidden">
    <tr><td style="background:#0c3f3b;color:#ffffff;padding:20px 28px;font-size:20px;font-weight:700">Bechedaw<span style="color:#5eead4">.com</span></td></tr>
    <tr><td style="padding:28px">
      <h1 style="margin:0 0 14px;font-size:20px;color:#0f172a">${escapeHtml(subject)}</h1>
      <p style="margin:0;font-size:15px;line-height:1.65;color:#334155;white-space:pre-line">${escapeHtml(message)}</p>
      <table role="presentation" cellspacing="0" cellpadding="0">${button}</table>
      <p style="margin:28px 0 0;font-size:12px;color:#64748b">Bechedaw.com — Bangladesh's community marketplace. You are receiving this email because of activity on your account.</p>
    </td></tr>
  </table>
</body></html>`;
}

/** Best-effort transactional email — returns true only after SMTP accepts it. */
export async function sendEmail({ to, subject, text, link = "" }) {
  try {
    const transporter = await getTransporter();
    if (!transporter || !to) return false;
    const clientUrl = (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");
    const absoluteUrl = link ? (link.startsWith("http") ? link : `${clientUrl}${link.startsWith("/") ? "" : "/"}${link}`) : "";
    const info = await transporter.sendMail({
      from: process.env.EMAIL_FROM || `"Bechedaw.com" <${process.env.SMTP_USER}>`,
      to,
      subject,
      text: absoluteUrl ? `${text}\n\nOpen in Bechedaw.com: ${absoluteUrl}` : text,
      html: buildEmailHtml({ subject, message: text, absoluteUrl }),
    });
    const { default: nodemailer } = await import("nodemailer");
    const previewUrl = nodemailer.getTestMessageUrl(info);
    console.info(
      `[bechedaw] email sent to ${to} (messageId: ${info.messageId})${previewUrl ? ` preview: ${previewUrl}` : ""}`
    );
    return true;
  } catch (error) {
    console.warn("[bechedaw] email delivery failed:", error?.message ?? error);
    return false;
  }
}

/** Resolve recipient email from `users` when the caller only supplied userId. */
async function resolveEmail(userId, explicitEmail) {
  if (explicitEmail) return explicitEmail;
  const _id = toObjectId(userId);
  if (!_id) return "";
  try {
    const user = await col("users").findOne({ _id }, { projection: { email: 1 } });
    return user?.email || "";
  } catch {
    return "";
  }
}

/**
 * Write one in-app notification and mirror it to email via SMTP.
 * @param {{ userId: string, type: string, title: string, message: string, link?: string, email?: string }} input
 */
export async function notify({ userId, type, title, message, link = "", email = "" }) {
  const doc = {
    userId: String(userId),
    type,
    title,
    message,
    link,
    isRead: false,
    createdAt: new Date(),
  };

  try {
    await col("notifications").insertOne(doc);
  } catch (error) {
    console.warn("[bechedaw] notification not stored:", error?.message ?? error);
  }

  const recipientEmail = await resolveEmail(userId, email);
  if (recipientEmail) {
    // Fire-and-forget; never block the business request on SMTP latency.
    void sendEmail({ to: recipientEmail, subject: title, text: message, link });
  }

  return doc;
}

/** Notify many recipients at once (e.g. all admins). */
export async function notifyMany(recipients, payload) {
  await Promise.all(recipients.map((r) => notify({ ...payload, userId: r.userId, email: r.email })));
}
