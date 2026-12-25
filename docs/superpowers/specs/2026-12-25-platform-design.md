# Platform: accounts, projects, files, usage, self-hosting

Status: approved by the owner on 25 December 2026 ("continue working on the app until finished"). The delivery check
comes first.

## Intent

Turn the viewer into a product that companies can sign up for and that can run on any machine, a laptop
or a cloud server, with one command. Today it opens models very well but keeps nothing for a team: no
company, no shared files, no limits, no public page. The Chantier page has accounts, but on a separate
cloud service (Supabase).

Owner's decisions so far:

- PostgreSQL is the database.
- Infrastructure must be simple, free, and easy to host locally or in the cloud.
- Everything starts with `docker compose up`: app, landing page, API, database, S3-compatible storage,
  reverse proxy, persistent volumes, settings by environment.

## Goals

0. A delivery check that works without any server: what is missing or lost between a Revit file and its IFC export.
1. One account for the three pages (Maquette, Étude de site, Chantier).
2. Companies, teams, projects, roles; files kept by company, project and version.
3. AI tokens, storage and activity visible per user, project and company, with limits that hold.
4. An interface that shows each person what their job needs, from one set of components.
5. A French public page that search engines can read.
6. A complete installation from one command, with nothing to fill in for a local try.

## Non-goals

Payment and invoices. Single sign-on. An ISO 19650 approval workflow. Kubernetes. Converting files on the
server. An English interface. Moving the existing Supabase data (possible later, as its own task).

## Anti-goals

- A file leaves the computer without a click that says so. Opening stays local, always.
- A second login next to the first.
- The current public site changes or breaks. It keeps using Supabase until the owner decides.
- A hidden button standing in for a permission: the server checks every right itself.

## Constraints

- The interface has no framework: plain DOM with the `h()` helper. No framework is added.
- The viewer's bundle must not grow because of accounts: account code loads on demand.
- IfcOpenShell's browser build contains GPL parts, and this project deliberately does not distribute it.
  The Docker images must not contain it. The browser keeps fetching it from its official site, so a
  self-hosted server needs internet access for IFC files; Revit, GLB and USD do not.
- `LICENSE` forbids others from running the software. Self-hosting by customers needs the owner's
  written permission; this work does not change the licence.
- The repository is public: no secret and no customer data in it.

## Approaches

| | A. Small API of our own | B. Self-hosted Supabase | C. Keep Supabase cloud, add an API beside it |
| --- | --- | --- | --- |
| What runs | 4 services | about 12 | 2, plus an outside service |
| Reuses the Chantier rules | Yes, the same SQL | Yes | Yes |
| Simple to host anywhere | Yes | No | No: accounts live elsewhere |
| Cost | We write sign-in ourselves | Little code, heavy to operate | Two systems to keep in step |

**Chosen: A.** It is the only one that meets "simple, free, easy to host". Its weak point is writing sign-in
ourselves; the section on security sets the rules for it.

Checked before writing this: the existing migration and its access rules run unchanged on plain
PostgreSQL 18, with a file of about 15 lines that supplies what Supabase normally provides (`auth.users`,
`auth.uid()`, the roles, the `storage` tables). All permission checks of `supabase/tests/policies.sql`
pass. Its last part, account deletion, fails, and shows a real defect: see "Defect found".

**Storage: SeaweedFS**, not MinIO, whose repository was archived in 2026 and gets no more fixes. SeaweedFS is
Apache 2.0 and maintained. Tested here: signed upload and download, partial reads, multipart upload, and
refusal of an unsigned request or a wrong size. The app speaks plain S3, so any other S3 service works by
changing settings.

## What runs

```
            browser
               │  one address, HTTPS
        ┌──────┴───────┐
        │    Caddy     │  /          landing page
        │              │  /app/      the three pages
        └──┬────────┬──┘  /api/      → API
           │        │     /<bucket>/ → storage, signed links only
       ┌───┴──┐  ┌──┴────────┐
       │ API  │──│ SeaweedFS │
       └───┬──┘  └───────────┘
       ┌───┴────────┐
       │ PostgreSQL │
       └────────────┘
```

