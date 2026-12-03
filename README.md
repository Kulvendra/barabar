# Barabar

Split group expenses in rupees and settle up in the fewest payments. Live at https://barabar.web.app

Everyone signs in, with Google or (once switched on, see below) a one-time code sent to their phone.
Only members can read or change a group's expenses, payments and history. People get into a group by:

- **the group link**: a signed-in person who opens it can join while the group's
  "Let new people join with the link" switch is on;
- **being added**: an admin types someone's email address (when creating the group, or later from
  Invite), the app shows at once whether that person is on Barabar, and adds them directly;
- **a personal invitation**: for someone not on Barabar yet. Their name is reserved in the group and
  the invitation is sent from the member's own SMS, email or WhatsApp app. When that person signs in
  with the invited email or number they see the invitation and can join, even if the link is off.

Barabar has no server of its own, so it never sends a text or an email itself.

## Roles

Whoever creates a group is its **admin**, and admins can make other members admins (the shield
button in Group settings). A group always has at least one admin.

**Super user.** One account, identified by the SHA-256 hash of its verified email (`SUPER_KEY` in `public/js/store.js`, `isSuper()` in `firestore.rules`; both must hold the same hash). In every group it belongs to it has an admin's powers. In a group's IDs tab it can upload an ID on behalf of anyone: for a member with an account the file goes to that person's profile (marked "Uploaded for you by ...", and they can replace or remove it) and is shared with the group; for a name with no account it is kept only in that group. It has no access to groups it is not in.

| | Admin | Member |
|---|---|---|
| Add expenses and payments | yes | yes |
| Change or delete an entry | anyone's | only their own |
| Rename the group, add / invite / remove people, switch the link, "Simplify" | yes | no |
| Make or unmake admins | yes | no |
| Delete the group (with all entries and history, for everyone) | yes | no |
| Leave the group | yes, unless they are the only admin | yes |

Every entry records the account that added it (`createdBy`), which can never be changed.
All of this is enforced in `firestore.rules`, not only by hiding buttons. Groups from before
roles existed have no admin list: their creator is the admin, or failing that the first account
that joined, and the list is written down the first time that person opens the group.
Entries from before roles existed have no `createdBy`, so only an admin can change them.

The category of a new expense is guessed from its description as it is typed
(`js/categorize.js`, a keyword list with tests) until the person picks one by hand.

## Layout

