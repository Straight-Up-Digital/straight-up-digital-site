CREATE TABLE IF NOT EXISTS paystack_metrics_events (
  event_kind TEXT NOT NULL CHECK (event_kind IN ('charge', 'subscription_signup')),
  event_key TEXT NOT NULL,
  plan_code TEXT,
  amount_subunit INTEGER NOT NULL CHECK (amount_subunit >= 100),
  currency TEXT NOT NULL CHECK (currency = 'ZAR'),
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (event_kind, event_key)
);

CREATE INDEX IF NOT EXISTS idx_paystack_metrics_kind_occurred
  ON paystack_metrics_events (event_kind, occurred_at);

CREATE INDEX IF NOT EXISTS idx_paystack_metrics_plan_kind
  ON paystack_metrics_events (plan_code, event_kind);
