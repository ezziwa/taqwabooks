MASJID TAQWA KIGANDA — DIGITAL CASHBOOK (v2)

WHAT IS NEW IN V2
- Income is now organised in five streams, all under the Income tab: Prayers & Juma, Awqaf rent, Idd, Special seminars and Sponsorships.
- JUMA: every Friday the Dhuhr box in the Daily register becomes "Juma" automatically (no extra field, existing data is untouched). Reports show Juma separately with the number of Fridays and the average per Juma. The app counts the real calendar, so a month with five Fridays shows five.
- AWQAF RENT: rent is tracked per property per month (expected, received, outstanding, arrears). Part payments are supported. Properties are managed in Settings: add, rename, change rent, set an end month, delete (only if no payments exist). A rent change applies from the month you choose, so old months keep their old amount. Default setup: Kiganda Rental 1-3 and Kawempe Rental at UGX 150,000 per month each.
- IDD: records for Idd Al-Fitr and Idd Al-Adha with a yearly checklist. Enter the actual date, because Idd follows the moon.
- SEMINARS and SPONSORSHIPS: any number of records with name, date, amount and note.
- AWQAF FUND: every expense now has a "Paid from" choice, General funds or Awqaf fund. Awqaf spending also gets a purpose: Public welfare, Education, Healthcare or Other. Awqaf fund balance = all Awqaf rent received - all Awqaf-funded expenses. It is shown on the Awqaf page (with spending by purpose), on the Overview, in Reports, in the printed statement and in the CSV ("Of which Awqaf fund"). The app warns before saving Awqaf spending that is more than the fund balance. Existing expenses stay under General funds. Cash in hand is unchanged: it is still one total.
- Settings page: Awqaf properties, PIN, backup and restore.
- Cash in hand now = opening balance + ALL income (prayers, Awqaf, Idd, seminars, sponsorships) - expenses.
- Reports, CSV and the printed statement include "Income by source".
- Speed: data is loaded into memory once, only the open screen is drawn, long lists load 30 at a time, heavy visual effects are removed on phones, the app opens instantly from cache even on poor data, and the Android back button moves between screens.
- Backups are version 4 and include Awqaf and special collections. Older backups still restore.


WHAT IS INCLUDED
- Five prayer collection fields with the correct names: Fajr, Dhuhr, Asr, Maghib and Isha.
- Existing records using the older prayer labels are migrated automatically when the app opens.
- Daily totals (Dhuhr is labelled Juma on Fridays), expenses with mandatory descriptions, and full add/edit/delete operations.
- Several expenses can be recorded on the same date. In the expense form, use "Save & add another" to keep the date and add the next payment quickly.
- Opening cash balance and a running cash-in-hand balance: opening balance + all collections − all expenses.
- Reports show opening cash, movement for the period and cash in hand at period end. Each daily report row also shows running cash.
- Daily, weekly, monthly, yearly and custom-range reports.
- CSV export and printable statements (choose Save as PDF in the browser print dialog).
- PDF file naming: when you use Print / Save PDF on the Reports page, the app temporarily sets the document title to a name such as "Masjid Taqwa Kiganda Collections as at 14 Dec 2026". Chrome, Edge and most browsers then suggest that name for the saved PDF. The "as at" date is the end date of the report period, or today's date when the period ends in the future. If a browser ignores the page title in its print dialog, type the suggested name shown on the Reports page.
- PIN app lock. The PIN is stored as a salted hash in this browser's IndexedDB.
- Seven-day backup reminder shown when the app is opened.
- JSON backup and restore, including collection records, expenses, opening balance, audit history and month closures. Backups made with the old Kasokoso app name are still accepted.
- Monthly closing and reopening. Reopening requires the cashbook PIN.
- Audit history for additions, edits, deletions, opening balance changes, imports and month closing actions.
- Mobile-friendly record cards, larger touch targets and self-hosted typefaces. Fonts are stored in assets/fonts so the interface works offline.
- IndexedDB local persistence and service-worker offline caching.

INSTALL / RUN
1. Extract this folder, keeping the assets/fonts folder with the other files.
2. Upload the contents (including icon-192.png, icon-512.png and icon-maskable-512.png) to a website served over HTTPS, or run on localhost using a local development server (for example VS Code Live Server).
3. Open the site in a recent Android Chrome, Firefox or desktop browser.
4. On first launch, set a 4–8 digit PIN.
5. In Android Chrome, use the browser menu and choose Install app / Add to Home screen.
6. Open the app once while online so its files are cached. It can then be used offline.

