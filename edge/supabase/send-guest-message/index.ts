// SHEREHE HUB - send-guest-message
// Sends WhatsApp or SMS to a guest OR a contributor of the signed-in user's event.
// Secrets: NEXTSMS_API_TOKEN, NEXTSMS_SENDER (approved Sender ID), (optional) NEXTSMS_BASE_URL
//          WhatsApp via NextSMS (V127.92): NEXTSMS_WA_TEMPLATE (approved template name) turns it on;
//            (optional) NEXTSMS_WA_ACCOUNT (default "Sherehehub Tz")
//          WhatsApp via Meta Cloud API (older, still supported): WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID
//          (optional) DAILY_MESSAGE_CAP
// V59 hardening: per-user daily sending cap + message length limit (stops abuse of the shared WhatsApp/SMS gateway).
// V118: SMS goes through NextSMS only (Infobip and Africa's Talking removed).
// V127.12: contributors (no guest_id) are accepted too; the number must belong to a contributor of the caller's own event (RLS applies).
//          Phone numbers are normalised (spaces, +255, 255, 0, 9 digits) and clear errors are returned.
// V127.92: WhatsApp invitations go through NextSMS as an approved template:
//          image header = the guest's own card (generated-cards/<event>/og/<guest>.jpg),
//          body {name} {event}, "Visit website" button ending with <event>/<guest>/<type> (opens the guest's /i/ link).
//          Send { test: true } to validate with NextSMS's test endpoint (nothing sent, nothing charged).
// V127.93: template sherehe_kadi_ramani: body {name} {event} {date} {venue} {map}.
//          NEXTSMS_WA_OWNER_ONLY=1 keeps the template path for the owner's own events only (rollout / testing).
import { createClient } from "npm:@supabase/supabase-js@2";

const WHATSAPP_TOKEN = Deno.env.get("WHATSAPP_TOKEN") || "";
const WHATSAPP_PHONE_NUMBER_ID = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") || "";
const NEXTSMS_API_TOKEN = Deno.env.get("NEXTSMS_API_TOKEN") || "";
const NEXTSMS_SENDER = Deno.env.get("NEXTSMS_SENDER") || "";
const NEXTSMS_BASE_URL = (Deno.env.get("NEXTSMS_BASE_URL") || "https://messaging-service.co.tz").replace(/\/+$/, "");
const NEXTSMS_WA_TEMPLATE = (Deno.env.get("NEXTSMS_WA_TEMPLATE") || "").trim();
const LEGACY_TPL = /kadi[ _]?ramani/i.test(NEXTSMS_WA_TEMPLATE);
const NEXTSMS_WA_ACCOUNT = (Deno.env.get("NEXTSMS_WA_ACCOUNT") || "Sherehehub Tz").trim();
const NEXTSMS_WA_OWNER_ONLY = (Deno.env.get("NEXTSMS_WA_OWNER_ONLY") || "") === "1";
const SITE = "https://www.sherehehubtz.com";
const SW_MONTHS = ["Januari", "Februari", "Machi", "Aprili", "Mei", "Juni", "Julai", "Agosti", "Septemba", "Oktoba", "Novemba", "Desemba"];
function swDate(d: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ""));
  if (!m) return "itakayotangazwa";
  return `${Number(m[3])} ${SW_MONTHS[Number(m[2]) - 1] || ""} ${m[1]}`.trim();
}
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const DAILY_CAP = Math.max(1, Number(Deno.env.get("DAILY_MESSAGE_CAP") || "500"));
const MAX_LEN = 1000;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 200 });

// Tanzanian numbers: 255XXXXXXXXX (12 digits). Accepts 0712 345 678, +255 712 345 678, 255712345678, 00255..., 712345678.
function toE164(phone: string): string {
  let d = String(phone || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("255")) { /* already international */ }
  else if (d.startsWith("0")) d = "255" + d.slice(1);
  else if (d.length === 9) d = "255" + d;
  return "+" + d;
}
function validTz(e164: string): boolean { return /^\+255[67]\d{8}$/.test(e164); }
const bearer = (t: string) => "Bearer " + t;