- `public/` — the whole app (static files, no build step)
  - `js/money.js` — all money maths (splits, balances, settle-up plan). Pure functions, covered by tests.
  - `js/categorize.js` — guesses an expense's category from its description. Pure, covered by tests.
  - `js/store.js` — the only file that talks to Firebase (sign-in and Firestore)
  - `js/app.js` — screens, dialogs, routing
  - `js/ui.js` — icons, avatars, form fields, dialogs, snackbars
  - `js/ids.js` — ID documents: profile section, IDs tab, hotel links, the page a hotel sees
  - `js/export.js` — Excel export (loads `vendor/exceljs.min.js` on demand)
  - `css/app.css` — Material 3 design system (colour roles, components, screens), light and dark
  - `fonts/material-symbols-rounded-5.woff2` — icon font holding only the icons the app uses
  - `sw.js` — service worker so the app opens offline. It must never answer `/__/` paths
    (Firebase's sign-in helper pages live there).
- `firestore.rules` — database rules
- `firebase.json` — hosting headers, Google sign-in provider, emulator ports
- `test/` — `npm test`

## Commands

    npm test          # money maths and category tests
    npm run serve     # local emulators: app at http://localhost:5055/?emu (never touches live data);
                      # add &phone to try the dormant phone features
    npm run deploy    # tests, stamps a new version, then deploys hosting + rules + sign-in settings.
                      # Always deploy this way: the version stamp is what tells open tabs to reload.

The scripts run the Firebase CLI as `volta run --node 20 npx firebase-tools@15.37.0`, because the
globally installed CLI is pinned to Node 14 and is too old to configure sign-in.

Opening the local app with `?emu` connects it to the emulators and exposes
`window.__barabarTestSignIn({ sub, email, name })` for signing in without Google.
This only works on localhost.

## ID documents for hotel check-ins

People can keep one ID document (PDF, JPG or PNG, up to 5 MB) on their profile. It is private
until they share it with a group; that puts a copy where that group's admins can read it. The
IDs tab of a group shows who has shared. Admins can open, download or share the documents, and
can make a **hotel link**: an address with 32 random characters that anyone can open without
signing in, holding its own copies of the chosen documents. A link lasts 6 hours to 7 days
(the rules cap it at 8 days), can be switched off sooner, and can never be listed or extended.

A person can take their ID back from a group at any time; that also deletes it from every hotel
link made from it. Leaving a group, being removed, or deleting the group does the same.

Files are stored in Firestore itself, in pieces of 700 KB (`js/store.js`, "ID documents"),
because Cloud Storage for Firebase needs the paid plan. Code for the screens is in `js/ids.js`.

## Email-only for now; phone features are dormant

The live app is email-only: people sign in with Google and are found or invited by email address.
Typing a mobile number in the invite box explains this and points to sharing the link instead.

Everything for mobile numbers is built and tested but switched off: sign-in with a one-time SMS
code, and finding or inviting people by number. Firebase only sends the text messages for projects
on its paid Blaze plan. One switch turns all of it on:

1. Firebase console: upgrade the project to Blaze (needs a card).
2. Authentication, Sign-in method: enable Phone.
3. In `public/js/store.js` set `LIVE_PHONE_LOGIN` to `true`, then `npm run deploy`.

## Adding an icon

Icons are Material Symbols (Rounded). The font file is a subset, so a new icon needs a new download:
add the symbol name to the `icon_names` list (alphabetical) in this URL, fetch the CSS with a
browser user agent, and save the `.woff2` it points to under a new file name in `public/fonts/` (the old name is cached for a year). Then update that name in `css/app.css`, `index.html` and `sw.js`.

    https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@24,400,0..1,0&icon_names=...&display=block

Then map a short name to it in `ICONS` in `js/ui.js`.

## Firebase project

Barabar runs in the Firebase project with ID `number-collector-4aa415` (display name "Barabar"),
as the hosting site `barabar`. The ID comes from the Number Collector app the project used to hold;
that app was removed on 2026-11-30. The old code is still in `~/Sites/quick-number-collector` but
must not be deployed.

Sign-in uses `barabar.web.app` as its auth domain, so Google shows "continue to barabar.web.app".
The project is on the free plan with no billing account.

## Data model

    groups/{groupId}                 name, members{ id: {name, order, uid?, photo?, invite?} }, uids[], admins[], invited[], open, simplify
    groups/{groupId}/records/{id}    expenses and payments; amounts are whole paise
    groups/{groupId}/activity/{id}   append-only history; each entry carries the account that made it

    directory/{hash}                 uid, name, photo of the person who signs in with that email or number
    ids/{uid}                        a person's own ID document (details); pieces in ids/{uid}/chunks
    groups/{groupId}/ids/{uid}       the copy they shared with that group; pieces in .../chunks
    groups/{groupId}/hotelLinks/{t}  the admins' list of hotel links
    shares/{token}                   a hotel link, readable without sign-in until it expires; pieces in .../chunks
    people/{uid}                     name, photo, search[]: hashed first letters of the name and email, for suggestions as you type

Email addresses and phone numbers are never stored. Wherever one is needed (`directory` keys,
`invited`, a member's `invite`) the app stores a SHA-256 hash of `email:<lower-case address>` or
`tel:<+91… number>`, and `firestore.rules` computes the same hash from the signed-in account.

`uids` lists the accounts with access. A member entry without a `uid` is someone added by
name who has not joined yet; they take the entry over when they join. Groups created before
sign-in existed have no `uids`; the first person to open one with its link claims it.
