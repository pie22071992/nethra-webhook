-- Chendure Dental Care: referrals, discount credits, packages and loyalty.
-- Run once AFTER schema.sql: Supabase -> SQL Editor -> New query -> paste all -> Run.
-- Safe to run again (everything is "if not exists").

-- Clinic settings (one row per key). Key 'rewards' holds the referral and loyalty rules.
create table if not exists settings (
  key text primary key,
  value jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
insert into settings (key, value) values
  ('rewards', '{"ref_new_pct": 10, "ref_referrer_amount": 200, "loyalty_on": false, "loyalty_visits": 5, "loyalty_pct": 5}')
on conflict (key) do nothing;

-- Referral code and "referred by" on each patient
alter table patients add column if not exists referral_code text;
alter table patients add column if not exists referred_by uuid references patients(id) on delete set null;
alter table patients add column if not exists referral_rewarded boolean not null default false;
update patients set referral_code = upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6))
  where referral_code is null;
alter table patients alter column referral_code set default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
create unique index if not exists patients_referral_code_idx on patients(referral_code);

-- Discount credits a patient can use on a bill (referral rewards)
create table if not exists credits (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id) on delete cascade,
  kind text not null check (kind in ('referral_new', 'referral_referrer')),
  amount numeric(10,2) not null default 0,     -- rupees off
  percent numeric(5,2) not null default 0,     -- or percent off the bill
  note text,
  source_patient_id uuid references patients(id) on delete set null,
  used_invoice_id uuid references invoices(id) on delete set null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists credits_patient_idx on credits(patient_id);

-- Packages the clinic sells, e.g. "Cleaning pack: Scaling x2 + Consultation x2, 365 days"
create table if not exists packages (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  price numeric(10,2) not null default 0,
  items jsonb not null default '[]',           -- [{name, count}] treatments included free
  discount_pct numeric(5,2) not null default 0, -- % off other treatments while valid
  validity_days int not null default 365,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Packages a patient has bought, with uses left
create table if not exists patient_packages (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id) on delete cascade,
  package_id uuid references packages(id) on delete set null,
  name text not null,
  remaining jsonb not null default '{}',       -- {"Treatment name": uses left}
  discount_pct numeric(5,2) not null default 0,
  valid_until date not null,
  invoice_id uuid references invoices(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists patient_packages_patient_idx on patient_packages(patient_id);

-- Each discount on a bill, shown line by line: [{label, amount, kind}]
alter table invoices add column if not exists discount_lines jsonb not null default '[]';

-- Lock the new tables like the others: only the server key may use them.
alter table settings enable row level security;
alter table credits enable row level security;
alter table packages enable row level security;
alter table patient_packages enable row level security;
revoke all on settings, credits, packages, patient_packages from anon, authenticated;
grant all on settings, credits, packages, patient_packages to service_role;

-- ---------- Care instructions after treatment (Tamil, English, Hindi) ----------
-- "keywords": words in the doctor's "Treatment done" text that pick this topic (comma-separated).
-- The app always adds: call the clinic on 90423 66909 for heavy bleeding, swelling or fever.
create table if not exists care_instructions (
  id uuid primary key default gen_random_uuid(),
  topic text not null unique,
  keywords text not null default '',
  name_en text not null,
  name_ta text not null default '',
  name_hi text not null default '',
  text_en text not null default '',
  text_ta text not null default '',
  text_hi text not null default '',
  active boolean not null default true,
  updated_at timestamptz not null default now()
);

-- Care attached to each visit, when it was sent, and the link token for the care page
alter table visits add column if not exists care jsonb not null default '[]';
alter table visits add column if not exists care_sent_at timestamptz;
alter table visits add column if not exists care_token text default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''));
update visits set care_token = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '') where care_token is null;
create unique index if not exists visits_care_token_idx on visits(care_token);

-- Patients may choose Hindi too
alter table patients drop constraint if exists patients_lang_check;
alter table patients add constraint patients_lang_check check (lang in ('ta', 'en', 'hi'));

alter table care_instructions enable row level security;
revoke all on care_instructions from anon, authenticated;
grant all on care_instructions to service_role;