async function sendWhatsApp(to: string, message: string) {
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) throw new Error("WhatsApp Cloud API is not configured (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID).");
  const res = await fetch(`https://graph.facebook.com/v20.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { Authorization: bearer(WHATSAPP_TOKEN), "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: toE164(to).replace("+", ""), type: "text", text: { body: message } }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || "WhatsApp API error");
  return data;
}

// Reads a NextSMS v2 send answer. Accepted = status id 50/51/52/88 (pending / on its way) or 73/77/108/109 (delivered / sent).
function readNextSms(res: Response, raw: string, label: string) {
  if (res.status === 401 || res.status === 403) throw new Error(`NextSMS rejected the token (HTTP ${res.status}).`);
  // messageId is a 19-digit number: read it as text so it is not rounded
  let data: any = null;
  try { data = JSON.parse(raw.replace(/("messageId"\s*:\s*)(\d{12,})/g, '$1"$2"')); } catch (_e) { /* unreadable */ }
  const m = data?.messages?.[0];
  if (!m?.status) {
    const errs = data?.errors && typeof data.errors === "object" ? " " + JSON.stringify(data.errors).slice(0, 160) : "";
    throw new Error(`NextSMS ${label} error (HTTP ${res.status}): ${String(data?.message || data?.error || raw).slice(0, 160)}${errs}`);
  }
  const id = Number(m.status.id), group = Number(m.status.groupId);
  const accepted = [50, 51, 52, 88, 73, 77, 108, 109].includes(id) || (group === 18 && id !== 57);
  if (!accepted) throw new Error(`${label} rejected by NextSMS: ${m.status.name || id}${m.status.description ? " - " + String(m.status.description).slice(0, 100) : ""}`);
  return { provider: label === "WhatsApp" ? "nextsms-whatsapp" : "nextsms", id: m.messageId ? String(m.messageId) : null, status: m.status };
}

// NextSMS Messaging Service API V2: POST /api/sms/v2/text/single with a Bearer token.
async function sendSmsNextSms(to: string, message: string) {
  if (!NEXTSMS_API_TOKEN) throw new Error("SMS gateway is not configured (NEXTSMS_API_TOKEN).");
  if (!NEXTSMS_SENDER) throw new Error("SMS gateway is not configured (NEXTSMS_SENDER).");
  const e164 = toE164(to);
  if (!validTz(e164)) throw new Error(`The phone number ${String(to).slice(0, 20)} is not a valid Tanzanian mobile number (use e.g. 0712 345 678).`);
  const res = await fetch(`${NEXTSMS_BASE_URL}/api/sms/v2/text/single`, {
    method: "POST",
    headers: { Authorization: bearer(NEXTSMS_API_TOKEN), "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ from: NEXTSMS_SENDER, to: e164.replace("+", ""), text: message, flash: 0 }),
  });
  return readNextSms(res, await res.text(), "SMS");
}

// NextSMS WhatsApp template: POST /api/whatsapp/v2/text/single (or /test/ for a dry run).
async function sendWhatsAppNextSms(o: { to: string; vars: Record<string, string>; image: string; linkTail: string; ref: string; test: boolean }) {
  if (!NEXTSMS_API_TOKEN) throw new Error("WhatsApp gateway is not configured (NEXTSMS_API_TOKEN).");
  const e164 = toE164(o.to);
  if (!validTz(e164)) throw new Error(`The phone number ${String(o.to).slice(0, 20)} is not a valid Tanzanian mobile number (use e.g. 0712 345 678).`);
  const body = {
    account: NEXTSMS_WA_ACCOUNT,
    template: NEXTSMS_WA_TEMPLATE,
    to: [Number(e164.replace("+", ""))],
    /* V127.113: the template text was saved with double braces ({{name}}), so NextSMS reads its keys as "{name".
       Send each value under both spellings so it works whichever way the template is stored. */
    /* V127.113: the first template ("Sherehe Kadi Ramani") was saved with double braces, so NextSMS reads its keys as "{name"
       and it has no {type}. Newer templates use single braces and also show the card type. */
    personalisation: [LEGACY_TPL
      ? Object.fromEntries(Object.entries(o.vars).filter(([k]) => k !== "type").flatMap(([k, v]) => [[k, v], ["{" + k, v]]))
      : o.vars],
    header: { images: [{ file: o.image, name: "" }] },
    button: { personalisation: { url_link: { parameters: [o.linkTail] } } },
    reference: o.ref.slice(0, 50),
  };
  const path = o.test ? "/api/whatsapp/v2/test/text/single" : "/api/whatsapp/v2/text/single";
  /* V127.113: NextSMS keeps the template under its display name ("Sherehe Kadi Ramani"), while the secret may hold the
     Meta-style name ("sherehe_kadi_ramani"). Try the name as set first, then the display form, only when NextSMS says the
     template name is unknown. */
  const names = [...new Set([NEXTSMS_WA_TEMPLATE, NEXTSMS_WA_TEMPLATE.replace(/_/g, " ").replace(/\s+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase())])].filter(Boolean);
  let last: Response | null = null, lastText = "";
  for (const name of names) {
    const res = await fetch(`${NEXTSMS_BASE_URL}${path}`, {
      method: "POST",
      headers: { Authorization: bearer(NEXTSMS_API_TOKEN), "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ ...body, template: name }),
    });
    const text = await res.text();
    last = res; lastText = text;
    if (!(res.status === 422 && /template name/i.test(text))) break;
  }
  return readNextSms(last as Response, lastText, "WhatsApp");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const { channel, message, event_id, guest_id, to, test } = await req.json();
    if (!channel || !message || !event_id || (!guest_id && !to)) throw new Error("channel, message, event_id and guest_id (or the contributor's phone) are required.");
    if (typeof message !== "string" || message.length > MAX_LEN) throw new Error(`The message is too long (maximum ${MAX_LEN} characters).`);

    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: req.headers.get("Authorization") || "" } },
    });

    let phone = "";
    let guest: { id: string; phone: string | null; name: string | null; card_type: string | null } | null = null;
    if (guest_id) {
      // Confirm this guest belongs to the user's own event (RLS applies through their JWT).
      const { data, error: gErr } = await userClient.from("guests").select("id,phone,name,card_type").eq("id", guest_id).eq("event_id", event_id).maybeSingle();
      if (gErr) throw new Error("Could not check the guest (" + String(gErr.message || gErr).slice(0, 80) + "). Please try again.");
      if (!data) throw new Error("This guest is not saved on the server yet (or you do not have permission). Reload the page and try again.");
      if (!data.phone) throw new Error("This guest has no phone number.");
      guest = data; phone = data.phone;
    } else {
      // Contributor: the number must belong to a contributor of this event that the caller may read (owner, co-host, treasurer or admin via RLS).
      const digits = String(to).replace(/\D/g, "").slice(-9);
      if (digits.length < 9) throw new Error("This contributor does not have a valid phone number.");
      const { data: rows, error: cErr } = await userClient.from("contributors").select("phone").eq("event_id", event_id).is("archived_at", null).limit(5000);
      const hit = (rows || []).find((r: { phone: string | null }) => String(r.phone || "").replace(/\D/g, "").slice(-9) === digits);
      if (cErr || !hit) throw new Error("You do not have permission to message this contributor.");
      phone = String(hit.phone);
    }

    // Daily cap per account (RLS limits message_logs to the caller's own events). A dry run does not count.
    if (!test) {
      const since = new Date(Date.now() - 24 * 3600e3).toISOString();
      const { count } = await userClient.from("message_logs").select("id", { count: "exact", head: true }).gte("created_at", since).neq("status", "Failed");
      if ((count || 0) >= DAILY_CAP) throw new Error(`Daily sending limit reached (${DAILY_CAP} messages in 24 hours). Please try again later or contact support.`);
    }

    let providerMessageId: string | null = null, provider = channel;
    if (channel === "whatsapp") {
      let useTpl = !!(NEXTSMS_WA_TEMPLATE && guest);
      if (useTpl && NEXTSMS_WA_OWNER_ONLY) {
        const { data: u } = await userClient.auth.getUser();
        const { data: prof } = u?.user ? await userClient.from("profiles").select("is_owner").eq("id", u.user.id).maybeSingle() : { data: null };
        const { data: own } = u?.user ? await userClient.from("events").select("id").eq("id", event_id).eq("owner_id", u.user.id).maybeSingle() : { data: null };
        useTpl = !!(prof?.is_owner && own);
      }
      if (useTpl && guest) {
        const { data: ev } = await userClient.from("events").select("id,event_name,event_date,venue,maps_url,google_maps_url").eq("id", event_id).maybeSingle();
        if (!ev) throw new Error("You do not have permission to message guests of this event.");
        const image = `${SUPABASE_URL}/storage/v1/object/public/generated-cards/${encodeURIComponent(String(event_id))}/og/${encodeURIComponent(String(guest.id))}.jpg`;
        const head = await fetch(image, { method: "HEAD" }).catch(() => null);
        if (!head || !head.ok) throw new Error("The guest's card image is not ready yet. Open the invitation once (or press Send again) so the card can be prepared.");
        const linkTail = [event_id, guest.id, guest.card_type || "Single"].map((s) => encodeURIComponent(String(s))).join("/");
        const hasMap = !!String(ev.google_maps_url || ev.maps_url || "").trim();
        const vars = {
          name: String(guest.name || "").trim() || "Mgeni",
          event: String(ev.event_name || "").trim() || "Sherehe",
          date: swDate(ev.event_date),
          venue: String(ev.venue || "").trim() || "Utajulishwa",
          type: String(guest.card_type || "Single").trim().toUpperCase(),
          map: hasMap ? `${SITE}/m/${encodeURIComponent(String(event_id))}` : `${SITE}/i/${linkTail}`,
        };
        const result = await sendWhatsAppNextSms({ to: phone, vars, image: image + "?v=" + Date.now(), linkTail, ref: "inv-" + String(guest.id).replace(/[^a-z0-9]/gi, "").slice(0, 40), test: !!test });
        providerMessageId = result.id; provider = result.provider;
        if (test) return json({ ok: true, test: true, provider, status: result.status });
      } else {
        if (test) throw new Error("WhatsApp template is not configured (NEXTSMS_WA_TEMPLATE).");
        const result = await sendWhatsApp(phone, message);
        providerMessageId = result?.messages?.[0]?.id || null;
        provider = "whatsapp-cloud-api";
      }
    } else if (channel === "sms") {
      if (test) throw new Error("Test mode is only for WhatsApp.");
      const result = await sendSmsNextSms(phone, message);
      providerMessageId = result.id;
      provider = result.provider;
    } else throw new Error("Unknown channel: " + channel);

    return json({ ok: true, provider, provider_message_id: providerMessageId });
  } catch (err) {
    // Status 200 on purpose so the app can read the error and fall back to the wa.me / sms: link.
    return json({ ok: false, error: String((err as Error)?.message || err) });
  }
});
