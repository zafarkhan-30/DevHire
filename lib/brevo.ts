// Adds newsletter signups to a Brevo (brevo.com) contact list. Settings live in .env.local (see .env.example):
// BREVO_API_KEY from Brevo → SMTP & API → API Keys, and BREVO_LIST_ID, the number of the list that newsletter
// subscribers go into (Brevo → Contacts → Lists). Without both, nothing is sent and signups are only emailed to the team.
// A contact that is already on the list is updated, not duplicated.
import type { Lead } from "@/lib/email";

function settings() {
  const key = process.env.BREVO_API_KEY;
  const list = Number(process.env.BREVO_LIST_ID);
  if (!key || !Number.isInteger(list) || list <= 0) return null;
  return { key, list };
}

export const brevoConfigured = () => settings() !== null;

// Returns true when Brevo saved the contact, false when it refused, null when Brevo is not set up.
export async function addToBrevo(lead: Lead): Promise<boolean | null> {
  const s = settings();
  if (!s || !lead.email) return null;
  try {
    const response = await fetch("https://api.brevo.com/v3/contacts", {
      method: "POST",
      headers: { "api-key": s.key, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        email: lead.email,
        listIds: [s.list],
        updateEnabled: true,
        ...(lead.page ? { attributes: { SIGNUP_PAGE: lead.page.slice(0, 200) } } : {}),
      }),
    });
    // 201: created, 204: existing contact updated.
    if (response.ok) return true;
    console.error("[newsletter] Brevo error", response.status, await response.text());
    return false;
  } catch (error) {
    console.error("[newsletter] Brevo request failed", error);
    return false;
  }
}