insert into care_instructions (topic, keywords, name_en, name_ta, name_hi, text_en, text_ta, text_hi) values
('extraction', 'extraction, extract, removal, removed, wisdom, pulled',
 'Tooth extraction', 'பல் எடுத்தல்', 'दाँत निकालना',
 $t$Bite firmly on the gauze for 30–45 minutes.
For 24 hours: do not spit, rinse, use a straw or smoke.
Eat soft, cool food and chew on the other side.
From the next day, rinse gently with warm salt water after meals.
Take medicines only as the doctor prescribed.$t$,
 $t$பஞ்சை 30–45 நிமிடங்கள் உறுதியாகக் கடித்துக் கொள்ளுங்கள்.
24 மணி நேரம் துப்பவோ, வாய் கொப்பளிக்கவோ, ஸ்ட்ரா பயன்படுத்தவோ, புகைபிடிக்கவோ வேண்டாம்.
மென்மையான, குளிர்ந்த உணவு சாப்பிடுங்கள்; மறுபக்கம் மென்று சாப்பிடுங்கள்.
அடுத்த நாளிலிருந்து, சாப்பிட்ட பின் வெதுவெதுப்பான உப்பு நீரில் மெதுவாக வாய் கொப்பளியுங்கள்.
மருத்துவர் சொன்னபடி மட்டுமே மருந்துகளை எடுத்துக் கொள்ளுங்கள்.$t$,
 $t$गॉज़ को 30–45 मिनट तक कसकर दबाकर रखें।
24 घंटे तक थूकें नहीं, कुल्ला न करें, स्ट्रॉ का उपयोग न करें और धूम्रपान न करें।
नरम, ठंडा खाना खाएँ और दूसरी तरफ से चबाएँ।
अगले दिन से खाने के बाद गुनगुने नमक वाले पानी से धीरे से कुल्ला करें।
दवाइयाँ केवल डॉक्टर के बताए अनुसार लें।$t$),

('root_canal', 'root canal, rct, pulpectomy',
 'Root canal treatment', 'வேர் சிகிச்சை (RCT)', 'रूट कैनाल',
 $t$Do not chew on this tooth until the cap (crown) is fixed.
Mild pain for 2–3 days is normal; take the medicines as prescribed.
Do not eat until the numbness wears off.
Brush and floss as usual.
Come back on the given date to finish the treatment and fix the cap.$t$,
 $t$கேப் (கிரவுன்) பொருத்தும் வரை அந்தப் பல்லால் கடித்து மெல்ல வேண்டாம்.
2–3 நாட்கள் லேசான வலி இருப்பது இயல்பு; மருத்துவர் சொன்ன மருந்துகளை எடுத்துக் கொள்ளுங்கள்.
மரத்துப்போனது சரியாகும் வரை சாப்பிட வேண்டாம்.
வழக்கம் போல பல் துலக்குங்கள்.
சிகிச்சையை முடிக்கவும் கேப் பொருத்தவும் குறித்த நாளில் வாருங்கள்.$t$,
 $t$कैप (क्राउन) लगने तक इस दाँत से न चबाएँ।
2–3 दिन हल्का दर्द सामान्य है; डॉक्टर की बताई दवाइयाँ लें।
सुन्नपन खत्म होने तक कुछ न खाएँ।
हमेशा की तरह ब्रश करें।
इलाज पूरा करने और कैप लगवाने के लिए तय दिन पर आएँ।$t$),

('filling', 'filling, restoration, composite, gic, cavity',
 'Tooth filling', 'பல் அடைப்பு (Filling)', 'दाँत की फिलिंग',
 $t$Do not eat for 1 hour, and avoid biting hard food on this tooth for 24 hours.
Eat only after the numbness wears off.
Mild sensitivity to cold for a few days is normal.
If the tooth feels high when you bite, call the clinic.$t$,
 $t$1 மணி நேரம் சாப்பிட வேண்டாம்; 24 மணி நேரம் இந்தப் பல்லால் கடினமான உணவைக் கடிக்க வேண்டாம்.
மரத்துப்போனது சரியான பின்பே சாப்பிடுங்கள்.
சில நாட்கள் குளிர்ச்சிக்கு லேசான கூச்சம் இருப்பது இயல்பு.
கடிக்கும்போது பல் உயரமாக உணர்ந்தால் கிளினிக்கை அழைக்கவும்.$t$,
 $t$1 घंटे तक कुछ न खाएँ और 24 घंटे तक इस दाँत से सख्त चीज़ें न चबाएँ।
सुन्नपन खत्म होने के बाद ही खाएँ।
कुछ दिन ठंडे से हल्की झनझनाहट सामान्य है।
काटते समय दाँत ऊँचा लगे तो क्लिनिक को कॉल करें।$t$),

