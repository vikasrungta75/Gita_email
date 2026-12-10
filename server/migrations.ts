import { pinStateSql } from './geo/pin';
// Database migrations. Applied in order, tracked in schema_migrations.
// Add new migrations to the end of the list; never edit an applied one.
export const migrations: { id: string; sql: string }[] = [
{ id: '001_init', sql: String.raw`
-- remail schema v1
-- All timestamps are timestamptz (UTC). All ids are bigserial unless noted.

create extension if not exists pgcrypto;

-- ── Organisation & identity ────────────────────────────────────────────────
create table if not exists organisations (
  id              bigserial primary key,
  name            text not null,
  internal_domains text[] not null default '{}',
  settings        jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);

create table if not exists users (
  id              bigserial primary key,
  org_id          bigint not null references organisations(id) on delete cascade,
  email           text not null,
  full_name       text not null default '',
  role            text not null default 'viewer' check (role in ('admin','manager','analyst','viewer')),
  auth_provider   text not null default 'local' check (auth_provider in ('local','ravity')),
  external_id     text,
  password_hash   text,
  is_active       boolean not null default true,
  all_mailboxes   boolean not null default false,
  timezone        text not null default 'America/Toronto',
  notify_email    boolean not null default true,
  last_login_at   timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists users_email_uq on users (lower(email));

create table if not exists sessions (
  id              uuid primary key default gen_random_uuid(),
  user_id         bigint not null references users(id) on delete cascade,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,
  revoked_at      timestamptz,
  ip_address      text,
  user_agent      text
);
create index if not exists sessions_user_idx on sessions (user_id);

create table if not exists password_resets (
  id              bigserial primary key,
  user_id         bigint not null references users(id) on delete cascade,
  token_hash      text not null,
  expires_at      timestamptz not null,
  used_at         timestamptz,
  created_at      timestamptz not null default now()
);

-- ── Mailboxes & connectors ─────────────────────────────────────────────────
create table if not exists mailboxes (
  id              bigserial primary key,
  org_id          bigint not null references organisations(id) on delete cascade,
  provider        text not null check (provider in ('microsoft','microsoft_app','gmail','upload','demo')),
  address         text not null,
  display_name    text not null default '',
  -- encrypted OAuth refresh token (AES-256-GCM, base64) for delegated connections
  credentials_enc text,
  status          text not null default 'active' check (status in ('active','paused','error','pending')),
  last_error      text,
  sync_state      jsonb not null default '{}'::jsonb,   -- delta links / history ids per folder
  backfill_days   int not null default 30,
  last_synced_at  timestamptz,
  messages_synced bigint not null default 0,
  created_by      bigint references users(id),
  created_at      timestamptz not null default now()
);
create unique index if not exists mailboxes_org_addr_uq on mailboxes (org_id, provider, lower(address));

create table if not exists user_mailboxes (
  user_id         bigint not null references users(id) on delete cascade,
  mailbox_id      bigint not null references mailboxes(id) on delete cascade,
  primary key (user_id, mailbox_id)
);

-- ── Customers ──────────────────────────────────────────────────────────────
create table if not exists customers (
  id              bigserial primary key,
  org_id          bigint not null references organisations(id) on delete cascade,
  name            text not null,
  domains         text[] not null default '{}',
  tier            text not null default 'standard' check (tier in ('strategic','key','standard')),
  account_owner   text,
  notes           text,
  health_score    int,
  health_status   text check (health_status in ('satisfied','neutral','at_risk','dissatisfied')),
  health_trend    int not null default 0,
  last_contact_at timestamptz,
  auto_created    boolean not null default true,
  created_at      timestamptz not null default now()
);
create index if not exists customers_org_idx on customers (org_id);
create index if not exists customers_domains_idx on customers using gin (domains);

create table if not exists contacts (
  id              bigserial primary key,
  org_id          bigint not null references organisations(id) on delete cascade,
  customer_id     bigint references customers(id) on delete set null,
  email           text not null,
  name            text not null default '',
  created_at      timestamptz not null default now()
);
create unique index if not exists contacts_org_email_uq on contacts (org_id, lower(email));

-- ── Conversations & emails ─────────────────────────────────────────────────
create table if not exists conversations (
  id                 bigserial primary key,
  org_id             bigint not null references organisations(id) on delete cascade,
  customer_id        bigint references customers(id) on delete set null,
  subject            text not null default '',
  normalized_subject text not null default '',
  first_message_at   timestamptz,
  last_message_at    timestamptz,
  last_inbound_at    timestamptz,
  last_outbound_at   timestamptz,
  message_count      int not null default 0,
  inbound_count      int not null default 0,
  duplicate_count    int not null default 0,
  mailbox_ids        bigint[] not null default '{}',
  participants       text[] not null default '{}',
  awaiting_reply     boolean not null default false,
  first_response_minutes int,
  -- analysis
  summary            text,
  sentiment          text check (sentiment in ('positive','neutral','negative')),
  sentiment_score    real,
  rag                text check (rag in ('red','amber','green')),
  rag_reason         text,
  customer_state     text check (customer_state in ('satisfied','neutral','at_risk','dissatisfied')),
  urgency            text check (urgency in ('low','medium','high','critical')),
  escalation_risk    int,
  priority_score     int not null default 0,
  categories         text[] not null default '{}',
  topics             text[] not null default '{}',
  entities           jsonb not null default '{}'::jsonb,
  suggested_reply    text,
  analysis_model     text,
  analysed_at        timestamptz,
  needs_analysis     boolean not null default true,
  -- workflow
  status             text not null default 'open' check (status in ('open','in_progress','resolved','ignored')),
  assignee_id        bigint references users(id) on delete set null,
  resolved_at        timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists conv_org_last_idx on conversations (org_id, last_message_at desc);
create index if not exists conv_customer_idx on conversations (customer_id);
create index if not exists conv_rag_idx on conversations (org_id, rag);
create index if not exists conv_needs_analysis_idx on conversations (needs_analysis) where needs_analysis;
create index if not exists conv_norm_subject_idx on conversations (org_id, normalized_subject);

create table if not exists conversation_keys (
  conversation_id bigint not null references conversations(id) on delete cascade,
  key             text not null,
  primary key (key)
);
create index if not exists conv_keys_conv_idx on conversation_keys (conversation_id);

create table if not exists emails (
  id                   bigserial primary key,
  org_id               bigint not null references organisations(id) on delete cascade,
  mailbox_id           bigint not null references mailboxes(id) on delete cascade,
  conversation_id      bigint references conversations(id) on delete set null,
  provider_message_id  text not null,
  internet_message_id  text,
  provider_thread_id   text,
  in_reply_to          text,
  dedup_key            text not null,
  content_hash         text not null,
  is_duplicate         boolean not null default false,
  duplicate_of         bigint references emails(id) on delete set null,
  direction            text not null check (direction in ('inbound','outbound','internal')),
  from_address         text not null default '',
  from_name            text not null default '',
  to_addresses         text[] not null default '{}',
  cc_addresses         text[] not null default '{}',
  subject              text not null default '',
  body_text            text not null default '',
  body_clean           text not null default '',
  snippet              text not null default '',
  has_attachments      boolean not null default false,
  importance           text,
  web_link             text,
  sent_at              timestamptz not null,
  sentiment            text check (sentiment in ('positive','neutral','negative')),
  sentiment_score      real,
  created_at           timestamptz not null default now()
);
create unique index if not exists emails_mailbox_msg_uq on emails (mailbox_id, provider_message_id);
create index if not exists emails_dedup_idx on emails (org_id, dedup_key);
create index if not exists emails_content_idx on emails (org_id, content_hash);
create index if not exists emails_conv_idx on emails (conversation_id, sent_at);
create index if not exists emails_org_sent_idx on emails (org_id, sent_at desc);
create index if not exists emails_imid_idx on emails (org_id, internet_message_id);

-- ── Insights ───────────────────────────────────────────────────────────────
create table if not exists issues (
  id              bigserial primary key,
  org_id          bigint not null references organisations(id) on delete cascade,
  conversation_id bigint not null references conversations(id) on delete cascade,
  customer_id     bigint references customers(id) on delete set null,
  category        text not null,
  description     text not null,
  severity        text not null default 'medium' check (severity in ('low','medium','high','critical')),
  detected_at     timestamptz not null default now()
);
create index if not exists issues_org_cat_idx on issues (org_id, category, detected_at);
create index if not exists issues_conv_idx on issues (conversation_id);

create table if not exists action_items (
  id              bigserial primary key,
  org_id          bigint not null references organisations(id) on delete cascade,
  conversation_id bigint not null references conversations(id) on delete cascade,
  customer_id     bigint references customers(id) on delete set null,
  description     text not null,
  owner_side      text not null default 'us' check (owner_side in ('us','customer')),
  owner_name      text,
  is_commitment   boolean not null default false,
  due_date        date,
  status          text not null default 'open' check (status in ('open','done','dismissed')),
  assignee_id     bigint references users(id) on delete set null,
  fingerprint     text not null,
  source_email_id bigint references emails(id) on delete set null,
  created_at      timestamptz not null default now(),
  completed_at    timestamptz
);
create unique index if not exists actions_fp_uq on action_items (conversation_id, fingerprint);
create index if not exists actions_org_status_idx on action_items (org_id, status, due_date);

create table if not exists customer_health_daily (
  customer_id     bigint not null references customers(id) on delete cascade,
  day             date not null,
  health_score    int not null,
  negative_pct    real not null default 0,
  red_count       int not null default 0,
  email_count     int not null default 0,
  primary key (customer_id, day)
);

create table if not exists conversation_notes (
  id              bigserial primary key,
  conversation_id bigint not null references conversations(id) on delete cascade,
  user_id         bigint references users(id) on delete set null,
  body            text not null,
  created_at      timestamptz not null default now()
);

-- ── Alerts ─────────────────────────────────────────────────────────────────
create table if not exists alert_rules (
  id              bigserial primary key,
  org_id          bigint not null references organisations(id) on delete cascade,
  name            text not null,
  enabled         boolean not null default true,
  rule_type       text not null check (rule_type in ('rag_red','negative_key_customer','escalation_risk','keyword','sla_breach','health_drop')),
  params          jsonb not null default '{}'::jsonb,
  severity        text not null default 'high' check (severity in ('medium','high','critical')),
  channels        text[] not null default '{in_app,email}',
  recipients      text[] not null default '{}',
  escalate_after_minutes int,
  escalation_recipients  text[] not null default '{}',
  created_at      timestamptz not null default now()
);

create table if not exists alerts (
  id              bigserial primary key,
  org_id          bigint not null references organisations(id) on delete cascade,
  rule_id         bigint references alert_rules(id) on delete set null,
  conversation_id bigint references conversations(id) on delete cascade,
  customer_id     bigint references customers(id) on delete set null,
  severity        text not null,
  title           text not null,
  body            text not null default '',
  dedup_key       text not null,
  status          text not null default 'open' check (status in ('open','acknowledged','resolved')),
  escalation_level int not null default 0,
  escalated_at    timestamptz,
  acknowledged_by bigint references users(id) on delete set null,
  acknowledged_at timestamptz,
  delivered       jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);
create unique index if not exists alerts_dedup_uq on alerts (org_id, dedup_key);
create index if not exists alerts_org_status_idx on alerts (org_id, status, created_at desc);

-- ── Reports ────────────────────────────────────────────────────────────────
create table if not exists report_schedules (
  id              bigserial primary key,
  org_id          bigint not null references organisations(id) on delete cascade,
  name            text not null,
  frequency       text not null check (frequency in ('daily','weekly','monthly')),
  hour_utc        int not null default 7 check (hour_utc between 0 and 23),
  day_of_week     int default 1 check (day_of_week between 0 and 6),
  day_of_month    int default 1 check (day_of_month between 1 and 28),
  recipients      text[] not null default '{}',
  filters         jsonb not null default '{}'::jsonb,
  enabled         boolean not null default true,
  last_run_at     timestamptz,
  created_by      bigint references users(id),
  created_at      timestamptz not null default now()
);

create table if not exists report_runs (
  id              bigserial primary key,
  org_id          bigint not null references organisations(id) on delete cascade,
  schedule_id     bigint references report_schedules(id) on delete set null,
  period_start    timestamptz not null,
  period_end      timestamptz not null,
  html            text not null,
  summary         jsonb not null default '{}'::jsonb,
  recipients      text[] not null default '{}',
  delivery_status text not null default 'pending',
  created_at      timestamptz not null default now()
);

-- ── Ops ────────────────────────────────────────────────────────────────────
create table if not exists sync_runs (
  id              bigserial primary key,
  mailbox_id      bigint references mailboxes(id) on delete cascade,
  started_at      timestamptz not null default now(),
  finished_at     timestamptz,
  fetched         int not null default 0,
  inserted        int not null default 0,
  duplicates      int not null default 0,
  error           text
);

create table if not exists audit_log (
  id              bigserial primary key,
  org_id          bigint,
  user_id         bigint references users(id) on delete set null,
  user_email      text,
  action          text not null,
  entity_type     text,
  entity_id       text,
  details         jsonb not null default '{}'::jsonb,
  ip_address      text,
  user_agent      text,
  created_at      timestamptz not null default now()
);
create index if not exists audit_org_time_idx on audit_log (org_id, created_at desc);

create table if not exists ai_usage (
  id              bigserial primary key,
  org_id          bigint,
  model           text not null,
  input_tokens    int not null default 0,
  output_tokens   int not null default 0,
  purpose         text not null,
  created_at      timestamptz not null default now()
);

create table if not exists oauth_states (
  state           text primary key,
  user_id         bigint references users(id) on delete cascade,
  provider        text not null,
  payload         jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);
` },
{ id: '002_categories_views_microsoft', sql: String.raw`
alter table users drop constraint if exists users_auth_provider_check;
alter table users add constraint users_auth_provider_check check (auth_provider in ('local','ravity','microsoft'));
alter table users add column if not exists ms_object_id text;
alter table users add column if not exists email_aliases text[] not null default '{}';
alter table users add column if not exists digest_enabled boolean not null default true;
alter table users add column if not exists last_digest_at timestamptz;
alter table users add column if not exists ravity_space_key text;

alter table sessions add column if not exists iam_token_enc text;

alter table emails add column if not exists is_automated boolean not null default false;

alter table conversations add column if not exists business_category text not null default 'other';
alter table conversations add column if not exists is_internal boolean not null default false;
alter table conversations add column if not exists is_automated boolean not null default false;
alter table conversations add column if not exists staff_participants text[] not null default '{}';
alter table conversations add column if not exists proposal jsonb;
alter table conversations add column if not exists proposal_stage text;
alter table conversations add column if not exists proposal_stage_locked boolean not null default false;
alter table conversations add column if not exists category_locked boolean not null default false;
create index if not exists conv_bcat_idx on conversations (org_id, business_category, last_message_at desc);
create index if not exists conv_staff_idx on conversations using gin (staff_participants);

alter table action_items add column if not exists source text not null default 'ai';
alter table action_items add column if not exists created_by bigint references users(id) on delete set null;
alter table action_items add column if not exists reminder_sent_at timestamptz;
alter table action_items add column if not exists notes text;
alter table action_items alter column conversation_id drop not null;

alter table alert_rules drop constraint if exists alert_rules_rule_type_check;
alter table alert_rules add constraint alert_rules_rule_type_check check (rule_type in ('rag_red','negative_key_customer','escalation_risk','keyword','sla_breach','health_drop','action_overdue','proposal_deadline'));
insert into alert_rules (org_id, name, rule_type, params, severity, channels, recipients)
  select o.id, 'Action overdue', 'action_overdue', '{"days":1}', 'medium', '{in_app,email}', '{}' from organisations o
   where not exists (select 1 from alert_rules r where r.org_id=o.id and r.rule_type='action_overdue');
insert into alert_rules (org_id, name, rule_type, params, severity, channels, recipients)
  select o.id, 'Proposal deadline within 2 days', 'proposal_deadline', '{"days":2}', 'high', '{in_app,email}', '{}' from organisations o
   where not exists (select 1 from alert_rules r where r.org_id=o.id and r.rule_type='proposal_deadline');
alter table customers add column if not exists kind text not null default 'customer';
alter table customers add column if not exists kind_locked boolean not null default false;
update conversations set needs_analysis = true;
` },
{ id: '003_remove_demo_data', sql: String.raw`
-- one-time clean-up: remove any demo dataset so only real mail remains
delete from conversations where id in (
  select distinct e.conversation_id from emails e join mailboxes m on m.id = e.mailbox_id
   where m.provider = 'demo' and e.conversation_id is not null);
delete from mailboxes where provider = 'demo';
delete from customers c where not exists (select 1 from conversations v where v.customer_id = c.id);
delete from alerts where conversation_id is null and customer_id is null;
delete from action_items where conversation_id is null and source = 'demo';
` },
{ id: '004_google_workspace', sql: String.raw`
-- Gmail edition: Google sign-in and Workspace shared mailboxes (domain-wide delegation)
alter table mailboxes drop constraint if exists mailboxes_provider_check;
alter table mailboxes add constraint mailboxes_provider_check check (provider in ('microsoft','microsoft_app','gmail','gmail_app','upload','demo'));
alter table users drop constraint if exists users_auth_provider_check;
alter table users add constraint users_auth_provider_check check (auth_provider in ('local','ravity','microsoft','google'));
alter table users add column if not exists google_sub text;
create unique index if not exists users_google_sub_uq on users (google_sub) where google_sub is not null;
` },
{ id: '005_reply_drafts', sql: String.raw`
-- AI-drafted replies, kept in the app until a person presses Send (then sent through Gmail in-thread)
create table if not exists reply_drafts (
  id               bigserial primary key,
  org_id           bigint not null references organisations(id) on delete cascade,
  conversation_id  bigint not null references conversations(id) on delete cascade,
  body             text not null default '',
  generated_body   text not null default '',
  model            text,
  edited           boolean not null default false,
  status           text not null default 'draft' check (status in ('draft','sent','dismissed','replied_elsewhere')),
  to_addresses     text[] not null default '{}',
  cc_addresses     text[] not null default '{}',
  subject          text not null default '',
  reply_to_email_id bigint references emails(id) on delete set null,
  send_mailbox_id  bigint references mailboxes(id) on delete set null,
  generated_at     timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  updated_by       bigint references users(id) on delete set null,
  sent_at          timestamptz,
  sent_by          bigint references users(id) on delete set null,
  provider_message_id text,
  last_error       text
);
create unique index if not exists reply_drafts_conv_uq on reply_drafts (conversation_id);
create index if not exists reply_drafts_org_status_idx on reply_drafts (org_id, status, generated_at desc);
alter table mailboxes alter column backfill_days set default 90;
` },
{ id: '006_worker_lease_ai_state', sql: String.raw`
-- one background run at a time (the scheduler fires every 5 minutes, a run lasts up to 13)
create table if not exists worker_lease (
  name   text primary key,
  holder text,
  until  timestamptz not null default now()
);
-- AI provider back-off: when the quota is used up, analysis pauses instead of retrying
create table if not exists ai_state (
  id            int primary key default 1,
  paused_until  timestamptz,
  last_error    text,
  last_error_at timestamptz,
  check (id = 1)
);
insert into ai_state (id) values (1) on conflict do nothing;
` },
{ id: '007_ai_state_provider', sql: String.raw`
-- a quota pause belongs to one provider, so switching provider is not held back by the old one's pause
alter table ai_state add column if not exists provider text;
` },
{ id: '008_subgroups_templates_reference', sql: String.raw`
-- subgroup (subheading) within business_category
alter table conversations add column if not exists subcategory text;
alter table conversations add column if not exists subcategory_locked boolean not null default false;
create index if not exists conversations_org_cat_sub_idx on conversations (org_id, business_category, subcategory);
-- default reply template per subgroup; seeded from server/templates.ts, editable by admins
create table if not exists reply_templates (
  id          bigserial primary key,
  org_id      bigint not null references organisations(id) on delete cascade,
  group_key   text not null,
  subgroup_key text not null,
  title       text not null,
  body        text not null,
  guidance    text not null default '',
  is_active   boolean not null default true,
  is_default  boolean not null default true,
  updated_at  timestamptz not null default now(),
  updated_by  bigint references users(id) on delete set null,
  unique (org_id, group_key, subgroup_key)
);
-- reference data used in drafts: book catalogue, FAQs and policies
create table if not exists reference_items (
  id          bigserial primary key,
  org_id      bigint not null references organisations(id) on delete cascade,
  kind        text not null check (kind in ('book','faq','policy')),
  code        text,
  title       text not null,
  body        text not null default '',
  keywords    text[] not null default '{}',
  data        jsonb not null default '{}',
  updated_at  timestamptz not null default now()
);
create index if not exists reference_items_org_kind_idx on reference_items (org_id, kind);
create unique index if not exists reference_items_code_uq on reference_items (org_id, kind, code) where code is not null;
-- existing threads get a subgroup from the rules engine in the background (no AI cost); new mail gets it from the AI
` },
{ id: '009_customer_profiles', sql: String.raw`
-- customer database: what is known about each reader, bookseller, institution or supplier, gathered from their emails
alter table customers add column if not exists profile jsonb not null default '{}';
alter table customers add column if not exists profile_manual jsonb not null default '{}';
alter table customers add column if not exists profile_source text;
alter table customers add column if not exists profile_at timestamptz;
create index if not exists customers_profile_at_idx on customers (org_id, profile_at);
` },
{ id: '010_customer_enrichment', sql: String.raw`
-- what Gita Mail adds to a customer record: activity, region from PIN or GSTIN, possible duplicates, an organisation's own website
alter table customers add column if not exists enrichment jsonb not null default '{}';
alter table customers add column if not exists enriched_at timestamptz;
` },
{ id: '011_stock_inventory_purposes', sql: String.raw`
-- Tally stock summaries uploaded for the head office (HQ) and the branches; every upload is kept for trends
create table if not exists stock_uploads (
  id           bigserial primary key,
  org_id       bigint not null references organisations(id) on delete cascade,
  scope        text not null check (scope in ('hq','branch')),
  file_name    text not null default '',
  period_from  date not null,
  period_to    date not null,
  locations    text[] not null default '{}',
  sheets       jsonb not null default '[]',
  row_count    int not null default 0,
  warnings     text[] not null default '{}',
  uploaded_by  bigint references users(id) on delete set null,
  uploaded_at  timestamptz not null default now()
);
create index if not exists stock_uploads_org_idx on stock_uploads (org_id, scope, period_to desc);
create table if not exists stock_rows (
  upload_id    bigint not null references stock_uploads(id) on delete cascade,
  org_id       bigint not null,
  location     text not null,
  godown       text not null default '',
  godown_kind  text not null,
  code         text not null,
  name         text not null default '',
  language     text not null default '',
  batch        text not null default '',
  price        numeric,
  opening_qty  numeric not null default 0,
  in_qty       numeric not null default 0,
  out_qty      numeric not null default 0,
  closing_qty  numeric not null default 0,
  out_value    numeric not null default 0,
  closing_value numeric not null default 0
);
create index if not exists stock_rows_upload_idx on stock_rows (upload_id, location);
create index if not exists stock_rows_code_idx on stock_rows (org_id, code);
-- one entry per book code: the name and language from Tally, and the Hindi title from the uploaded title list
create table if not exists book_titles (
  org_id       bigint not null references organisations(id) on delete cascade,
  code         text not null,
  name         text not null default '',
  language     text not null default '',
  hindi_title  text,
  aliases      text[] not null default '{}',
  updated_at   timestamptz not null default now(),
  primary key (org_id, code)
);
-- books readers asked about by email, with whether they were in stock then (unmet demand, back-in-stock outreach)
create table if not exists book_requests (
  org_id          bigint not null references organisations(id) on delete cascade,
  conversation_id bigint not null references conversations(id) on delete cascade,
  customer_id     bigint references customers(id) on delete set null,
  code            text not null,
  nearest         text,
  hq_qty          numeric,
  near_qty        numeric,
  requested_at    timestamptz not null default now(),
  primary key (conversation_id, code)
);
create index if not exists book_requests_org_idx on book_requests (org_id, code);
-- why each reader contacted Gita Press (several per thread); the customer record collects all of them
alter table conversations add column if not exists purposes text[] not null default '{}';
alter table conversations add column if not exists purposes_locked boolean not null default false;
alter table conversations add column if not exists purposes_at timestamptz;
create index if not exists conversations_purposes_idx on conversations using gin (purposes);
alter table customers add column if not exists purposes text[] not null default '{}';
create index if not exists customers_purposes_idx on customers using gin (purposes);
` },
{ id: '012_stock_keep_files_soft_delete', sql: String.raw`
-- uploads are never lost: a removed or fully replaced upload is hidden (deleted_at), its rows and the original file stay
alter table stock_uploads add column if not exists deleted_at timestamptz;
alter table stock_uploads add column if not exists deleted_by bigint references users(id) on delete set null;
alter table stock_uploads add column if not exists deleted_reason text;
alter table stock_uploads add column if not exists replaced_locations text[] not null default '{}';
create table if not exists stock_files (
  upload_id    bigint primary key references stock_uploads(id) on delete cascade,
  bytes        bytea not null,
  content_type text not null default 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
);
` },
{ id: '013_master_data_uploads_customers_reasons', sql: String.raw`
-- ── Book master ────────────────────────────────────────────────────────────
-- book_titles is the book master: one row per book code. Everything about a book hangs off its code.
alter table book_titles add column if not exists hindi_raw text;
alter table book_titles add column if not exists gitapress_url text;
alter table book_titles add column if not exists amazon_url text;
alter table book_titles add column if not exists family text;
alter table book_titles add column if not exists family_manual boolean not null default false;
alter table book_titles add column if not exists status text not null default 'needs_details';
alter table book_titles add column if not exists category text;
alter table book_titles add column if not exists mrp numeric;
alter table book_titles add column if not exists lead_days int;
alter table book_titles add column if not exists cover_days int;
alter table book_titles add column if not exists min_print int;
alter table book_titles add column if not exists in_master boolean not null default false;
alter table book_titles add column if not exists flags text[] not null default '{}';
alter table book_titles add column if not exists updated_by bigint references users(id) on delete set null;
alter table book_titles drop constraint if exists book_titles_status_check;
alter table book_titles add constraint book_titles_status_check check (status in ('active','needs_details','removed'));
update book_titles set status='active', in_master=true, hindi_raw=hindi_title where hindi_title is not null and not in_master;
create index if not exists book_titles_family_idx on book_titles (org_id, family);
create table if not exists catalogues (
  id          bigserial primary key,
  org_id      bigint not null references organisations(id) on delete cascade,
  category    text not null,
  title       text not null default '',
  url         text,
  file_name   text,
  bytes       bytea,
  content_type text,
  keywords    text[] not null default '{}',
  updated_at  timestamptz not null default now(),
  updated_by  bigint references users(id) on delete set null,
  deleted_at  timestamptz
);
create index if not exists catalogues_org_idx on catalogues (org_id, category);

-- ── Uploads of every kind (orders, Kalyan, book list, price list); stock keeps stock_uploads ──
create table if not exists upload_batches (
  id            bigserial primary key,
  org_id        bigint not null references organisations(id) on delete cascade,
  kind          text not null check (kind in ('orders','kalyan','books','prices')),
  file_name     text not null default '',
  file_size     bigint not null default 0,
  status        text not null default 'receiving' check (status in ('receiving','queued','processing','done','failed')),
  step          text,
  header        text[] not null default '{}',
  rows_received int not null default 0,
  rows_total    int not null default 0,
  rows_new      int not null default 0,
  rows_updated  int not null default 0,
  rows_unchanged int not null default 0,
  rows_rejected int not null default 0,
  profile       jsonb not null default '{}',
  warnings      text[] not null default '{}',
  error         text,
  timing        jsonb not null default '{}',
  uploaded_by   bigint references users(id) on delete set null,
  uploaded_at   timestamptz not null default now(),
  finished_at   timestamptz,
  deleted_at    timestamptz,
  deleted_by    bigint references users(id) on delete set null,
  deleted_reason text
);
create index if not exists upload_batches_org_idx on upload_batches (org_id, kind, uploaded_at desc);
create table if not exists upload_file_parts (
  batch_id bigint not null references upload_batches(id) on delete cascade,
  seq      int not null,
  bytes    bytea not null,
  primary key (batch_id, seq)
);
create table if not exists upload_stage (
  batch_id bigint not null references upload_batches(id) on delete cascade,
  rowno    int not null,
  data     jsonb not null,
  primary key (batch_id, rowno)
);
create table if not exists kalyan_stage (
  batch_id   bigint not null references upload_batches(id) on delete cascade,
  rowno      int not null,
  custno     text not null,
  subperiod  text not null default '',
  name       text not null default '',
  address    text not null default '',
  city       text not null default '',
  pin        text not null default '',
  state      text not null default '',
  phone      text not null default '',
  phone10    text,
  mode       text not null default '',
  barcode    text,
  dispdate   date not null,
  from_issue smallint not null,
  to_issue   smallint not null,
  email      text,
  email_ok   boolean not null default false,
  state_norm text,
  primary key (batch_id, rowno)
);

-- ── Orders (the Gita Press shipping export; each file holds all orders to date) ──
create table if not exists orders (
  org_id        bigint not null references organisations(id) on delete cascade,
  order_key     text not null,
  order_id      text not null,
  mongo_id      text,
  site          text,
  customer_name text not null default '',
  email         text,
  email_ok      boolean not null default false,
  phone         text,
  phone10       text,
  total         numeric,
  subtotal      numeric,
  postage       numeric,
  payment_method text,
  status_code   text,
  status_label  text,
  payment_status text,
  ordered_at    timestamptz,
  tracking_id   text,
  tracking_ok   boolean not null default false,
  partner_raw   text,
  partner       text,
  ship_name     text,
  ship_address  text,
  ship_city     text,
  ship_pin      text,
  ship_phone10  text,
  customer_id   bigint references customers(id) on delete set null,
  row_hash      text not null default '',
  first_batch   bigint references upload_batches(id) on delete set null,
  last_batch    bigint references upload_batches(id) on delete set null,
  first_seen    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (org_id, order_key)
);
create index if not exists orders_customer_idx on orders (customer_id);
create index if not exists orders_date_idx on orders (org_id, ordered_at desc);
create index if not exists orders_mongo_idx on orders (org_id, mongo_id);
create index if not exists orders_phone_idx on orders (org_id, phone10);
create table if not exists order_status_history (
  org_id      bigint not null,
  order_key   text not null,
  status_code text,
  status_label text,
  payment_status text,
  tracking_id text,
  batch_id    bigint references upload_batches(id) on delete set null,
  seen_at     timestamptz not null default now()
);
create index if not exists order_status_history_idx on order_status_history (org_id, order_key, seen_at);

-- ── Kalyan: one row per dispatch, one row per subscriber ──
create table if not exists kalyan_dispatches (
  org_id     bigint not null,
  custno     text not null,
  from_issue smallint not null,
  to_issue   smallint not null,
  dispdate   date not null,
  occ        smallint not null default 1,
  mode       text not null default '',
  barcode    text,
  subperiod  text not null default '',
  batch_id   bigint references upload_batches(id) on delete set null,
  primary key (org_id, custno, from_issue, to_issue, dispdate, occ)
);
create index if not exists kalyan_dispatches_date_idx on kalyan_dispatches (org_id, dispdate);
create index if not exists kalyan_dispatches_batch_idx on kalyan_dispatches (batch_id);
create table if not exists kalyan_subscribers (
  org_id        bigint not null references organisations(id) on delete cascade,
  custno        text not null,
  name          text not null default '',
  address       text not null default '',
  city          text not null default '',
  pin           text not null default '',
  state         text not null default '',
  state_norm    text,
  phone         text not null default '',
  phone10       text,
  email         text,
  email_ok      boolean not null default false,
  sub_type      text not null default '',
  mode          text not null default '',
  first_dispatch date,
  last_dispatch date,
  first_issue_ym text,
  last_issue_ym text,
  dispatches    int not null default 0,
  start_known   boolean not null default false,
  renewal_est   date,
  customer_id   bigint references customers(id) on delete set null,
  updated_at    timestamptz not null default now(),
  primary key (org_id, custno)
);
create index if not exists kalyan_subscribers_customer_idx on kalyan_subscribers (customer_id);
create index if not exists kalyan_subscribers_phone_idx on kalyan_subscribers (org_id, phone10);

-- ── One customer per person across email, orders and Kalyan ──
alter table customers add column if not exists from_uploads boolean not null default false;
alter table customers add column if not exists upload_profile jsonb not null default '{}';
alter table customers add column if not exists orders_count int not null default 0;
alter table customers add column if not exists orders_spend numeric not null default 0;
alter table customers add column if not exists orders_first timestamptz;
alter table customers add column if not exists orders_last timestamptz;
alter table customers add column if not exists orders_12m int not null default 0;
alter table customers add column if not exists spend_12m numeric not null default 0;
alter table customers add column if not exists payment_methods text[] not null default '{}';
alter table customers add column if not exists last_order_status text;
alter table customers add column if not exists kalyan_buyer boolean not null default false;
alter table customers add column if not exists kalyan_custnos text[] not null default '{}';
alter table customers add column if not exists kalyan_type text;
alter table customers add column if not exists kalyan_first date;
alter table customers add column if not exists kalyan_last date;
alter table customers add column if not exists kalyan_mode text;
alter table customers add column if not exists kalyan_renewal date;
alter table customers add column if not exists kalyan_start_known boolean not null default false;
alter table customers add column if not exists buyer_tier text not null default 'regular';
alter table customers add column if not exists buyer_points numeric not null default 0;
alter table customers add column if not exists buyer_why text[] not null default '{}';
alter table customers add column if not exists data_gaps text[] not null default '{}';
alter table customers add column if not exists matched_by text[] not null default '{}';
alter table customers drop constraint if exists customers_buyer_tier_check;
alter table customers add constraint customers_buyer_tier_check check (buyer_tier in ('platinum','gold','silver','regular'));
create index if not exists customers_buyer_tier_idx on customers (org_id, buyer_tier);
create index if not exists customers_kalyan_idx on customers (org_id) where kalyan_buyer;
create index if not exists customers_name_pin_idx on customers (org_id, lower(name), (upload_profile->>'pin')) where from_uploads;
create table if not exists customer_phones (
  org_id      bigint not null references organisations(id) on delete cascade,
  phone10     text not null,
  customer_id bigint not null references customers(id) on delete cascade,
  source      text not null default '',
  primary key (org_id, phone10)
);
create index if not exists customer_phones_customer_idx on customer_phones (customer_id);
create table if not exists customer_reviews (
  id          bigserial primary key,
  org_id      bigint not null references organisations(id) on delete cascade,
  kind        text not null check (kind in ('email_phone','name_pin')),
  customer_a  bigint not null references customers(id) on delete cascade,
  customer_b  bigint not null references customers(id) on delete cascade,
  detail      text not null default '',
  status      text not null default 'open' check (status in ('open','merged','dismissed')),
  created_at  timestamptz not null default now(),
  decided_by  bigint references users(id) on delete set null,
  decided_at  timestamptz,
  unique (org_id, kind, customer_a, customer_b)
);
create index if not exists customer_reviews_open_idx on customer_reviews (org_id, status);
alter table contacts add column if not exists source text;

-- ── Analytics runs (after every upload and on a schedule) ──
create table if not exists analytics_runs (
  id          bigserial primary key,
  org_id      bigint not null references organisations(id) on delete cascade,
  trigger     text not null default 'schedule',
  status      text not null default 'running' check (status in ('queued','running','done','failed')),
  steps       jsonb not null default '{}',
  error       text,
  requested_at timestamptz not null default now(),
  started_at  timestamptz,
  finished_at timestamptz
);
create index if not exists analytics_runs_org_idx on analytics_runs (org_id, requested_at desc);

-- ── Reasons for contacting, editable in Settings (seeded from the list in code) ──
create table if not exists purpose_defs (
  org_id      bigint not null references organisations(id) on delete cascade,
  key         text not null,
  label       text not null,
  description text not null default '',
  keywords    text[] not null default '{}',
  group_name  text not null default 'Other',
  sort_order  int not null default 0,
  hidden      boolean not null default false,
  locked      boolean not null default false,
  builtin     boolean not null default false,
  merged_into text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  bigint references users(id) on delete set null,
  primary key (org_id, key)
);
create table if not exists purpose_retags (
  id          bigserial primary key,
  org_id      bigint not null references organisations(id) on delete cascade,
  key         text not null,
  last_conversation_id bigint not null default 0,
  checked     int not null default 0,
  tagged      int not null default 0,
  status      text not null default 'queued' check (status in ('queued','done')),
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
` },
{ id: '014_rebuild_email_master_kalyan', sql: String.raw`
-- ── Master data: bank, discount, freight, delivery partners, Kalyan types and modes (one value per key, with history) ──
create table if not exists master_values (
  org_id     bigint not null references organisations(id) on delete cascade,
  key        text not null,
  value      jsonb not null default '{}',
  updated_at timestamptz not null default now(),
  updated_by bigint references users(id) on delete set null,
  primary key (org_id, key)
);
create table if not exists master_history (
  id         bigserial primary key,
  org_id     bigint not null references organisations(id) on delete cascade,
  key        text not null,
  value      jsonb not null,
  changed_at timestamptz not null default now(),
  changed_by bigint references users(id) on delete set null
);
create index if not exists master_history_idx on master_history (org_id, key, changed_at desc);
create table if not exists master_files (
  org_id       bigint not null references organisations(id) on delete cascade,
  key          text not null,
  file_name    text not null default '',
  content_type text not null default 'image/png',
  bytes        bytea not null,
  updated_at   timestamptz not null default now(),
  primary key (org_id, key)
);

-- ── Books (combined): the book list (Suchi) and the book links joined by code ──
alter table book_titles add column if not exists suchi_title text;
alter table book_titles add column if not exists native_title text;
alter table book_titles add column if not exists size_en text;
alter table book_titles add column if not exists pages int;
alter table book_titles add column if not exists carton int;
alter table book_titles add column if not exists binding text;
alter table book_titles add column if not exists best_seller boolean not null default false;
alter table book_titles add column if not exists editions jsonb not null default '[]';
alter table book_titles add column if not exists set_code text;
alter table book_titles add column if not exists suchi_price numeric;
alter table book_titles add column if not exists in_suchi boolean not null default false;
alter table book_titles add column if not exists in_links boolean not null default false;
alter table book_titles add column if not exists edited_fields text[] not null default '{}';
create table if not exists book_sets (
  org_id    bigint not null references organisations(id) on delete cascade,
  set_code  text not null,
  codes     text[] not null default '{}',
  volumes   int,
  primary key (org_id, set_code)
);
create table if not exists master_uploads (
  id          bigserial primary key,
  org_id      bigint not null references organisations(id) on delete cascade,
  kind        text not null,
  file_name   text not null default '',
  bytes       bytea,
  summary     jsonb not null default '{}',
  uploaded_by bigint references users(id) on delete set null,
  uploaded_at timestamptz not null default now()
);
create index if not exists master_uploads_idx on master_uploads (org_id, kind, uploaded_at desc);

-- ── Email: primary group (6 tabs), sub-tags, criticality, completeness, reply status ──
alter table conversations add column if not exists primary_group text;
alter table conversations add column if not exists sub_tags text[] not null default '{}';
alter table conversations add column if not exists group_locked boolean not null default false;
alter table conversations add column if not exists criticality text;
alter table conversations add column if not exists criticality_locked boolean not null default false;
alter table conversations add column if not exists completeness int;
alter table conversations add column if not exists facts jsonb not null default '[]';
alter table conversations add column if not exists open_questions jsonb not null default '[]';
alter table conversations add column if not exists reply_status text not null default 'pending';
alter table conversations add column if not exists not_for_reply boolean not null default false;
alter table conversations add column if not exists not_for_reply_locked boolean not null default false;
alter table conversations add column if not exists reader_language text;
alter table conversations add column if not exists enriched_at timestamptz;
alter table conversations add column if not exists needs_enrich boolean not null default true;
-- answers staff typed on this email (question key → answer); lookups (order number, Kalyan number, books, place) re-run the enrichment
alter table conversations add column if not exists answers jsonb not null default '{}';
create index if not exists conversations_group_idx on conversations (org_id, primary_group, last_message_at desc);
create index if not exists conversations_needs_enrich_idx on conversations (org_id) where needs_enrich;
create index if not exists conversations_open_q_idx on conversations using gin (open_questions jsonb_path_ops);
alter table emails add column if not exists attachments jsonb not null default '[]';

-- answers staff save once and reuse on every email that asks the same question
create table if not exists standing_answers (
  id           bigserial primary key,
  org_id       bigint not null references organisations(id) on delete cascade,
  question_key text not null,
  question     text not null default '',
  answer       text not null,
  group_key    text,
  created_by   bigint references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (org_id, question_key)
);
create table if not exists saved_views (
  id         bigserial primary key,
  org_id     bigint not null references organisations(id) on delete cascade,
  user_id    bigint not null references users(id) on delete cascade,
  name       text not null,
  query      text not null default '',
  created_at timestamptz not null default now()
);
create table if not exists completeness_daily (
  org_id      bigint not null references organisations(id) on delete cascade,
  day         date not null,
  group_key   text not null,
  emails      int not null default 0,
  complete    int not null default 0,
  avg_pct     numeric not null default 0,
  primary key (org_id, day, group_key)
);

-- send queue: Send waits 30 seconds (undo) or until the chosen "send later" time; never automatic
alter table reply_drafts add column if not exists send_at timestamptz;
alter table reply_drafts add column if not exists queued_by bigint references users(id) on delete set null;
alter table reply_drafts add column if not exists attachments jsonb not null default '[]';
alter table reply_drafts drop constraint if exists reply_drafts_status_check;
alter table reply_drafts add constraint reply_drafts_status_check check (status in ('draft','queued','sent','dismissed','replied_elsewhere'));
create index if not exists reply_drafts_queue_idx on reply_drafts (send_at) where status = 'queued';

-- ── Bulk orders and quotes ──
create table if not exists bulk_requests (
  id              bigserial primary key,
  org_id          bigint not null references organisations(id) on delete cascade,
  conversation_id bigint not null references conversations(id) on delete cascade,
  stage           text not null default 'received',
  items           jsonb not null default '[]',
  totals          jsonb not null default '{}',
  value           numeric,
  quote_no        text,
  quote_pdf       bytea,
  quote_at        timestamptz,
  notes           text not null default '',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  updated_by      bigint references users(id) on delete set null,
  unique (conversation_id)
);
create index if not exists bulk_requests_org_idx on bulk_requests (org_id, stage, updated_at desc);
create sequence if not exists quote_seq;

-- ── Kalyan customers: uploaded only (master file and current-year file), never created from email ──
create table if not exists kalyan_customers (
  org_id        bigint not null references organisations(id) on delete cascade,
  custno        text not null,
  book_id       text,
  sub_type      text not null default '',
  cust_type     text,
  name          text not null default '',
  title         text, first_name text, mid_name text, last_name text,
  add1          text, add2 text, add3 text,
  address       text not null default '',
  city          text not null default '',
  pin           text not null default '',
  state         text not null default '',
  state_norm    text,
  country       text not null default '',
  regdate       date,
  year_start    text, year_end text,
  disp_mode     text, force_mode text,
  vpp_status    text, vppst text, next_yr_novpp text,
  dead          boolean not null default false,
  dead_reason   text,
  mail_status   text,
  rej_reason    text,
  old_custno    text,
  nqty          int, hqty int,
  bal_amt       numeric, cur_year_bal numeric, last_year_bal numeric,
  max_issue     text,
  subbranch     text, postal_centre text,
  alt_address   jsonb,
  extra         jsonb not null default '{}',
  in_master     boolean not null default false,
  first_year    int,
  source        text not null default 'master',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (org_id, custno)
);
create index if not exists kalyan_customers_state_idx on kalyan_customers (org_id, state_norm);
create table if not exists kalyan_customer_years (
  org_id     bigint not null references organisations(id) on delete cascade,
  custno     text not null,
  year       int not null,
  sub_type   text not null default '',
  receipt_no text,
  paid_on    date,
  name       text not null default '',
  address    text not null default '',
  city       text not null default '',
  state      text not null default '',
  pin        text not null default '',
  country    text not null default '',
  batch_id   bigint references upload_batches(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (org_id, custno, year)
);
create index if not exists kalyan_customer_years_year_idx on kalyan_customer_years (org_id, year);
create table if not exists kalyan_customer_stage (
  batch_id bigint not null references upload_batches(id) on delete cascade,
  rowno    int not null,
  data     jsonb not null,
  primary key (batch_id, rowno)
);

-- uploads: the two Kalyan customer files, and a review step before anything is applied
alter table upload_batches drop constraint if exists upload_batches_kind_check;
alter table upload_batches add constraint upload_batches_kind_check check (kind in ('orders','kalyan','books','prices','kalyan_master','kalyan_current'));
alter table upload_batches drop constraint if exists upload_batches_status_check;
alter table upload_batches add constraint upload_batches_status_check check (status in ('receiving','review','queued','processing','done','failed','cancelled'));
alter table upload_batches add column if not exists review jsonb not null default '{}';
alter table upload_batches add column if not exists options jsonb not null default '{}';
` },
{ id: '015_pin_state_insight_indexes', sql: pinStateSql() + String.raw`
create index if not exists kalyan_customer_years_cust_idx on kalyan_customer_years (org_id, custno, year);
create index if not exists kalyan_dispatches_cust_idx on kalyan_dispatches (org_id, custno);
create index if not exists book_titles_suchi_idx on book_titles (org_id) where in_suchi;
` },
{ id: '016_app_settings', sql: String.raw`
-- settings for the whole installation (the AI provider and its keys, encrypted)
create table if not exists app_settings (
  key        text primary key,
  value      jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
` },
{ id: '017_ai_reanalysis', sql: String.raw`
-- threads analysed by the rules engine are analysed again by the AI; this is when the AI was last tried for one
alter table conversations add column if not exists ai_retry_at timestamptz;
create index if not exists conversations_rules_idx on conversations (org_id) where analysis_model like 'remail-heuristic%';
` },
{ id: '018_ai_only_remove_rules_analysis', sql: String.raw`
-- why an email is still waiting for the AI (no AI set up, a paused quota, an error)
alter table conversations add column if not exists analysis_pending_reason text;
-- the rules engine is no longer used unless chosen: its analysis and the drafts built on it are removed, and those
-- emails wait for the AI. Replies someone edited are kept.
delete from reply_drafts d where d.status = 'draft' and not d.edited
   and d.conversation_id in (select id from conversations where analysis_model like 'remail-heuristic%');
update conversations set needs_analysis = true, analysis_model = null, ai_retry_at = null, needs_enrich = false,
       analysis_pending_reason = 'Analysed by the rules engine before, now waiting for the AI'
 where analysis_model like 'remail-heuristic%';
` },
{ id: '019_email_html', sql: String.raw`
-- the HTML of each email as sent (sanitised when shown); emails read earlier are fetched from Gmail when opened
alter table emails add column if not exists body_html text;
alter table emails add column if not exists html_checked boolean not null default false;
` },
{ id: '020_claude_categories', sql: String.raw`
-- what Claude read out of each email (category, language, confidence, books with quantities, numbers, reasoning)
alter table conversations add column if not exists ai_extract jsonb;
alter table conversations add column if not exists needs_review boolean not null default false;
alter table conversations add column if not exists review_reason text;
alter table conversations add column if not exists analysis_version int not null default 0;
create index if not exists conversations_needs_review on conversations (org_id) where needs_review;
-- corrections made in Needs review, used as examples in every analysis
create table if not exists classification_corrections (
  id bigserial primary key,
  org_id bigint not null references organisations(id) on delete cascade,
  conversation_id bigint references conversations(id) on delete set null,
  subject text, snippet text,
  from_category text, to_category text not null, to_sub_tag text, note text,
  active boolean not null default true,
  created_by text, created_at timestamptz not null default now()
);
create index if not exists classification_corrections_org on classification_corrections (org_id, created_at desc);
-- tracking requests now have their own tab
update conversations set primary_group='order_status', sub_tags='{}' where primary_group='order_issues' and 'tracking' = any(sub_tags);
` },
{ id: '021_price_table_compose', sql: String.raw`
-- the price table in a reply (books and quantities; prices are looked up when shown), editable by staff
alter table conversations add column if not exists price_items jsonb;
alter table conversations add column if not exists price_unmatched jsonb;
alter table conversations add column if not exists price_items_edited boolean not null default false;
-- the reply built from the facts in code, and Claude's composition of it
alter table reply_drafts add column if not exists facts_body text;
alter table reply_drafts add column if not exists needs_compose boolean not null default false;
alter table reply_drafts add column if not exists compose_error text;
alter table reply_drafts add column if not exists composed_at timestamptz;
alter table reply_drafts add column if not exists instructions text;
create index if not exists reply_drafts_needs_compose on reply_drafts (org_id) where needs_compose;
` },
{ id: '022_documents', sql: String.raw`
-- standard documents staff can attach to a reply (Settings → Documents): payment information, branch details …
create table if not exists documents (
  id bigserial primary key,
  org_id bigint not null references organisations(id) on delete cascade,
  key text,
  name text not null,
  description text,
  filename text, mime text, size int, data bytea,
  active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), updated_by text
);
create unique index if not exists documents_org_key on documents (org_id, key) where key is not null;
` },
{ id: '023_skills_knowledge', sql: String.raw`
-- Settings → Skills & Knowledge: instruction sets and facts given to Claude, with versions
create table if not exists kb_entries (
  id bigserial primary key,
  org_id bigint not null references organisations(id) on delete cascade,
  key text,
  kind text not null check (kind in ('skill','knowledge')),
  category text,
  name text not null,
  applies_when text,
  groups text[] not null default '{}',
  purposes text[] not null default '{compose}',
  body text,
  live text,
  active boolean not null default true,
  source text not null default 'user',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), updated_by text
);
create unique index if not exists kb_entries_org_key on kb_entries (org_id, key) where key is not null;
create table if not exists kb_versions (
  id bigserial primary key,
  entry_id bigint not null references kb_entries(id) on delete cascade,
  version int not null,
  name text, applies_when text, groups text[], purposes text[], body text, active boolean,
  changed_by text, changed_at timestamptz not null default now(), note text,
  unique (entry_id, version)
);
` },
{ id: '024_learning_generated_docs', sql: String.raw`
-- learning from sent replies: the schedule, each run, and changes waiting for approval
create table if not exists kb_learning (
  org_id bigint primary key references organisations(id) on delete cascade,
  enabled boolean not null default true, weekday int not null default 0, hour int not null default 22,
  auto_apply boolean not null default true, first_days int not null default 180, last_weekly_at timestamptz
);
create table if not exists kb_learn_runs (
  id bigserial primary key,
  org_id bigint not null references organisations(id) on delete cascade,
  trigger text not null, period_from timestamptz, period_to timestamptz,
  started_at timestamptz not null default now(), finished_at timestamptz, started_by text,
  status text not null default 'running', replies int, created int, updated int, proposed int, summary text
);
create table if not exists kb_proposals (
  id bigserial primary key,
  org_id bigint not null references organisations(id) on delete cascade,
  run_id bigint references kb_learn_runs(id) on delete set null,
  entry_id bigint references kb_entries(id) on delete cascade,
  new_key text, kind text not null, name text not null, category text, applies_when text, groups text[], purposes text[], body text not null, why text,
  status text not null default 'pending', decided_by text, decided_at timestamptz, created_at timestamptz not null default now()
);
create index if not exists kb_proposals_pending on kb_proposals (org_id) where status='pending';
-- standard documents made by Gita Mail from Master data (made again when the data changes)
alter table documents add column if not exists generated boolean not null default false;
alter table documents add column if not exists generated_at timestamptz;
` },
{ id: '025_sets_prices_postage', sql: String.raw`
-- from the Gita Press operations skill: the set and combo list, the price change log, book weights, India Post tariff
alter table book_sets add column if not exists copies int not null default 1;
alter table book_sets add column if not exists kind text;
alter table book_sets add column if not exists title_en text;
alter table book_sets add column if not exists title_hi text;
alter table book_sets add column if not exists source text not null default 'suchi';
alter table book_titles add column if not exists weight_g int;
create table if not exists price_changes (
  org_id bigint not null references organisations(id) on delete cascade,
  code text not null, changed_on date not null, name text, prev numeric, cur numeric not null,
  primary key (org_id, code, changed_on)
);
create table if not exists intl_postage (
  org_id bigint not null references organisations(id) on delete cascade,
  service text not null default 'air_parcel', country text not null, first_slab numeric not null, additional_slab numeric not null, slab_g int not null default 250,
  updated_at timestamptz not null default now(),
  primary key (org_id, service, country)
);
` },
{ id: '026_size_weights', sql: String.raw`
-- what a book of each Suchi size weighs: a range, and where in it a book falls by its pages (for postage abroad)
create table if not exists size_weights (
  org_id bigint not null references organisations(id) on delete cascade,
  size text not null, size_hi text, from_g int not null, to_g int not null,
  pages_lo int, pages_hi int, sort int not null default 0,
  updated_at timestamptz not null default now(), updated_by bigint,
  primary key (org_id, size)
);
` },
{ id: '027_asin_codes', sql: String.raw`
-- Amazon ASINs → Gita Press codes (from the Amazon master playbook and the book links), to read ASINs in email
create table if not exists asin_codes (
  org_id bigint not null references organisations(id) on delete cascade,
  asin text not null, code text not null, sku text, source text not null default 'amazon master',
  primary key (org_id, asin)
);
` },
{ id: '028_intl_tariff_price_final_customer360', sql: String.raw`
-- India Post international tariff by weight band (100 g steps to 100 kg): charge to add, packages and service per band
create table if not exists intl_tariff (
  org_id    bigint not null references organisations(id) on delete cascade,
  country   text not null,
  post_name text,
  top_g     int not null,
  charge    numeric,
  packages  int not null default 1,
  service   text,
  updated_at timestamptz not null default now(),
  primary key (org_id, country, top_g)
);
-- the price table in a reply: hand-set prices, discount and postage; saved or finalised
alter table conversations add column if not exists price_overrides jsonb not null default '{}';
alter table conversations add column if not exists price_status text not null default 'draft';
alter table conversations add column if not exists price_saved_at timestamptz;
alter table conversations add column if not exists price_final_at timestamptz;
alter table conversations add column if not exists price_final_by bigint references users(id) on delete set null;
-- one row per email address: everything known about the person, rebuilt from orders, Kalyan dispatches and email
create table if not exists customer_profiles (
  org_id bigint not null references organisations(id) on delete cascade,
  email text not null,
  customer_id bigint,
  name text, phone text, address text, city text, state text, pin text, country text,
  international boolean not null default false,
  sources text[] not null default '{}',
  gp_customer boolean not null default false,
  kalyan_customer boolean not null default false,
  kalyan_custnos text[] not null default '{}',
  kalyan_type text, kalyan_last_dispatch date, kalyan_renewal date, kalyan_mode text,
  orders_count int not null default 0, orders_spend numeric not null default 0,
  first_order timestamptz, last_order timestamptz, orders_12m int not null default 0, spend_12m numeric not null default 0,
  last_order_status text, sites text[] not null default '{}', payment_methods text[] not null default '{}',
  unfulfilled int not null default 0, unfulfilled_why text[] not null default '{}',
  emails_in int not null default 0, conversations int not null default 0, first_email timestamptz, last_email timestamptz,
  order_queries int not null default 0, order_issues int not null default 0, open_issues int not null default 0,
  groups text[] not null default '{}', language text, sentiment text,
  bulk_requests int not null default 0, bulk_value numeric not null default 0, bulk_stage text,
  enquiries_no_order boolean not null default false, free_books boolean not null default false,
  books_asked text[] not null default '{}',
  lifecycle text, value_tier text, rfm text,
  refreshed_at timestamptz not null default now(),
  primary key (org_id, email)
);
create index if not exists customer_profiles_flags_idx on customer_profiles (org_id, gp_customer, kalyan_customer, international);
-- what staff add to a person: tags, notes, opted out of marketing (kept when the profiles are rebuilt)
create table if not exists customer_marketing (
  org_id bigint not null references organisations(id) on delete cascade,
  email text not null,
  tags text[] not null default '{}',
  do_not_contact boolean not null default false,
  notes text not null default '',
  updated_at timestamptz not null default now(),
  updated_by bigint references users(id) on delete set null,
  primary key (org_id, email)
);
-- marketing: the message proposed for a group, as staff edited it, and each campaign (an audience taken for a message)
create table if not exists marketing_segment_texts (
  org_id bigint not null references organisations(id) on delete cascade,
  segment text not null,
  subject text not null default '', body text not null default '', subject_hi text not null default '', body_hi text not null default '',
  updated_at timestamptz not null default now(), updated_by bigint references users(id) on delete set null,
  primary key (org_id, segment)
);
create table if not exists marketing_campaigns (
  id bigserial primary key,
  org_id bigint not null references organisations(id) on delete cascade,
  segment text not null, name text not null, subject text not null default '', body text not null default '',
  audience int not null default 0, emails text[] not null default '{}', status text not null default 'exported',
  notes text not null default '',
  created_at timestamptz not null default now(), created_by bigint references users(id) on delete set null
);
create index if not exists marketing_campaigns_org_idx on marketing_campaigns (org_id, created_at desc);
` },
];
