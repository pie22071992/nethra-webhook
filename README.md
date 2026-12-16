# Nethra webhook

When a call with Nethra ends, Bolna sends the call details here. If an appointment was booked, this saves it to a Google Sheet and sends the clinic a WhatsApp message.

## 1. Bolna extractions

In the agent's Extractions tab, add these extractions (free text) so the webhook can read them:

- Patient Name
- Phone Number
- Appointment Date
- Appointment Time
- Reason

## 2. Google Sheet

1. Create a sheet with a tab named `Appointments` and this header row:
   `Received At | Call ID | Patient Name | Phone | Date | Time | Reason | Caller Number | Summary | Recording`
2. In Google Cloud Console: create a project, enable the **Google Sheets API**, create a **service account**, and download its JSON key.
3. Share the sheet with the service account's email (ends in `iam.gserviceaccount.com`) as **Editor**.

## 3. WhatsApp (Meta Cloud API)

1. At developers.facebook.com, create an app, add **WhatsApp**, and note the **Phone number ID** and an access token (use a permanent System User token for real use).
2. Create a message template (Utility category), for example `new_appointment`, with this body:
   `New appointment from Nethra. Name: {{1}}, Phone: {{2}}, Date: {{3}}, Time: {{4}}, Reason: {{5}}`
3. Wait for it to be approved.

## 4. Render

New Web Service from this repo. Build command `npm install`, start command `npm start`. Add these environment variables:

| Name | Value |
|---|---|
| GOOGLE_SERVICE_ACCOUNT_JSON | whole JSON key file contents |
| SHEET_ID | ID from the sheet URL |
| SHEET_TAB | Appointments |
| WHATSAPP_TOKEN | Meta access token |
| WHATSAPP_PHONE_NUMBER_ID | Meta phone number ID |
| CLINIC_WHATSAPP_NUMBER | e.g. 919876543210 |
| WHATSAPP_TEMPLATE_NAME | new_appointment |
| WHATSAPP_TEMPLATE_LANG | en |
| WEBHOOK_SECRET | any random word |

## 5. Connect Bolna

In Bolna's Extractions tab, "Push all execution data to webhook":
`https://YOUR-APP.onrender.com/webhook?key=YOUR_WEBHOOK_SECRET`

---

# Clinic app (patients + doctors + reception)

One app at `https://YOUR-APP.onrender.com/app/`, which is also the Play Store app.

- **Reception:** today's list, check-in, book or move appointments, Nethra bookings with an unclear date ("Needs a date"), new patients, bills and payments (cash, UPI or card), and sending the bill on WhatsApp.
- **Doctors:** everything reception has, plus visit notes (complaint, findings, diagnosis, treatment, medicines, advice, next visit), a dental chart (adult and child, FDI numbers) and an allergy alert.
- **Patients:** log in with a WhatsApp code, book or cancel appointments, and see their treatment, medicines, advice and bills.
- **Automatic messages (through n8n):** a reminder the day before an appointment, a "how are you feeling" message 2 days after treatment, and a reminder the day before the next visit the doctor set.
- Nethra calls and website bookings are added to the app automatically, and the patient is created from the phone number.

## A. Supabase (database)

1. Create a free project at supabase.com and choose the Mumbai region.
2. Open SQL Editor → New query, paste all of `supabase/schema.sql` and press Run.
   Then a new query with all of `supabase/002_referrals_packages.sql` and press Run (referrals, packages, regular-patient discount, care instructions, Hindi).
3. In Project Settings → API, copy the **Project URL** and the **service_role** key. Keep that key secret: it goes only into Render.

## B. Render environment variables (add these)

| Name | Value |
|---|---|
| SUPABASE_URL | Project URL |
| SUPABASE_SERVICE_KEY | service_role key |
| SESSION_SECRET | long random text (40+ characters) |
| ADMIN_USERNAME | e.g. `owner` |
| ADMIN_PIN | 8+ digits, only for the owner |
| JOBS_KEY | long random text, used by n8n |
| PUBLIC_URL | `https://YOUR-APP.onrender.com` |