('cleaning', 'scaling, cleaning, polishing, prophylaxis',
 'Scaling and cleaning', 'பல் சுத்தம் (Scaling)', 'दाँतों की सफाई',
 $t$Some sensitivity and slight gum bleeding for 1–2 days is normal.
For 24 hours avoid very hot or very cold food, tea and coffee.
Brush twice a day with a soft brush and rinse with warm salt water.
Get your teeth cleaned every 6 months.$t$,
 $t$1–2 நாட்கள் லேசான கூச்சமும் ஈறில் சிறிது இரத்தமும் இருப்பது இயல்பு.
24 மணி நேரம் மிகச் சூடான, மிகக் குளிர்ந்த உணவுகளையும் டீ, காபியையும் தவிர்க்கவும்.
மென்மையான பிரஷ்ஷால் தினமும் இரண்டு முறை பல் துலக்குங்கள்; வெதுவெதுப்பான உப்பு நீரில் வாய் கொப்பளியுங்கள்.
6 மாதத்திற்கு ஒருமுறை பல் சுத்தம் செய்து கொள்ளுங்கள்.$t$,
 $t$1–2 दिन हल्की झनझनाहट और मसूड़ों से थोड़ा खून आना सामान्य है।
24 घंटे तक बहुत गरम या बहुत ठंडी चीज़ें और चाय-कॉफ़ी से बचें।
नरम ब्रश से दिन में दो बार ब्रश करें और गुनगुने नमक वाले पानी से कुल्ला करें।
हर 6 महीने में दाँतों की सफाई करवाएँ।$t$),

('crown', 'crown, cap, bridge, fpd',
 'Crown / cap', 'கேப் / கிரவுன்', 'कैप / क्राउन',
 $t$With a temporary cap, avoid sticky and hard food on that side.
After the permanent cap, do not eat for 1 hour and do not bite very hard things like bones or ice.
Mild sensitivity for a few days is normal.
If the cap feels loose or high when you bite, call the clinic.$t$,
 $t$தற்காலிக கேப் இருந்தால் அந்தப் பக்கம் ஒட்டும், கடினமான உணவைத் தவிர்க்கவும்.
நிரந்தர கேப் பொருத்திய பின் 1 மணி நேரம் சாப்பிட வேண்டாம்; எலும்பு, ஐஸ் போன்ற மிகக் கடினமானவற்றைக் கடிக்க வேண்டாம்.
சில நாட்கள் லேசான கூச்சம் இருப்பது இயல்பு.
கேப் தளர்வாக இருந்தாலோ கடிக்கும்போது உயரமாக உணர்ந்தாலோ கிளினிக்கை அழைக்கவும்.$t$,
 $t$अस्थायी कैप हो तो उस तरफ चिपचिपी और सख्त चीज़ें न खाएँ।
स्थायी कैप लगने के बाद 1 घंटे तक न खाएँ और हड्डी या बर्फ जैसी बहुत सख्त चीज़ें न चबाएँ।
कुछ दिन हल्की झनझनाहट सामान्य है।
कैप ढीली लगे या काटते समय ऊँची लगे तो क्लिनिक को कॉल करें।$t$),

('braces', 'braces, orthodontic, ortho, bracket, aligner, wire',
 'Braces', 'பிரேஸஸ் (கிளிப்)', 'ब्रेसेस',
 $t$Soreness for 3–5 days is normal; eat soft food.
Avoid hard and sticky food such as nuts, chewing gum, toffee and corn.
Brush after every meal and clean around the brackets.
If a wire pokes, cover it with ortho wax; if a wire breaks, call the clinic.
Do not miss your monthly visits.$t$,
 $t$3–5 நாட்கள் வலி இருப்பது இயல்பு; மென்மையான உணவு சாப்பிடுங்கள்.
கொட்டைகள், சூயிங்கம், மிட்டாய், சோளம் போன்ற கடினமான, ஒட்டும் உணவுகளைத் தவிர்க்கவும்.
ஒவ்வொரு முறை சாப்பிட்ட பின்னும் பல் துலக்கி, பிராக்கெட்டுகளைச் சுற்றி சுத்தம் செய்யுங்கள்.
கம்பி குத்தினால் ஆர்த்தோ வாக்ஸ் வையுங்கள்; கம்பி உடைந்தால் கிளினிக்கை அழைக்கவும்.
மாதாந்திர வருகைகளைத் தவறவிடாதீர்கள்.$t$,
 $t$3–5 दिन दर्द सामान्य है; नरम खाना खाएँ।
मेवे, च्युइंग गम, टॉफ़ी और भुट्टा जैसी सख्त और चिपचिपी चीज़ें न खाएँ।
हर बार खाने के बाद ब्रश करें और ब्रैकेट के आसपास साफ़ करें।
तार चुभे तो ऑर्थो वैक्स लगाएँ; तार टूटे तो क्लिनिक को कॉल करें।
हर महीने की विज़िट न छोड़ें।$t$),

