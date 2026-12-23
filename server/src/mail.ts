import nodemailer from 'nodemailer';
import { config } from './config.ts';

export type Mail = { to: string; subject: string; text: string; links?: { label: string; url: string }[] };
/** Emails captured when no SMTP server is configured (development and tests). */
export const outbox: Mail[] = [];
const transport = config.smtpUrl ? nodemailer.createTransport(config.smtpUrl) : null;
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function sendMail(m: Mail) {
  if (!transport) {
    if (config.production) throw new Error('SMTP_URL is not configured');
    outbox.push(m); if (outbox.length > 200) outbox.shift();
    if (!process.env.VITEST) console.log(`\n[email → ${m.to}] ${m.subject}\n${m.text}\n${(m.links ?? []).map((l) => `${l.label}: ${l.url}`).join('\n')}\n`);
    return;
  }
  await transport.sendMail({
    from: config.mailFrom, to: m.to, subject: m.subject,
    text: `${m.text}\n\n${(m.links ?? []).map((l) => `${l.label}: ${l.url}`).join('\n')}`,
    html: `<div style="font:16px/1.5 system-ui,sans-serif;max-width:520px;margin:auto;color:#191919"><p>${esc(m.text).replace(/\n/g, '<br>')}</p>${(m.links ?? [])
      .map((l, i) => `<a href="${esc(l.url)}" style="display:inline-block;margin:4px 8px 4px 0;padding:10px 16px;border-radius:8px;text-decoration:none;${i ? 'border:1px solid #ccc;color:#191919' : 'background:#0b5d57;color:#fff'}">${esc(l.label)}</a>`).join('')}</div>`,
  });
}
