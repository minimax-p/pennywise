# Pennywise

A personal finance tracker for one person, meant to run on your own server. Every account and every dollar in one place: balances checked against your bank, statements imported and verified day by day, Apple Pay purchases logged from your iPhone, and a phone-first design.

Built with Next.js 14 (App Router), Prisma with PostgreSQL, TanStack Query, shadcn/ui and Recharts.

## Features

- **Home:** your *spending money* (cash and checking minus what your cards owe), savings and CDs, what friends owe you, net worth, what needs attention, how this month's spending compares with last month, where it went, and recent activity. Balances are always as of today.
- **Accounts:** checking, savings, CDs (with rate and maturity date), credit cards, cash, and wallets like Venmo. Each account has a page with a running balance after every line, like your bank's app.
- **Balance checks:** type in what your bank shows, or import a statement that includes balances, and Pennywise tells you whether the transactions add up. An account's balance is its latest check plus the transactions after it, so importing older statements never shifts it, and a stretch that doesn't add up is pointed out to the day.
- **Transfers:** money moved between your own accounts, such as paying the credit card from checking or moving money to savings. Transfers are not counted as income or spending, so a card purchase isn't counted a second time when you pay the bill.
- **Statement import:** upload a CSV, QFX, OFX or QBO file downloaded from your bank and review a preview before anything is saved.
  - Statement balances (Chase's Balance column, the balance in QFX files) are saved as balance checks and verified after the import.
  - Zelle payments to or from your own name become transfers between your accounts.
  - Lines you have already imported are skipped.
  - Purchases you logged by hand or through Apple Pay are matched and updated with the bank's final amount, including tips.
  - Transfers are recognized from both accounts' statements.
  - Categories are suggested from what you picked before for the same merchant.
- **Logging in a few taps:** the + button opens a number pad (type 8640 for $86.40). Pick a place you've been and Pennywise fills in how you paid and the category from last time. **Split** divides a payment between categories and people, **Paid back** settles what someone owes you, and **Later** leaves it for the Sort page.
- **People:** Zelle and Venmo payments are linked to the person on the line, with their notes in view. Splitting a bill adds up what each person owes you; when they pay you back it settles, without counting as income.
- **What each payment to a friend was for:** a person's Sort card lists every payment with its note and its own category, so the pho, the Uber and the concert ticket you paid Sang back for each go where they belong. Type the note you wrote if the bank left it out, or file the ones you don't remember as 🤝 **Friends**. With an AI model you choose (any OpenAI-compatible service, one running on your own computer, or Claude), the notes are read and filed for you, and screenshots of your Zelle or Venmo history put back the notes bank statements leave out.
- **Cash:** a Cash account works like any other. ATM withdrawals and cash deposits on your bank statement move money in and out of it, ATM and overdraft fees are filed as Fees & interest, and when you count your wallet, a shortfall can be counted as cash you spent without logging.
- **iPhone shortcuts:** an automation logs each Apple Pay purchase the moment you pay, and **Log a purchase** asks four quick questions (how much, where, paid with, category) for card swipes and cash, from the Action button, Back Tap or Siri.
- **Sort, one card at a time:** every transaction Pennywise isn't sure about waits here, one card per merchant or person, so one swipe files all three Walmart runs. Swipe right to keep the suggestion, left for later, or tap a category; Undo takes it back. Zelle cards list each payment with its note and a category of its own, with a **paid me back** button for what someone owes you, and ATM or card-payment lines that were filed as spending offer to become a move. On a computer: → keep, ← later, 1–4 pick, Z undo, E edit. An **Auto-sorted** tab shows what Pennywise filed by itself, to spot-check.
- **Rules:** **Always file Walmart like this** on a Sort card makes a rule, and Walmart never waits on Sort again. Rules can also match text in the description or a person (Zelle to your landlord is Rent), and rename what they match. They're applied before anything else and never leave your server. Edit them on Manage.
- **Readable names:** "WAL-MART #2131    MIDDLETOWN NY" shows as Walmart and "SQ *BLUE BOTTLE COFFEE 0412" as Blue Bottle Coffee. Rename any line; the bank's text is kept and shown under it.
- **AI sorting with Jev (optional):** with a TypeSafe AI key, Jev picks categories for merchants you haven't sorted before. Confident answers are filed automatically and unsure ones go to the Sort page.
- **An AI model reads your Zelle notes (optional):** point Pennywise at any OpenAI-compatible model (a hosted one, or Ollama on your own computer) or at Claude, and it reads what the note on a payment with a friend says ("pho 🍜", "uber home") and files it; notes that don't say stay on Sort with its guess.
- **Spending that means something:** moving money between your accounts isn't spending or income. A refund, or a friend paying you back, filed under the spending category it was for lowers that spending instead of counting as income.
- **Categories that fit:** about 25, in groups (Home, Food, Getting around, Life, Money), with keywords for well-known chains so Walmart, Chipotle or Sunoco are filed without asking. Rename, regroup, hide or merge any of them on Manage, and add your own.
- **Needs and wants:** every spending category is a **need**, a **keeper** (a want you keep on purpose, so life stays livable) or an **extra** (a want you'd cut first). Your history sorts itself by its categories; flip a single payment when it's different, like a lunch that was really a need.
- **Mixed purchases in one number:** a Target run that's half groceries is **Mixed**: type the needs part (or tap *Mostly needs*, *About half*, or *Last time: 70%*) and the rest counts as extras. No itemizing.
- **Someone paid for me:** a friend bought your groceries? Log it on People: it's your spending, and you owe them. When your Zelle to them comes in, Sort offers **Paid them back**, so it isn't counted twice.
- **Reports:** spending and money in by month or year, by category or by needs and wants, with a chart and a table.
- **Transactions:** every account in one list, grouped by day. Search descriptions, people, notes, categories and amounts, filter by kind, account or dates, and tap a line to edit or delete it.
- **Login:** a single password. Wrong guesses are throttled, and the session cookie is signed.
- **Made for the iPhone:** a bottom tab bar with a + button, sheets that slide up, big tap targets, and a soft dark mode that follows your phone. Add it to the home screen from Safari and it opens like an app.
- **Optional Plaid bank sync:** shown only if you configure Plaid credentials.

## Running locally

Requirements: Node.js 20+ and PostgreSQL 13+ (on a Mac: `brew install postgresql@16 && brew services start postgresql@16`).

```bash
npm install
createdb pennywise
cp .env.example .env
node scripts/hash-password.mjs      # paste the output into PENNYWISE_PASSWORD_HASH
openssl rand -base64 32             # paste into SESSION_SECRET
# DATABASE_URL in .env points at the pennywise database; change it if your setup differs
npm run db:migrate
npm run db:seed
npm run dev
```

Open http://localhost:3000 and enter your password.

## Deploying to a server

Pennywise runs on any small Ubuntu server (22.04 or newer) that has Node.js 18+, [pm2](https://pm2.keymetrics.io) and PostgreSQL 13+, behind nginx. A 1 GB VPS is plenty, because your computer does the building and the server only runs the app (about 100 MB of memory).

Everything is one command, run on your computer from this repository:

```bash
./scripts/deploy.sh
```

The first time, it asks for the server (as you'd `ssh` to it, e.g. `root@203.0.113.7`) and your SSH key, and saves them in `.env.deploy`. Then it:
1. builds the app on your computer
2. on the server, creates a PostgreSQL database and user for Pennywise with a random password, and `/opt/pennywise` with its settings in `/opt/pennywise/.env`
3. applies the database migrations through an SSH tunnel, so the database never has to be reachable from the internet
4. asks you to choose the login password, if there isn't one yet
5. starts Pennywise with pm2 on `127.0.0.1:3200`, and only switches over once the new version answers
6. sets up a daily database backup

Run the same command to put a new version live. It backs up the database first, and if the new version doesn't start, the previous one stays live.

| Command | What it does |
|---|---|
| `./scripts/deploy.sh` | Build this checkout and put it live |
| `./scripts/deploy.sh password` | Change the login password |
| `./scripts/deploy.sh rollback` | Go back to the version before |
| `./scripts/deploy.sh restart` | Restart, e.g. after editing `/opt/pennywise/.env` |
| `./scripts/deploy.sh logs` | Show the app's log |
| `./scripts/deploy.sh backup` | Back up the database and download the file into `backups/` |

### nginx and HTTPS

Point nginx at `127.0.0.1:3200` and get a certificate with certbot:

```nginx
server {
    server_name money.example.com;
    location / {
        proxy_pass http://127.0.0.1:3200;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # Clients must never set this Next.js internal header (CVE-2025-29927)
        proxy_set_header x-middleware-subrequest "";
        client_max_body_size 6m;
    }
}
```

```bash
certbot --nginx -d money.example.com
```

If pm2 isn't already set to start at boot, run `pm2 startup` once on the server (deploy.sh reminds you).

### Moving from the Docker install

Earlier versions of Pennywise ran in Docker with MariaDB in `/root/pennywise`. `./scripts/deploy.sh` finds that install and moves you off it in the same run:
1. it stops the old app, so nothing changes during the copy, and saves a last MariaDB backup in `/opt/pennywise/backups`
2. it copies every row into PostgreSQL in one transaction, reads each one back to check it arrived unchanged, and prints the balance of every account so you can compare them with what the app showed
3. your password, login sessions, time zone and other settings are carried over from the old `.env`
4. the new version starts on the same port, so nginx needs no change, and the old containers are stopped (not deleted)

If anything fails along the way, the old install is started again and the new database is emptied, so you can simply run the command again. Once you're happy, free the space the old install takes:

```bash
./scripts/deploy.sh remove-docker
```

### Backups

Every night `/opt/pennywise/backup.sh` saves the database to `/opt/pennywise/backups` and keeps two weeks of them, plus one before every update. To keep a copy on your computer:

```bash
./scripts/deploy.sh backup
```

Vultr's automatic backups or snapshots are a good second layer.

To restore a backup on the server, into an empty database:

```bash
pm2 stop pennywise
runuser -u postgres -- dropdb pennywise
runuser -u postgres -- createdb -O pennywise pennywise
gunzip -c /opt/pennywise/backups/pennywise-....sql.gz | runuser -u postgres -- psql -q pennywise
pm2 start pennywise
```

### Security notes

- Use a long password, at least 12 characters (the hash script enforces that). After 5 wrong attempts, an IP address is locked out for 15 minutes.
- Changing `SESSION_SECRET` logs out every session.
- Pennywise listens on `127.0.0.1` only; the database is reachable only from the server itself. Only root can read `/opt/pennywise/.env`.
- Apple Pay shortcut keys are stored as hashes. Revoke one on the Manage page if you lose the phone.

## Getting your transactions in

### 1. Add your accounts

On **Manage → Accounts**, add each account with the balance your bank shows today, for example:
- Chase checking (Checking, bank Chase)
- Discover it (Credit card, bank Discover, with what you owe)
- Capital One savings (Savings, bank Capital One), and each CD with its rate and maturity date
- Cash (Cash) for the bills in your wallet, and Venmo (Venmo, PayPal or Cash App, bank Venmo)

Filling in the **bank** name helps the importer recognize transfers, such as "DISCOVER E-PAYMENT" on your Chase statement. For cards you use with Apple Pay, enter the **Apple Wallet card name** exactly as Wallet shows it.

Also fill in **Your name at the bank** on the Manage page, as it appears on Zelle lines ("Zelle payment to YOUR NAME"). Zelle payments to and from yourself are then imported as transfers between your accounts instead of spending and income, and so are card lines that move money between your bank and your own Venmo.

### 2. Import statements

Download a statement and upload it on **Import**. For Chase checking, the CSV is the better choice: it includes the balance after every line, so Pennywise checks every day of the statement. Elsewhere QFX works best, because every line has an id, so re-importing overlapping date ranges never creates duplicates.

| Bank | Where | Format |
|---|---|---|
| Chase | Account → Download account activity | QFX or CSV |
| Discover | Activity → Download | QFX or CSV |
| Capital One 360 | Account → Download Transactions | QFX or CSV |
| Venmo | venmo.com → Statements → Download CSV | CSV |

Venmo payments funded straight from a bank card are left out, because they already appear on that card's statement as "VENMO PAYMENT". Payments from your Venmo balance are imported. If the importer misreads a CSV (for example card purchases shown as income), use **Change columns** in the preview. Your choice is remembered for that account.

After an import, Pennywise tells you whether the transactions add up to the statement's balances. If they don't, the account page shows the days where they stop adding up.

### 3. Log purchases from your iPhone

On **Manage → iPhone shortcuts**:
- **Set up Apple Pay** creates a key and walks you through a Shortcuts automation that sends the amount, merchant and card of each Apple Pay purchase to Pennywise.
- **Set up Log a purchase** walks you through a shortcut for everything Apple Pay doesn't see: the physical card at Walmart, cash at the farmers market. It asks how much, where, how you paid and the category, with your most used answers first, and tells you your spending money afterwards. Put it on the Action button or Back Tap so it's one press away.

Importing statements fills in the rest, and matches the purchases already logged instead of duplicating them. If the bank's amount is higher because of a tip, a split keeps the other people's shares and the tip goes to yours.

### Splits and people

Covered dinner for friends? In the + sheet, pick **Split**, give your share a category and add each person's share (or **Split evenly with…**). Only your share counts as spending; the rest shows up as **Owed to you** on Home and on the **People** page. When someone pays you back, log it (or edit their imported Zelle) as **Paid back**: it settles their share and isn't income.

Someone paid for you, like a friend who bought your groceries? On **People**, tap **Someone paid for me** (or open the person and tap **… paid for me**), and type how much and what it was for. It counts as your spending, though it didn't come out of your accounts, and shows as money you owe them. When you pay them back by Zelle or Venmo, their Sort card offers **Paid them back** (or ↩️ on the line), which settles it without counting the money twice. Never more than you owe: a payment past that stays to sort.

People are created from Zelle and Venmo lines as you import. On the People page you can rename them and merge two spellings of the same person.

### 4. Check your balances now and then

On an account's page, tap **Check balance** and type what your bank shows. On the Cash account it's **Count cash**: if there's less than Pennywise expected, you can count the difference as cash you spent without logging it. If it matches, every transaction since the last check adds up. If not, Pennywise shows the difference and how many transactions came in since, so you can find the missing or different one. You can also save the bank's number with an **adjustment**, which makes the transactions add up without counting as spending. Home reminds you about accounts that haven't been checked in two weeks.

### 5. Sort what's left

Pennywise picks a category for each new transaction, trying in this order:
1. your rules
2. what you chose before for the same merchant
3. the category in the bank's export
4. keywords for well-known names, such as PAYROLL, NETFLIX, WALMART or SUNOCO
5. Jev, if it's turned on (see below)

Anything it isn't sure about goes to **Sort**, which shows a count in the menu and a reminder on Home. Each card is one merchant or person:
- Swipe right (or **Keep**) to file it under the highlighted suggestion, left (or **Later**) to come back to it.
- Tap any category, or **Other category** for the full list. **Split or edit** opens the full editor.
- Turn on **Always file … like this** before you pick, and a rule files that merchant or person the same way from now on.
- Made a mistake? **Undo**, or the Undo in the message that pops up.

The category you pick is also used the next time that merchant shows up, so the Sort page gets shorter over time.

#### Zelle and Venmo with friends

What you send a friend is different every time: your half of dinner one week, an Uber the next. So a person's card lists each payment on its own line, with its date, amount, note and category:
- Each line starts with a suggestion: your AI model's reading of the note (✨), or what you picked for that person last time. Tap the category on a line to change it.
- Bank statements usually leave out the note you wrote on a Zelle payment. Tap **No note** on a line to type what it was for; with an AI model set up, the category follows what you typed.
- Don't remember? **Keep** files the lines without a category as 🤝 **Friends**: money you paid a friend back for something. **Paid … back for something** files the whole card that way. Money a friend sends you in Friends lowers it, so it shows what went back and forth with friends.
- **All of them as** files every line under one category, and **Always file … like this** then makes a rule (for a roommate's rent, say).
- On money from someone who owes you, **… paid me back** settles what they owe, and never more: a payment past that stays to sort. ↩️ on a line settles that one.

Because of this, the next payment to a person is never filed silently from your last choice, only suggested. Rules still file them.

### Categories

Pennywise starts with a short list of categories in groups, including 🤝 Friends for money with friends when it doesn't matter what for.

Each spending category is also a **need**, a **keeper** or an **extra**:
- **Needs** have to happen: rent, utilities, phone, household, groceries, gas, car, rides and transit, health, personal care, fees, taxes, education.
- **Keepers** are wants you keep on purpose, so you don't go insane. None start as keepers: pick yours, like eating out with friends.
- **Extras** are the wants you'd cut first: everything else, and any category you add until you say otherwise.

On **Manage** they're listed that way; open one to change it. Its transactions follow, past ones too. A single payment can count differently: on its Sort card or in its edit sheet, pick another under **Counts as**, or **Mixed** for a purchase that's part need, part extra. Reports has a **Needs & wants** view with each kind's categories and, for a year, every month as one bar. Money back (a refund, a friend's share) lowers the kind it came back to, and what's still waiting on Sort is shown apart, as not sorted yet.

When it's hard to tell: if not buying it would hurt your health, safety, income, home or getting through a normal day, it's a need, at its plainest. The upgrade on top is a want. Buying to prevent something counts as a need when what it prevents would be a need-level problem (insurance, an oil change, a backup), and as a want otherwise. Unsure? Call it a want, and keep it on purpose.

 On **Manage**, tap one to rename it, change its emoji, move it to another group or hide it; or merge it into another, which moves its transactions (a built-in one is hidden rather than deleted, so updates don't bring it back). Each one shows how many transactions use it, since a change applies to all of them, past ones too. Hidden categories aren't offered any more, but transactions keep them. Transfer, Split, Adjustment and Unsorted can't be changed, because Pennywise relies on them.

Updating from an earlier version moves your transactions from the old, longer list to the new one (for example Restaurants, Fast Food and Takeout all become Eating out). Categories you made yourself stay as they are.

### Starting over

Imported the wrong file? At the bottom of **Manage**, **Start over** can delete all transactions (accounts, categories, rules and people stay, so you can import again) or everything. Run `./scripts/deploy.sh backup` first if you might want it back.

### 6. Add Pennywise to the home screen

In Safari, open your Pennywise address, tap Share, then **Add to Home Screen**.

## Optional: AI sorting with Jev

[Jev](https://typesafe.ai) is TypeSafe AI's classification model. Pennywise asks it to pick one of your categories for merchants it hasn't seen you sort, and sends it your recent choices as examples.
- Jev's confidence decides what happens. At 80% or more, the category is filed automatically. Below that, the transaction goes to the Sort page with Jev's top guesses as the buttons.
- It's asked once per merchant per import, never for merchants you've already sorted, and never for transfers.
- At Jev's published price ($42 per billion input tokens) a year of transactions costs well under a cent.

To turn it on, create an API key at typesafe.ai, add it to `/opt/pennywise/.env` on the server as `TYPESAFE_API_KEY=your-key`, then run `./scripts/deploy.sh restart`.

For a new merchant, Jev receives the transaction's description, amount, date, the account's name and type, the bank's category, your category names, and up to 40 of your recent merchant → category choices. It doesn't receive account numbers or balances. Check TypeSafe's terms for how they handle that data. Without a key, nothing leaves your server and everything else works the same.

To sort transactions that came in before you added the key, use **Ask Jev** on the Sort page.

## Optional: an AI model reads your Zelle notes

Pennywise can ask a language model about your payments with people:
- **Reading notes:** for each Zelle or Venmo payment with a person, the model reads the note and picks one of your categories. When the note says plainly what it was for ("pho 🍜", "uber home", "rent"), the payment is filed and shows on the **Auto-sorted** tab as *Read from the note*. Otherwise it stays on the Sort page with the model's guess. Payments are read as you import them, and **Read my notes** on the Sort page reads the ones already waiting.
- **Notes from screenshots:** bank statements leave out the note you wrote on a Zelle payment, but your Zelle activity in your bank's app shows it. On the Sort or People page, **Notes from screenshots** takes screenshots of your Zelle or Venmo history; the model lists the payments in each, and every note goes on the imported payment with the same amount and direction, a matching name and a date a few days apart at most. Notes you already have are kept, and a payment that could be one of two is left alone.

You choose where your data goes. Add one of these to `/opt/pennywise/.env` on the server, then run `./scripts/deploy.sh restart`:

**Any OpenAI-compatible model** (OpenRouter, Groq, Together, Google Gemini, Mistral, or a server you run with Ollama, LM Studio or vLLM):

```bash
LLM_BASE_URL=https://openrouter.ai/api/v1     # the service's address, up to /chat/completions
LLM_MODEL=model-name                          # the model's name at that service
LLM_API_KEY=your-key                          # leave out if the server doesn't need one
LLM_VISION_MODEL=...                          # only if LLM_MODEL can't read images; used for screenshots
LLM_REASONING_EFFORT=none                     # optional: turns off a thinking model's thinking (see below)
LLM_TIMEOUT_SECONDS=180                       # optional: how long to wait for an answer
```

For screenshots the model has to read images (Gemma 3 and 4, Llama 3.2 Vision, Qwen-VL, GPT-4o mini and Gemini do). Answers are asked for as JSON that follows a schema; servers that don't support that get the schema in the prompt instead, and the answer is checked either way.

For nothing to leave your own machines, run the model yourself: `ollama pull gemma4:12b` on a computer with 16 GB of memory or more, and set `LLM_BASE_URL=http://that-computer:11434/v1` and `LLM_MODEL=gemma4:12b`. The Pennywise server has to be able to reach it (a VPS can't reach your laptop at home without something like Tailscale). Thinking models are slow on a laptop: with `LLM_REASONING_EFFORT=none`, gemma4:12b on an Apple M2 Pro with 16 GB read 7 notes in about 17 seconds and a screenshot in about 22, and got the same answers as with thinking, which took four minutes. `LLM_REASONING_EFFORT` is sent as `reasoning_effort`, which some services don't accept; leave it out if requests fail.

**Claude** from Anthropic: `ANTHROPIC_API_KEY=your-key`, from console.anthropic.com. Pennywise uses Claude Haiku 5.5; at $0.10 per million input tokens, reading a hundred payments or a screenshot costs well under a cent. If `LLM_BASE_URL` is set too, it wins.

To check that a model can do it before you deploy, run the live check from your computer with the same settings. It sends only made-up payments and the sample screenshot in `tests/fixtures`:

```bash
LLM_LIVE_TEST=1 LLM_BASE_URL=... LLM_MODEL=... npx vitest run tests/llmLive.test.ts
```

What the model receives for each payment: the date, amount, whether you sent or received it, and the note. People's names are replaced with "person 1", "person 2" and so on, so it only knows which payments are with the same person. It also gets your category names and up to 20 payments with people you filed yourself, as examples (with names replaced the same way). Screenshots are sent as images, shrunk in your browser first, so the model sees whatever is in them, names included; Pennywise doesn't keep them. Nothing else leaves your server: no account numbers, balances or merchants. Check the terms of the service you pick for how it handles API data. Without any of these settings, nothing is sent anywhere.

## Optional: Plaid bank sync

Pennywise can also pull transactions through Plaid. The Plaid section on the Manage page only appears when `PLAID_CLIENT_ID` and `PLAID_SECRET` are set.
- Plaid offers a free Trial plan for personal use in the US and Canada; check the terms on Plaid's site.
- Set `PLAID_TOKEN_ENCRYPTION_KEY` (`openssl rand -base64 32`). Access tokens are stored encrypted with it.

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Development server |
| `npm run build` / `npm start` | Production build and server |
| `npm run lint` | ESLint |
| `npm test` | Tests (see below) |
| `npm run db:migrate` | Apply database migrations |
| `npm run db:seed` | Add the shared categories (safe to run again) |
| `node scripts/hash-password.mjs` | Print a password hash for `PENNYWISE_PASSWORD_HASH` |
| `./scripts/deploy.sh` | Put Pennywise on your server (see above) |

### Tests

`npm test` runs the unit tests. The database tests (import, accounts, sorting, Apple Pay capture, Plaid sync and server actions) run when `TEST_DATABASE_URL` points at a disposable database that has been migrated and seeded:

```bash
createdb pennywise_test
DATABASE_URL="postgresql://localhost/pennywise_test" npm run db:migrate
DATABASE_URL="postgresql://localhost/pennywise_test" npm run db:seed
TEST_DATABASE_URL="postgresql://localhost/pennywise_test" npm test
```

## Project layout

```
app/
  (auth)/login/           Password login
  (dashboard)/            Home, Transactions, Accounts, Reports, Sort, Import and Manage pages
    _actions/             Server actions (transactions, accounts, categories, sorting, Apple Pay keys, Plaid)
    _components/          Shared pieces: the add/edit sheet, transaction lists, Home, balance checks
    import/               Statement import page and actions
    accounts/             Account list and account pages
    reports/              Months and years
    review/               Sort page
    transactions/         Every transaction in one list
  api/                    Route handlers the pages read from; api/capture is the Apple Pay endpoint
  wizard/                 First-run currency setup
components/               Shared components and shadcn/ui
lib/
  auth.ts, session.ts     Login session
  ledger.ts               Balances, running balances and balance-check verification (no database)
  accounts.ts             Loads ledgers; account groups for Home
  classify.ts             What counts as spending or income, splits included (shared with the browser)
  reports.ts              Spending and income from transactions, by category, day and month, and by need and want
  kinds.ts                Needs, keepers and extras: what each transaction counts as (shared with the browser)
  entries.ts              Saving spending and income with a person and split lines
  people.ts, split.ts     People, what they owe you, and split arithmetic
  rules.ts, merchant.ts   Rules, and readable merchant names
  sortQueue.ts            The Sort page's cards, with undo in sortUndo.ts
  home.ts, accountPage.ts What Home and account pages show
  import/                 Statement parsing and matching
  categorize/             Category suggestions: your history, bank categories, keywords, Jev, and an AI model of your choice for payments with people (llm.ts)
  capture.ts              Apple Pay shortcut keys and card matching
  payee.ts                Normalizes merchant names to recognize repeat merchants
  plaid*.ts, crypto.ts    Optional Plaid sync
prisma/                   Schema, migrations, the built-in categories (categories.mjs) and their seed
scripts/
  deploy.sh               Builds on your computer and deploys over SSH
  server.sh               Its server side: database, pm2, backups, releases
  copy-from-mariadb.mjs   One-time copy from the old MariaDB install
  hash-password.mjs       Password hash helper
tests/                    Vitest tests and sample statements
```

Balances come from `lib/ledger.ts`: an account's balance is its latest `BalanceCheck` plus the transactions dated after it, and each pair of neighbouring checks verifies the transactions between them. Reports are computed straight from transactions by `lib/reports.ts`; whether money counts as spending or income follows its category, so money back in a spending category lowers it.