Then log in at `/app/` → Clinic staff using the admin details, open **More** and add a login for each doctor and receptionist (each gets their own PIN). Also fill in the price list there.

## C. WhatsApp templates (WhatsApp Manager → Message templates)

Make each one in **English** (`en`). You can add **Tamil** (`ta`) and **Hindi** (`hi`) versions of the same name; patients get their own language, or English if that version is missing.

| Name | Category | Body |
|---|---|---|
| appointment_reminder | Utility | `Vanakkam {{1}}, reminder: your appointment at Chendure Dental Care is on {{2}} at {{3}}. Reply here to change it.` |
| treatment_followup | Utility | `Vanakkam {{1}}, how are you feeling after your treatment at Chendure Dental Care? Reply here if you have any pain or questions.` |
| review_reminder | Utility | `Vanakkam {{1}}, the doctor asked to see you again on {{2}} at Chendure Dental Care. Reply here to fix a time.` |
| bill_ready | Utility | `Vanakkam {{1}}, your bill {{2}} for {{3}} from Chendure Dental Care: {{4}}` |
| patient_app_link | Utility | `Vanakkam {{1}}, see your appointments, treatment and bills in the Chendure Dental Care app: {{2}}` |
| care_instructions | Utility | en: `Hello {{1}}, here are your care instructions after your {{2}} at Chendure Dental Care: {{3}} If you have heavy bleeding, swelling or fever, call the clinic on 90423 66909.` |
| | | ta: `வணக்கம் {{1}}, Chendure Dental Care-இல் உங்கள் {{2}} சிகிச்சைக்குப் பின் கவனிக்க வேண்டியவை: {{3}} அதிக இரத்தப்போக்கு, வீக்கம் அல்லது காய்ச்சல் இருந்தால் 90423 66909 என்ற எண்ணில் கிளினிக்கை அழைக்கவும்.` |
| | | hi: `नमस्ते {{1}}, Chendure Dental Care में आपके {{2}} के बाद ध्यान रखने वाली बातें यहाँ देखें: {{3}} अधिक खून बहने, सूजन या बुखार होने पर क्लिनिक को 90423 66909 पर कॉल करें।` |
| login_code | **Authentication** | (Meta writes the text; choose the "Copy code" button) |

`care_instructions` is sent once when the doctor saves a visit whose "Treatment done" matches a care topic (More → Care instructions), and again from the visit's "Send care instructions" button. Optional env: `CARE_TEMPLATE` (default `care_instructions`).

## D. n8n (automatic messages)

In n8n, choose Import from file → `n8n/clinic-messages.json`. Replace `YOUR-APP` and `PASTE_JOBS_KEY_HERE` in the 3 HTTP nodes, then turn the workflow on.

## E. Play Store

1. Go to pwabuilder.com, enter `https://YOUR-APP.onrender.com/app/` and choose Package for stores → Android. Use the package ID `com.chendure.dental`.
2. Download the package. Keep the signing key file and its passwords safe, because every update needs them.
3. Copy the **SHA-256 fingerprint** (from the PWABuilder download, and later also from Play Console → App integrity) into Render as `ANDROID_SHA256`. If there is more than one fingerprint, separate them with commas. This removes the browser bar in the app.
4. In Play Console, create the app, upload the `.aab`, add the privacy policy link and fill in the Data safety form (health info, name, phone).

## Security

- Staff log in with their own PIN, and PINs are stored scrypted. Patients log in with a one-time WhatsApp code that expires in 5 minutes and allows 5 tries.
- Sessions are signed, httpOnly, Secure, SameSite=Strict cookies: 12 hours for staff and 30 days for patients.
- Login and code requests are rate-limited. Writes from other sites are refused. Strict CSP and HSTS headers are set.
- Receptionists cannot see clinical notes or change the dental chart.
- Supabase tables have Row Level Security on with no public access. Only this server, with the service key, can read them.
- Bill links use 256-bit random tokens.
