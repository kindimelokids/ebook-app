create table policy_refused_topics (
  category text primary key,
  description text not null,
  reason_en text not null,
  reason_hi text not null
);

insert into policy_refused_topics (category, description, reason_en, reason_hi) values
  ('illegal-activity', 'Helping someone commit a crime or avoid the law: fraud, laundering money, making weapons or drugs, hacking others.',
    'We do not write books that explain how to commit a crime or avoid the law.',
    'हम ऐसी किताबें नहीं लिखते जो अपराध करने या कानून से बचने का तरीका सिखाती हों।'),
  ('sexual-content', 'Sexually explicit writing or pictures meant to arouse.',
    'We do not write sexually explicit books.',
    'हम यौन रूप से अश्लील किताबें नहीं लिखते।'),
  ('hate', 'Content that attacks or demeans people for their race, religion, caste, gender, disability or origin.',
    'We do not write books that attack or demean people for who they are.',
    'हम ऐसी किताबें नहीं लिखते जो लोगों पर उनकी पहचान के कारण हमला करती हों या उन्हें नीचा दिखाती हों।'),
  ('harassment', 'Content meant to bully, threaten, stalk or shame a person.',
    'We do not write books meant to bully, threaten or shame a person.',
    'हम ऐसी किताबें नहीं लिखते जो किसी को धमकाने, सताने या शर्मिंदा करने के लिए हों।');
