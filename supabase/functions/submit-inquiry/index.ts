import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const allowedOrigins = new Set([
  "https://herbaetfructus.sk",
  "https://www.herbaetfructus.sk",
]);

const corsHeaders = (origin: string) => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});

const json = (body: Record<string, unknown>, status: number, origin: string) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json" },
  });

const clean = (value: unknown, max = 5000) =>
  String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char] ?? char);

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  if (req.method === "OPTIONS") {
    if (!allowedOrigins.has(origin)) return new Response("Origin not allowed", { status: 403 });
    return new Response("ok", { headers: corsHeaders(origin) });
  }
  if (req.method !== "POST") return json({ success: false, message: "Nepovolená metóda." }, 405, origin);
  if (!allowedOrigins.has(origin)) return json({ success: false, message: "Nepovolený pôvod požiadavky." }, 403, origin);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const legacyServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  let secretKey = "";
  try {
    const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    secretKey = String(secretKeys.default ?? Object.values(secretKeys)[0] ?? "");
  } catch { /* Older projects expose the legacy service-role variable. */ }
  const serviceKey = legacyServiceKey || secretKey;
  if (!supabaseUrl || !serviceKey) {
    console.error("Missing Supabase server environment.");
    return json({ success: false, message: "Server momentálne nie je správne nakonfigurovaný." }, 500, origin);
  }

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 30000) return json({ success: false, message: "Formulár je príliš veľký." }, 413, origin);
    body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid body");
  } catch {
    return json({ success: false, message: "Formulár sa nepodarilo prečítať. Skúste to znova." }, 400, origin);
  }

  if (clean(body._honey, 200)) {
    // Bots receive a generic success response; no data is stored.
    return json({ success: true }, 200, origin);
  }

  const name = clean(body.meno, 120);
  const email = clean(body.email, 254).toLowerCase();
  const message = clean(body.sprava, 4000);
  const selected = clean(body["Vybrané odrody a množstvá"], 12000);
  const submissionId = clean(body.submission_id, 36);
  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !selected || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId)) {
    return json({ success: false, message: "Skontrolujte meno, e-mail a výber odrôd." }, 400, origin);
  }

  const supabaseHeaders = {
    "apikey": serviceKey,
    "Authorization": `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };

  const payload = {
    "_subject": "Nový nezáväzný dopyt – Herba et Fructus",
    "meno": name,
    "email": email,
    "sprava": message,
    "Vybrané odrody a množstvá": selected,
  };

  let inquiry: { id: string; email_status: string; resend_id?: string | null } | null = null;
  const insertResponse = await fetch(`${supabaseUrl}/rest/v1/inquiries`, {
    method: "POST",
    headers: { ...supabaseHeaders, "Prefer": "return=representation" },
    body: JSON.stringify({
      submission_id: submissionId,
      customer_name: name,
      customer_email: email,
      message,
      selected_varieties: selected,
      payload,
      email_status: "pending",
    }),
  });

  if (insertResponse.ok) {
    const rows = await insertResponse.json();
    inquiry = rows?.[0] ?? null;
  } else if (insertResponse.status === 409) {
    const existing = await fetch(`${supabaseUrl}/rest/v1/inquiries?submission_id=eq.${submissionId}&select=id,email_status,resend_id&limit=1`, {
      headers: supabaseHeaders,
    });
    if (existing.ok) inquiry = (await existing.json())?.[0] ?? null;
  } else {
    console.error("Could not save inquiry:", insertResponse.status, await insertResponse.text());
    return json({ success: false, message: "Dopyt sa nepodarilo bezpečne uložiť. Skúste to znova." }, 500, origin);
  }

  if (!inquiry) return json({ success: false, message: "Dopyt sa nepodarilo overiť. Skúste to znova." }, 500, origin);
  if (inquiry.email_status === "sent") return json({ success: true, message: "Dopyt bol úspešne odoslaný." }, 200, origin);

  const resendKey = Deno.env.get("RESEND_API_KEY") ?? "";
  const from = Deno.env.get("RESEND_FROM_EMAIL") || "Herba et Fructus <dopyty@herbaetfructus.sk>";
  if (!resendKey || !from) {
    console.error("Inquiry saved but Resend secrets are not configured.");
    return json({
      success: false,
      saved: true,
      message: "Dopyt sa bezpečne uložil, ale e-mailové odosielanie ešte nie je dokončené. Správca musí nastaviť Resend.",
    }, 503, origin);
  }

  const settingsResponse = await fetch(`${supabaseUrl}/rest/v1/site_content?id=eq.settings&select=content&limit=1`, {
    headers: supabaseHeaders,
  });
  if (!settingsResponse.ok) {
    console.error("Could not load recipient settings:", settingsResponse.status);
    return json({ success: false, saved: true, message: "Dopyt je uložený, ale nepodarilo sa načítať adresu príjemcu." }, 503, origin);
  }
  const settingsRows = await settingsResponse.json();
  const recipient = clean(settingsRows?.[0]?.content?.email, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return json({ success: false, saved: true, message: "Dopyt je uložený, ale cieľový e-mail nie je správne nastavený." }, 503, origin);
  }

  const html = `
    <h2>Nový nezáväzný dopyt – Herba et Fructus</h2>
    <p><strong>Meno:</strong> ${escapeHtml(name)}</p>
    <p><strong>E-mail:</strong> ${escapeHtml(email)}</p>
    <p><strong>Vybrané odrody a množstvá:</strong></p>
    <pre style="white-space:pre-wrap;font-family:Arial,sans-serif">${escapeHtml(selected)}</pre>
    <p><strong>Správa:</strong></p>
    <p style="white-space:pre-wrap">${escapeHtml(message || "Bez doplňujúcej správy.")}</p>
    <hr><p>Ide o nezáväzný dopyt. Číslo dopytu: ${escapeHtml(inquiry.id)}</p>
  `;

  const emailResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [recipient],
      reply_to: email,
      subject: "Nový nezáväzný dopyt – Herba et Fructus",
      html,
      text: `Meno: ${name}\nE-mail: ${email}\n\nVybrané odrody:\n${selected}\n\nSpráva:\n${message || "Bez doplňujúcej správy."}`,
    }),
  });

  const emailResult = await emailResponse.json().catch(() => ({}));
  if (!emailResponse.ok || !emailResult.id) {
    const errorText = clean(emailResult.message ?? emailResult.name ?? "Resend odmietol odoslanie.", 500);
    await fetch(`${supabaseUrl}/rest/v1/inquiries?id=eq.${inquiry.id}`, {
      method: "PATCH",
      headers: { ...supabaseHeaders, "Prefer": "return=minimal" },
      body: JSON.stringify({ email_status: "failed", email_error: errorText }),
    });
    console.error("Resend delivery failed:", emailResponse.status, errorText);
    return json({ success: false, saved: true, message: "Dopyt je bezpečne uložený, ale e-mail sa nepodarilo odoslať. Skúste to neskôr alebo nás kontaktujte iným spôsobom." }, 502, origin);
  }

  await fetch(`${supabaseUrl}/rest/v1/inquiries?id=eq.${inquiry.id}`, {
    method: "PATCH",
    headers: { ...supabaseHeaders, "Prefer": "return=minimal" },
    body: JSON.stringify({ email_status: "sent", resend_id: emailResult.id, notified_at: new Date().toISOString(), email_error: null }),
  });

  return json({ success: true, message: "Dopyt bol úspešne odoslaný." }, 200, origin);
});
