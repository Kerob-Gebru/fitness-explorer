/**
 * emailService.js
 *
 * Dispatches transactional account emails (such as password reset codes) via
 * Resend when RESEND_API_KEY and MAIL_FROM are configured, and falls back
 * cleanly to preview mode when no external email provider is configured.
 */
import { logError, logInfo } from "../utils/logger.js";

const escapeHtml = (value) =>
  String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export const isEmailDeliveryConfigured = () =>
  Boolean(process.env.RESEND_API_KEY?.trim() && process.env.MAIL_FROM?.trim());

export const sendPasswordResetEmail = async ({
  to,
  displayName,
  code,
  resetUrl,
  expiresInMinutes = 15,
}) => {
  if (!isEmailDeliveryConfigured()) {
    logInfo(`Password reset code prepared in preview mode for ${to}.`);
    return { delivered: false, provider: "preview" };
  }

  const apiKey = process.env.RESEND_API_KEY.trim();
  const from = process.env.MAIL_FROM.trim();
  const greeting = displayName ? `Hi ${displayName},` : "Hi,";
  const textBody = [
    greeting,
    "",
    `Your Fitness Explorer password reset code is: ${code}`,
    `This code expires in ${expiresInMinutes} minutes.`,
    resetUrl ? `Reset link: ${resetUrl}` : "",
    "",
    "If you did not request a password reset, you can safely ignore this message.",
  ]
    .filter(Boolean)
    .join("\n");

  const htmlBody = `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111827;">
      <p style="margin:0 0 12px;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 16px;">Use this one-time verification code to reset your Fitness Explorer password:</p>
      <p style="margin:0 0 16px;font-size:28px;font-weight:700;letter-spacing:0.18em;color:#ff5f00;">${escapeHtml(code)}</p>
      <p style="margin:0 0 16px;color:#4b5563;">This code expires in ${escapeHtml(expiresInMinutes)} minutes.</p>
      ${
        resetUrl
          ? `<p style="margin:0 0 20px;"><a href="${escapeHtml(resetUrl)}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:#ff5f00;color:#ffffff;text-decoration:none;font-weight:600;">Reset Password</a></p>`
          : ""
      }
      <p style="margin:0;font-size:13px;color:#6b7280;">If you did not request a password reset, you can safely ignore this email.</p>
    </div>
  `.trim();

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: "Reset your Fitness Explorer password",
        text: textBody,
        html: htmlBody,
      }),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      logError("Password reset email delivery failed:", `${response.status} ${detail}`.trim());
      return { delivered: false, provider: "resend" };
    }

    return { delivered: true, provider: "resend" };
  } catch (error) {
    logError("Password reset email delivery error:", error?.message || String(error));
    return { delivered: false, provider: "resend" };
  }
};