- Only Caddy is reachable from outside. A volume each for the database, the storage and the certificates.
- A one-time `init` step creates the passwords on first start and keeps them in a volume, so
  `docker compose up` works with no settings file. The API log then shows a one-time link to create the
  first administrator: on a public server, a stranger cannot take the instance first.
- `.env` is optional: `DOMAIN` (turns on HTTPS), SMTP, AI provider, default limits, external database,
  external S3.
- In the cloud: the same file on any virtual machine; or a managed PostgreSQL and S3, with the two local
  services switched off. The API keeps nothing in memory that matters, so several copies can run.
- Migrations run when the API starts, one instance at a time.
- One command backs up the database and the files to a folder; one restores them. Both are tested.

## Accounts, companies, projects

**Sign-in.** E-mail and password, with a session cookie. Anyone can ask for an account from the landing page. With
SMTP set, a link sent to the address opens the account. Without SMTP, the instance administrator approves the request
from a list and passes on a link. The password is only ever chosen from that link, never when asking: otherwise the
first person to type an address would choose its password. `REGISTRATION=invite` closes registration. An invitation
sent by e-mail proves the address; a link the inviter could read does not, so a new account then waits for approval,
and the page does not say whether the address already has one. A password can be reset by e-mail, or by an
administrator's one-time link.

**Company roles**

| | Owner | Administrator | Member |
| --- | --- | --- | --- |
| Company settings, modules, limits within the instance's maximum | ✓ | ✓ | |
| Invite and remove people, manage teams, create profiles and give one to each person | ✓ | ✓ | |
| Administrator of every project of the company | ✓ | ✓ | |
| Create a project | ✓ | ✓ | ✓ (can be turned off) |
| See the usage of the whole company | ✓ | ✓ | own only |
| Name owners, delete the company | ✓ | | |

**Project roles** stay those of Chantier: administrator, editor, guest. A person can have a role directly or
through a team; the highest applies. Guests can be outside the company. They keep today's rule for
observations (only those assigned to them or their company) and can open the project's files, not add or
remove them.

**Instance administrator**: whoever runs the server. Creates companies, sets their maximum limits, suspends
an account. Does not see project content.

## Files

- **Opening stays local.** A new action, "Enregistrer dans un projet", uploads. A saved file has a visible
  mark, and the first save says in one sentence that the file will be stored on this server.
- Saving a file with the same name in a project adds a version; earlier versions stay readable.
- The model's saved changes (properties, views, observations) are stored beside the version they belong to.
- Upload goes straight from the browser to the storage with a signed link, in parts for large files, with
  progress, retry and cancel. The API checks the role and the space first, then checks the stored size.
- Each download link lasts 10 minutes and is made after checking the person's rights again.
- Deleting puts a file in a bin for 30 days. Space is freed when the bin is emptied.
- Defaults: 2 GB per file, 5 GB per company. File types: those the app opens, plus PDF, images, DWG, DXF,
  BCF, IDS, XLSX, CSV and ZIP. Files are always served as downloads, never shown as pages.
- Storage path: company / project / file / version, by identifier. Names live in the database only.

## Usage and limits

- **AI.** The API takes over the relay's role, reusing its code: any OpenAI-compatible service, including a
  model on the local network when the server's operator allows its address. Every call records user,
  project, company, model, and tokens in and out. A call whose tokens the provider does not report counts
  as an estimate and is shown as one. AI is off for a company until its administrator turns it on. Common
  commands still work without AI and use no tokens.
- **Limits.** 500,000 tokens a month and 5 GB per company; optional lower limits per project and per user.
  A warning at 80 %, a clear refusal at 100 %. Calls in progress are reserved, so ten at once cannot pass
  the limit. A person using their own API key does not use the company's tokens.
- **Activity.** Sign-ins, files (saved, opened, downloaded, deleted), members, roles, settings. Added to,
  never edited; kept 12 months by default; export as CSV.