('implant', 'implant',
 'Dental implant', 'இம்பிளான்ட்', 'इम्प्लांट',
 $t$Bite on the gauze for 30–60 minutes. For 24 hours do not spit, rinse or use a straw.
On the first day, hold an ice pack on the cheek for 15 minutes, then rest 15 minutes, and repeat.
Eat soft food, chew on the other side and do not smoke.
Take the antibiotics and pain medicines fully, as prescribed.
From the second day, rinse with warm salt water.$t$,
 $t$பஞ்சை 30–60 நிமிடங்கள் கடித்துக் கொள்ளுங்கள். 24 மணி நேரம் துப்பவோ, வாய் கொப்பளிக்கவோ, ஸ்ட்ரா பயன்படுத்தவோ வேண்டாம்.
முதல் நாள் கன்னத்தின் வெளியே ஐஸ் பேக்கை 15 நிமிடம் வைத்து, 15 நிமிடம் இடைவெளி விட்டு மீண்டும் வையுங்கள்.
மென்மையான உணவு சாப்பிடுங்கள், மறுபக்கம் மென்று சாப்பிடுங்கள்; புகைபிடிக்க வேண்டாம்.
மருத்துவர் சொன்ன ஆன்டிபயாடிக், வலி மருந்துகளை முழுமையாக எடுத்துக் கொள்ளுங்கள்.
இரண்டாம் நாளிலிருந்து வெதுவெதுப்பான உப்பு நீரில் வாய் கொப்பளியுங்கள்.$t$,
 $t$गॉज़ को 30–60 मिनट दबाकर रखें। 24 घंटे तक थूकें नहीं, कुल्ला न करें और स्ट्रॉ का उपयोग न करें।
पहले दिन गाल के बाहर 15 मिनट बर्फ की सिकाई करें, फिर 15 मिनट रुकें, और दोहराएँ।
नरम खाना खाएँ, दूसरी तरफ से चबाएँ और धूम्रपान न करें।
डॉक्टर की बताई एंटीबायोटिक और दर्द की दवाइयाँ पूरी लें।
दूसरे दिन से गुनगुने नमक वाले पानी से कुल्ला करें।$t$),

('denture', 'denture, dentures, partial denture, complete denture, rpd',
 'Denture', 'பல்செட் (Denture)', 'डेंचर (नकली दाँत)',
 $t$Some soreness in the first few days is normal; start with soft food cut into small pieces.
Take the denture out at night, clean it with a brush and keep it in water.
Do not put the denture in boiling water.
If a sore spot does not go away, visit the clinic for an adjustment.$t$,
 $t$முதல் சில நாட்கள் லேசான புண் இருப்பது இயல்பு; சிறு துண்டுகளாக்கிய மென்மையான உணவில் தொடங்குங்கள்.
இரவில் பல்செட்டை கழற்றி, பிரஷ்ஷால் சுத்தம் செய்து தண்ணீரில் வையுங்கள்.
பல்செட்டை கொதிக்கும் நீரில் போட வேண்டாம்.
புண் சரியாகாவிட்டால் சரிசெய்ய கிளினிக்கிற்கு வாருங்கள்.$t$,
 $t$पहले कुछ दिन हल्का दर्द सामान्य है; छोटे टुकड़ों में नरम खाने से शुरू करें।
रात को डेंचर निकालें, ब्रश से साफ़ करें और पानी में रखें।
डेंचर को उबलते पानी में न डालें।
घाव ठीक न हो तो ठीक करवाने के लिए क्लिनिक आएँ।$t$),

('whitening', 'bleaching, whitening, whiten',
 'Teeth whitening', 'பல் வெண்மையாக்கல்', 'दाँत सफ़ेद करना',
 $t$For 48 hours avoid tea, coffee, cola, turmeric or coloured food, and smoking.
Some sensitivity for 1–2 days is normal; use a sensitivity toothpaste.
Brush gently twice a day.$t$,
 $t$48 மணி நேரம் டீ, காபி, கோலா, மஞ்சள் அல்லது நிறமுள்ள உணவுகள், புகைபிடித்தல் ஆகியவற்றைத் தவிர்க்கவும்.
1–2 நாட்கள் லேசான கூச்சம் இருப்பது இயல்பு; கூச்சத்திற்கான பற்பசை பயன்படுத்துங்கள்.
தினமும் இரண்டு முறை மெதுவாக பல் துலக்குங்கள்.$t$,
 $t$48 घंटे तक चाय, कॉफ़ी, कोला, हल्दी या रंगीन खाना और धूम्रपान से बचें।
1–2 दिन हल्की झनझनाहट सामान्य है; सेंसिटिविटी टूथपेस्ट इस्तेमाल करें।
दिन में दो बार धीरे से ब्रश करें।$t$)
on conflict (topic) do nothing;
