import { col } from "./mongo.js";

/**
 * In-app notification writer + optional email hook (CONTRACT §2, §6.1).
 *
 * `push()` never throws: a failed notification must not fail the business
 * action that produced it. Email is a graceful no-op when SMTP is unset.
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
          secure: Number(process.env.SMTP_PORT) === 465,
          auth: { user: SMTP_USER, pass: SMTP_PASS },
        })
      )
      .catch(() => null);
  }
  return transporterPromise;
}

/** Best-effort transactional email — silently skipped when SMTP is unconfigured. */
export async function sendEmail({ to, subject, text }) {
  try {
    const transporter = await getTransporter();
    if (!transporter || !to) return false;
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to,
      subject,
      text,
    });
    return true;
  } catch (error) {
    console.warn("[bechedaw] email skipped:", error?.message ?? error);
    return false;
  }
}

/**
 * Write one in-app notification and (optionally) mirror it to email.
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

  if (email) {
    // Fire-and-forget; never block the request on SMTP.
    void sendEmail({ to: email, subject: title, text: `${message}\n\n${link}`.trim() });
  }

  return doc;
}

/** Notify many recipients at once (e.g. all admins). */
export async function notifyMany(recipients, payload) {
  await Promise.all(recipients.map((r) => notify({ ...payload, userId: r.userId, email: r.email })));
}