IMPORTANT DATA AND SECURITY NOTES
- IndexedDB stores the records in the browser profile on this device. It is persistent across normal browser closures, but it is not cloud-synchronised.
- Browser/site data clearing, browser profile loss, device failure or uninstalling browser data may remove records. Make regular JSON backups and copy them to a separate safe location (for example a USB drive or trusted cloud storage).
- The backup reminder appears when the app is opened after seven days; browsers do not reliably run a fully offline app in the background, so this is not a guaranteed alarm or push notification.
- The PIN is a local access barrier, not full-disk or database encryption. Someone with technical access to the unlocked device/browser profile may still inspect local browser data. Use the phone's own screen lock as well.
- Keep the PIN safe. The app does not provide a remote PIN reset service. A backup is essential before device/browser changes.
- PDF output uses the browser's print dialog. Choose "Save as PDF" on Android or desktop.
- Monthly closing prevents normal app edits/deletions for records dated in that month. Reopening requires the PIN. This is an application-level safeguard, not a tamper-proof audit system.


CLOUDFLARE R2 CLOUD SNAPSHOTS

The included Cloudflare Worker serves the static app and provides the /api/backups endpoints.
It can be deployed only by an authorised administrator; this implementation does not provision or deploy Cloudflare resources.

1. Install Node.js and run: npm install
2. In Cloudflare, create an R2 bucket named masjid-taqwa-cashbook-backups.
3. Edit wrangler.toml if you need a different worker name or bucket name. The bucket binding is BACKUPS.
4. Generate a long random backup secret (at least 32 characters) with a password manager or: openssl rand -base64 48
5. Set it in Cloudflare as secret BACKUP_UPLOAD_SECRET, never in source files:
   npx wrangler secret put BACKUP_UPLOAD_SECRET
6. Deploy with: npx wrangler deploy
7. Open the deployed app, go to Settings, then Cloud snapshots > Connection and enter the secret exactly once. It is saved locally in this browser profile.
8. Configure the Worker route/domain used to serve the app. The Worker serves the static files and API from the same origin.

BACKUP SECURITY
- Every cloud upload prompts for a passphrase before the snapshot is created.
- The app derives a 256-bit AES-GCM key with PBKDF2-SHA256 and 600,000 iterations.
- The random 128-bit salt and 96-bit IV are stored in the envelope; the passphrase and derived key are never stored or sent.
- AES-GCM authenticated encryption detects wrong passphrases and ciphertext changes.
- R2 and the Worker receive only ciphertext and envelope metadata. They never receive plaintext records or the passphrase.
- Every restore prompts for the passphrase and then asks for explicit confirmation before replacing IndexedDB data.
- The passphrase cannot be reset or recovered. Store it in a separate trusted password manager or printed recovery record.
- The Worker requires a long random Bearer secret for upload, listing and download. Rotate it in Cloudflare and re-enter it in app Settings after a rotation.
- The API rejects oversized or malformed envelopes and retains only the newest 30 snapshots.
- Do not share the Worker secret or passphrase. They have different purposes: the secret authorises network access; the passphrase protects the backup data.
- Cloud snapshots do not replace the downloadable JSON backup. Both remain available.

DAILY BACKUPS
- Once the Worker secret is saved, opening the app online once every 24 hours prompts for a daily cloud snapshot.
- Declining marks the prompt as handled and skips upload for that day.
- Upload then prompts for the passphrase and returns to the normal app.
- Browsers do not guarantee background or offline alarms.

NEW-PHONE RESTORE
1. Install the app and set the local PIN.
2. Configure Cloud snapshots > Connection with the Worker secret.
3. Tap Cloud restore, choose a snapshot and enter the original backup passphrase.
4. Review the record counts and explicitly confirm replacement.
5. Keep the existing downloadable JSON backup/restore available if R2 is unavailable.

ACCOUNTING
- Daily prayer collections = Fajr + Dhuhr (Juma on Fridays) + Asr + Maghib + Isha.
- Cash in hand = opening balance + all income streams − all expenses.
- Opening balance is the cash already in hand before the first record in this cashbook. Set it from the Overview page (Set / Edit opening balance) or from the cash bridge on Reports.
- For a report period, opening cash = opening balance + collections before the period − expenses before the period. Cash in hand at period end = opening cash + collections in the period − expenses in the period.
- Expenses are separate records, so multiple expenses can be recorded on one date.
