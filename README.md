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