- **Screen "Entreprise"**: people, teams, projects, usage, modules, activity.

## Modules and profiles

Every tool of the rail belongs to a module. Three levels, from widest to narrowest:

1. The **company** decides which modules exist for its people.
2. The **project** can hide more.
3. The **profile** the company gives to a person puts each module in one of three states: "Dans la barre" (shown at
   once), "Disponible" (under "Plus d'outils", where the person can pin it) or "Fermé" (does not exist for them).

A company's owner or administrator creates the profiles and gives at most one to each person, also on an invitation.
The person sees theirs in "Mon compte" and cannot change it. A profile only narrows: what the company or the project
closes stays closed. No profile means everything the company allows, the normal case for owners and administrators.
It never affects the company screens, so nobody can lock a company out. A guest of a project, and a personal space,
have none. A module added by an update is closed in existing profiles until an administrator opens it. A profile that
someone holds cannot be deleted. Without an account, everything is shown.

A new company starts with these profiles, and changes them as it likes. Everything they do not show is "Disponible".

| Profile | Shown at first, beyond opening, selecting, measuring and cutting |
| --- | --- |
| BIM manager, coordinateur | Everything |
| Architecte | Views, colours, comparison, PDF and DXF, site study |
| Ingénieur (structure, fluides) | Several models, clashes, BCF, comparison, quantities |
| Conducteur de travaux | Observations, photos, plans, planning |
| Économiste | Quantities, Excel export, grouping, missing data |
| Maître d'ouvrage | Views, delivery check, documents, observations |
| Exploitant | Search, properties, documents, Excel export |

Company type (architecture firm, engineering firm, contractor, trade, owner, industry) pre-fills the modules
when the company is created. These presets are a choice: they are data in
one file and easy to correct. Which tools a person opens is not recorded.

Modules that involve the server (AI, storage, Chantier) are also refused by the server when off, whether the company,
the project or the person's profile closes them.

## Design system

The direction written here first (Barlow, blueprint blue, title-block status line) was replaced after the owner's review: see `docs/design.md`.

- Tokens for colour, type (6 sizes instead of 16), spacing (4 px grid), radius (3 instead of 13), heights.
- One set of components used by the three pages, the account screens and the landing page: button, field,
  select, checkbox, table, tabs, menu, dialog, message, badge, empty state, progress, header.
- A page that shows every component in both themes, for whoever works on the interface next.
- Problems found on the running app, to fix here: the header is cut off on a phone; the three pages have
  three different headers; the phone's view bar is clipped; storeys are listed R+1, R+2, RDC instead of
  bottom to top; field borders are too faint (contrast 1.4, where 3 is the accessibility minimum); links
  use the browser's default blue on the Chantier page; an English licence line in a French interface.

## Three additions

- **Delivery check** (built first). Open a Revit file and
  its IFC export: for each required value, the app says whether it is missing in Revit or present there and absent
  from the IFC, lists the elements concerned, and makes a report for the person who should fix it. It states what was
  observed, not a cause it cannot prove. With one file only, it checks that file, and says how many shapes are exact,
  rebuilt or approximate. The app already reads both formats, pairs elements by IFC identifier and checks required
  properties; the new parts are matching Revit's property names to the IFC ones, and a data-only IFC reader (no shapes,
  no GPL component) so that files over the 100 MB conversion limit can be checked too. It also checks elements absent
  from the export, duplicated identifiers, generic classes (IfcBuildingElementProxy), storeys, position on Earth and
  classification. The report is dated, names the files with their size and SHA-256, the app version and what could not
  be verified, and carries screenshots.
- **Excel export of quantities**, grouped by storey and type, with real numbers and units.
- **Model version on each issue.** Observations and BCF exports record the file and version they were made on.

## Landing page

