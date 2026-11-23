CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY, telegram_id bigint UNIQUE NOT NULL, display_name text NOT NULL,
  plan text NOT NULL DEFAULT 'free' CHECK (plan IN ('free','boost')),
  plan_until bigint NOT NULL DEFAULT 0, auto_start boolean NOT NULL DEFAULT true,
  balance_micro bigint NOT NULL DEFAULT 0 CHECK (balance_micro >= 0),
  reserved_micro bigint NOT NULL DEFAULT 0 CHECK (reserved_micro >= 0),
  created_at bigint NOT NULL
);
UPDATE users SET plan='free', plan_until=0 WHERE plan='auto';
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash text PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  installation_id uuid NOT NULL, expires_at bigint NOT NULL
);
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS issued_at bigint NOT NULL DEFAULT 0;
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS revoked_at bigint;
CREATE TABLE IF NOT EXISTS auth_challenges (
  id uuid PRIMARY KEY, code_hash text UNIQUE NOT NULL, poll_hash text NOT NULL,
  installation_id uuid NOT NULL, telegram_id bigint, display_name text,
  approved boolean NOT NULL DEFAULT false, consumed boolean NOT NULL DEFAULT false,
  expires_at bigint NOT NULL
);
ALTER TABLE auth_challenges ADD COLUMN IF NOT EXISTS approved_at bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS watch_sessions (
  id uuid PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  installation_id uuid NOT NULL, active boolean NOT NULL DEFAULT true,
  eligible boolean NOT NULL DEFAULT false, reason text NOT NULL DEFAULT 'waiting',
  platform text NOT NULL DEFAULT 'Twitch', content_key text NOT NULL DEFAULT '',
  last_seq integer NOT NULL DEFAULT 0, last_position double precision,
  last_heartbeat bigint NOT NULL DEFAULT 0, pending_ms bigint NOT NULL DEFAULT 0,
  elapsed_ms bigint NOT NULL DEFAULT 0, earned_micro bigint NOT NULL DEFAULT 0,
  carry bigint NOT NULL DEFAULT 0, created_at bigint NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_watch_per_user ON watch_sessions(user_id) WHERE active;
CREATE TABLE IF NOT EXISTS reward_periods (
  id text PRIMARY KEY, starts_at bigint NOT NULL, ends_at bigint NOT NULL,
  budget_micro bigint NOT NULL CHECK (budget_micro > 0),
  allocated_micro bigint NOT NULL DEFAULT 0 CHECK (allocated_micro >= 0 AND allocated_micro <= budget_micro)
);
CREATE TABLE IF NOT EXISTS reward_clock (
  id integer PRIMARY KEY CHECK (id = 1), last_at bigint NOT NULL, rate_micro bigint NOT NULL DEFAULT 30000
);
CREATE TABLE IF NOT EXISTS ledger (
  id uuid PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('earning','withdrawal')), amount_micro bigint NOT NULL CHECK (amount_micro > 0),
  session_id uuid REFERENCES watch_sessions(id), period_id text REFERENCES reward_periods(id),
  platform text, created_at bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS withdrawals (
  id uuid PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  request_key uuid NOT NULL, amount_micro bigint NOT NULL CHECK (amount_micro > 0),
  wallet text NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','test_paid','rejected')),
  created_at bigint NOT NULL, UNIQUE(user_id, request_key)
);
CREATE TABLE IF NOT EXISTS bot_offsets (id integer PRIMARY KEY CHECK (id=1), next_offset bigint NOT NULL);
CREATE INDEX IF NOT EXISTS ledger_user_date ON ledger(user_id,created_at DESC);

ALTER TABLE watch_sessions ADD COLUMN IF NOT EXISTS pending_weighted_ms bigint NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS bonus_channels (
  channel text PRIMARY KEY CHECK (channel ~ '^[a-z0-9_]{3,25}$'),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
  multiplier_milli integer NOT NULL CHECK (multiplier_milli BETWEEN 1010 AND 5000 AND multiplier_milli % 10 = 0),
  enabled boolean NOT NULL DEFAULT true,
  updated_at bigint NOT NULL
);
ALTER TABLE watch_sessions ADD COLUMN IF NOT EXISTS channel_key text NOT NULL DEFAULT '';
ALTER TABLE watch_sessions ADD COLUMN IF NOT EXISTS weight_remainder integer NOT NULL DEFAULT 0 CHECK (weight_remainder BETWEEN 0 AND 999);
UPDATE watch_sessions SET channel_key=lower(trim(both '/' from content_key))
  WHERE channel_key='' AND platform='Twitch' AND content_key ~* '^/[a-z0-9_]{3,25}/?$';

-- Coins are a separate economy. Legacy ruble balances and ledger stay archived.
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'extension' CHECK (scope IN ('extension','miniapp'));
ALTER TABLE watch_sessions ADD COLUMN IF NOT EXISTS economy_version integer NOT NULL DEFAULT 0;
ALTER TABLE watch_sessions ADD COLUMN IF NOT EXISTS stopped_at bigint;
CREATE INDEX IF NOT EXISTS coin_watch_sessions_user_date ON watch_sessions(user_id,created_at DESC,active DESC,id DESC)
  WHERE economy_version=1 AND platform='Twitch';
CREATE TABLE IF NOT EXISTS coin_accounts (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  balance_micro bigint NOT NULL DEFAULT 0 CHECK (balance_micro >= 0)
);
CREATE TABLE IF NOT EXISTS coin_ledger (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
  type text NOT NULL CHECK (type IN ('earning','case_open','skin_exchange','test_grant')),
  amount_micro bigint NOT NULL CHECK (amount_micro <> 0),
  reference_id uuid, created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS coin_ledger_user_date ON coin_ledger(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS case_periods (
  id text PRIMARY KEY, starts_at bigint NOT NULL, ends_at bigint NOT NULL,
  budget_cents integer NOT NULL CHECK (budget_cents BETWEEN 1 AND 5000),
  price_micro bigint NOT NULL CHECK (price_micro > 0),
  version integer NOT NULL DEFAULT 1, published boolean NOT NULL DEFAULT false,
  allocated_cents integer NOT NULL DEFAULT 0 CHECK (allocated_cents >= 0 AND allocated_cents <= budget_cents)
);
CREATE TABLE IF NOT EXISTS case_slots (
  id uuid PRIMARY KEY, period_id text NOT NULL REFERENCES case_periods(id),
  name text NOT NULL, rarity text NOT NULL CHECK (rarity IN ('common','uncommon','rare')),
  cost_cents integer NOT NULL CHECK (cost_cents > 0),
  exchange_micro bigint NOT NULL CHECK (exchange_micro >= 0),
  UNIQUE(id,period_id)
);
CREATE TABLE IF NOT EXISTS case_openings (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), period_id text NOT NULL REFERENCES case_periods(id),
  slot_id uuid NOT NULL UNIQUE, request_key uuid NOT NULL,
  state text NOT NULL DEFAULT 'owned' CHECK (state IN ('owned','exchanged')),
  price_micro bigint NOT NULL, exchange_micro bigint NOT NULL,
  created_at bigint NOT NULL, exchanged_at bigint,
  FOREIGN KEY(slot_id,period_id) REFERENCES case_slots(id,period_id),
  UNIQUE(user_id,request_key)
);
ALTER TABLE case_openings ADD COLUMN IF NOT EXISTS quota_reset_at bigint;
CREATE UNIQUE INDEX IF NOT EXISTS case_openings_one_counted_per_period
  ON case_openings(user_id,period_id) WHERE quota_reset_at IS NULL;
ALTER TABLE case_openings DROP CONSTRAINT IF EXISTS case_openings_user_id_period_id_key;

CREATE TABLE IF NOT EXISTS miniapp_previews (
  code_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), expires_at bigint NOT NULL
);

ALTER TABLE case_slots ADD COLUMN IF NOT EXISTS origin_slot_id uuid UNIQUE REFERENCES case_slots(id);
