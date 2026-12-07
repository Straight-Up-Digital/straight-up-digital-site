-- Message templates for WhatsApp and email drafts. Templates are our own wording, not personal data.
CREATE TABLE IF NOT EXISTS crm_message_templates (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email')),
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 100,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_crm_message_templates_order
  ON crm_message_templates (tenant_id, sort_order, name);

INSERT OR IGNORE INTO crm_message_templates (tenant_id, id, name, channel, subject, body, sort_order, is_default, created_at, updated_at) VALUES
('straight-up-digital', 'whatsapp_audit', 'WhatsApp: first message', 'whatsapp', '',
 '{greeting}, it''s St. John from Straight Up Digital. I had a proper look at {business} online and noticed {finding}.' || char(10) || char(10) || 'I put together a short report that shows what to fix first and why it matters for your business. Want me to send it through? No charge, no pressure.',
 10, 1, '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z'),
('straight-up-digital', 'email_audit', 'Email: first message', 'email', 'Quick one about {business}''s website',
 '{greeting},' || char(10) || char(10) || 'St. John here from Straight Up Digital. I had a proper look at {business} online and noticed {finding}.' || char(10) || char(10) || 'I put the full breakdown in a short PDF: what''s working, what to fix first and why it matters for getting you more calls and enquiries. No charge.' || char(10) || char(10) || 'If you''d like me to sort the fixes out, just reply here or WhatsApp me and I''ll send you a simple quote.' || char(10) || char(10) || 'Cheers,' || char(10) || 'St. John Ritchie' || char(10) || 'Straight Up Digital' || char(10) || char(10) || 'If you''d rather not hear from me again, reply STOP and I''ll remove you.',
 20, 1, '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z'),
('straight-up-digital', 'whatsapp_followup', 'WhatsApp: follow-up', 'whatsapp', '',
 '{greeting}, St. John again. Just checking you got my message about {business}. Happy to walk you through the report right here on WhatsApp or over a quick call, whatever suits you.',
 30, 1, '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z'),
('straight-up-digital', 'whatsapp_followup2', 'WhatsApp: last follow-up', 'whatsapp', '',
 '{greeting}, last one from me, I promise. If the website stuff isn''t a priority right now, no stress at all. If it is, I can get the main fixes done for {business} quickly and keep it simple. Just say the word.',
 40, 1, '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z');