Static French HTML, readable without JavaScript, at `/`. Main line: the delivery check, know what is missing from a
model before sending it. Second line, and the page's main search terms: open a Revit or IFC file in the browser,
without Revit and without sending the file. Then: what it does, for whom (by profile), how files are handled,
usage control, questions, "Ouvrir une maquette" (no account) and "Créer un compte". Title, description,
social preview, structured data, sitemap and robots file, with the address taken from `DOMAIN`.

Claims stay checkable: never "the only one", no certification, no customer logos or figures we do not have. The
current notice that files are sent to no server becomes: opening is local; saving to a project stores the file.

## Security rules

- Access rules live in PostgreSQL (row-level security), as today, and are extended to the new tables. The API
  acts as the signed-in person, so a mistake in the API does not open another company's data.
- Passwords hashed with a slow algorithm from Node's own library; sessions stored hashed and revocable; cookie
  not readable by scripts; requests from other sites refused; sign-in attempts limited.
- Signed links are short, for one object only. Names, paths and types sent by the browser are never trusted.
- Secrets never reach the browser, the logs or the repository.
- An outside review by a separate reviewer before the work is called done.

## Defect found

When someone deletes their account, the date-stamping trigger puts back their identifier on their organisation, so
the row points to an account that no longer exists. No name or e-mail remains. A small migration fixes the
trigger and cleans such rows; it applies to the Supabase site too, when the owner chooses to run it.

## Decisions taken while planning

- **Public site.** Improvements that need no server (delivery check, design system, interface fixes, Excel export) go to
  the public site too. Accounts and storage stay behind a build setting that is off there. Nothing goes to `main`, which
  publishes the site, without the owner's go-ahead.
- **Delivery check.** The list of required values comes from an IDS file, a typed list or a short starter list to edit. An
  unknown name correspondence is reported as unknown, never as missing. On the Revit side the wording is "absent or
  empty", because the reader cannot tell them apart.
- **Companies.** A person can create one company. More need the server's administrator, so limits cannot be bypassed.
  A personal space has 1 GB and no AI.
- **Approval without e-mail.** The administrator vouches for the address, and sees what access is already waiting for it.
- **Leaving.** Projects and files belong to the company and stay. Activity keeps the action; the name becomes "Compte
  supprimé".
- **Saved changes.** One shared set per version, written by editors, refused if someone saved in between. Observations are
  never in it: they live in the database with their own access rules.
- **AI.** The open project decides which company pays; without a project, the company chosen in the account. Visitors and
  project guests from outside have none. "Off" for a company also closes personal keys while working in it.
- **Addresses.** `localhost` and a public domain work out of the box. An office network needs a certificate: the server's
  own (`DOMAIN` plus `HTTPS=interne`) or the company's. Over plain HTTP, browsers block functions the app needs.
- **Landing page.** Indexable when `DOMAIN` is set; `INDEXATION=non` turns it off. The publisher's legal identity comes from
  settings and is never invented.

## Order of work

Each stage ends with something that runs and can be tried.

1. **Delivery check**, usable on the current site without a server.
2. **Design system**: tokens, components, one header, the interface fixes, modules and profiles.
3. **Server**: PostgreSQL, sign-in, companies, teams, projects, activity; the defect; then files, versions, bin, usage
   limits, AI relay.
4. **Screens**: account, "Enregistrer dans un projet", the Entreprise screen, Chantier on the new server, Excel export,
   model version on each issue.
5. **Landing page, compose file, backup, installation guide, security review.**

## How we know it works

- The existing tests still pass, and the public site's build is unchanged in behaviour.
- `policies.sql` passes in full, extended to the new tables: each role, and two companies that must not see each other.
- API tests against real PostgreSQL and SeaweedFS, including limits under simultaneous calls.
- A clean machine: `docker compose up`, create the administrator, a company, a project, save and reopen a
  model, invite a guest, reach a limit, stop and start, back up and restore. Played by a script in a real browser.
- Contrast and keyboard checked on every new screen, on a phone and on a computer.

## Left to the builder

Library choices for the API (few, and free), table and route names, the exact layout of the new screens
within the design system, image sizes, and how work is split inside a stage.
