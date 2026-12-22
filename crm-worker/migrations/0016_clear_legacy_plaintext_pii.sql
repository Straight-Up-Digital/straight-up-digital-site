-- Remove legacy plaintext duplicates only when the authoritative encrypted vault
-- record exists for the same entity. New CRM writes already leave these columns blank.
-- Consent evidence, financial records, operational status and keyed lookup hashes remain.

UPDATE crm_contacts
SET business_name = '',
    first_name = '',
    surname = '',
    email = '',
    phone = '',
    location = '',
    town = '',
    website_url = '',
    sector = '',
    notes = '',
    legacy_payload_json = '{}'
WHERE tenant_id = 'straight-up-digital'
  AND EXISTS (
    SELECT 1
    FROM crm_pii_vault v
    WHERE v.tenant_id = crm_contacts.tenant_id
      AND v.entity_type = 'contact'
      AND v.entity_id = crm_contacts.id
  );

UPDATE crm_website_enquiries
SET business_name = '',
    contact_name = '',
    email = '',
    phone = '',
    message = '',
    service_interest = '',
    website_url = ''
WHERE tenant_id = 'straight-up-digital'
  AND EXISTS (
    SELECT 1
    FROM crm_pii_vault v
    WHERE v.tenant_id = crm_website_enquiries.tenant_id
      AND v.entity_type = 'website_enquiry'
      AND v.entity_id = crm_website_enquiries.id
  );

UPDATE crm_quotes
SET description = ''
WHERE tenant_id = 'straight-up-digital'
  AND EXISTS (SELECT 1 FROM crm_pii_vault v WHERE v.tenant_id = crm_quotes.tenant_id AND v.entity_type = 'quote' AND v.entity_id = crm_quotes.id);

UPDATE crm_invoices
SET description = ''
WHERE tenant_id = 'straight-up-digital'
  AND EXISTS (SELECT 1 FROM crm_pii_vault v WHERE v.tenant_id = crm_invoices.tenant_id AND v.entity_type = 'invoice' AND v.entity_id = crm_invoices.id);

UPDATE crm_payments
SET reference = '', notes = ''
WHERE tenant_id = 'straight-up-digital'
  AND EXISTS (SELECT 1 FROM crm_pii_vault v WHERE v.tenant_id = crm_payments.tenant_id AND v.entity_type = 'payment' AND v.entity_id = crm_payments.id);

UPDATE crm_recurring_items
SET description = ''
WHERE tenant_id = 'straight-up-digital'
  AND EXISTS (SELECT 1 FROM crm_pii_vault v WHERE v.tenant_id = crm_recurring_items.tenant_id AND v.entity_type = 'recurring_item' AND v.entity_id = crm_recurring_items.id);

UPDATE crm_projects
SET domain = '', hosting_notes = '', project_notes = '', next_milestone = ''
WHERE tenant_id = 'straight-up-digital'
  AND EXISTS (SELECT 1 FROM crm_pii_vault v WHERE v.tenant_id = crm_projects.tenant_id AND v.entity_type = 'project' AND v.entity_id = crm_projects.id);
