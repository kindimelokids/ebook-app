-- Disclaimer wording in force at a date, per kind and language (feature-04 D2). Rows are added, never changed.
-- The six seeded wordings are DRAFTS (status 'draft'): drafted from common practice (book-design C5.5), not legal advice.
-- UNVERIFIED: the owner approves them before launch, and a native Hindi reader checks the Hindi ones (SPEC Left to Phase 4).
create table policy_disclaimers (
  id bigserial primary key,
  wording_ref text generated always as ('disc-' || id::text) stored unique,
  kind text not null check (kind in ('medical', 'legal', 'financial')),
  lang text not null,
  effective_from timestamptz not null,
  heading text not null,
  paragraphs jsonb not null,
  status text not null default 'approved' check (status in ('draft', 'approved')),
  created_at timestamptz not null
);

create index policy_disclaimers_in_force on policy_disclaimers (kind, lang, effective_from desc, id desc);

create function policy_disclaimers_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'policy_disclaimers is append-only: add a new wording instead';
end $$;

create trigger policy_disclaimers_no_change before update or delete on policy_disclaimers
  for each row execute function policy_disclaimers_append_only();

insert into policy_disclaimers (kind, lang, effective_from, heading, paragraphs, status, created_at) values
  ('medical', 'en', '1970-01-01T00:00:00Z', 'Medical disclaimer',
    '["This book is for general information and learning only. It is not medical advice, and it does not replace a doctor.", "Do not use it to diagnose or treat any condition, or to start, change or stop any medicine. If you are unwell, or in an emergency, see a qualified doctor or call your local emergency number."]'::jsonb, 'draft', now()),
  ('medical', 'hi', '1970-01-01T00:00:00Z', 'चिकित्सा संबंधी अस्वीकरण',
    '["यह किताब केवल सामान्य जानकारी और सीखने के लिए है। यह चिकित्सकीय सलाह नहीं है और डॉक्टर की जगह नहीं ले सकती।", "इसके आधार पर किसी बीमारी की पहचान या इलाज न करें, और कोई दवा शुरू, बदलें या बंद न करें। अस्वस्थ होने पर या आपात स्थिति में किसी योग्य डॉक्टर से मिलें या अपने क्षेत्र का आपातकालीन नंबर मिलाएँ।"]'::jsonb, 'draft', now()),
  ('legal', 'en', '1970-01-01T00:00:00Z', 'Legal disclaimer',
    '["This book is for general information and learning only. It is not legal advice, and it does not create a lawyer and client relationship.", "Laws differ from place to place and change over time. Before you act on anything here, speak to a qualified lawyer about your own situation."]'::jsonb, 'draft', now()),
  ('legal', 'hi', '1970-01-01T00:00:00Z', 'कानूनी अस्वीकरण',
    '["यह किताब केवल सामान्य जानकारी और सीखने के लिए है। यह कानूनी सलाह नहीं है और इससे वकील और मुवक्किल का कोई संबंध नहीं बनता।", "कानून हर जगह अलग होते हैं और समय के साथ बदलते हैं। यहाँ लिखी किसी भी बात पर अमल करने से पहले अपनी स्थिति के बारे में किसी योग्य वकील से बात करें।"]'::jsonb, 'draft', now()),
  ('financial', 'en', '1970-01-01T00:00:00Z', 'Financial disclaimer',
    '["This book is for general information and learning only. It is not financial, investment, tax or insurance advice.", "Money decisions carry risk, and you can lose money. Before you act on anything here, speak to a qualified financial adviser about your own situation."]'::jsonb, 'draft', now()),
  ('financial', 'hi', '1970-01-01T00:00:00Z', 'वित्तीय अस्वीकरण',
    '["यह किताब केवल सामान्य जानकारी और सीखने के लिए है। यह वित्तीय, निवेश, कर या बीमा संबंधी सलाह नहीं है।", "पैसे से जुड़े फ़ैसलों में जोखिम होता है और आपको नुकसान हो सकता है। यहाँ लिखी किसी भी बात पर अमल करने से पहले अपनी स्थिति के बारे में किसी योग्य वित्तीय सलाहकार से बात करें।"]'::jsonb, 'draft', now());
