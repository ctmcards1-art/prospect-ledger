# MiLB Report

Prospect rankings plus a daily minor league transaction wire. Stats, transactions and the Top 100 itself refresh automatically from MLB's public Stats API.

## How it works

- `ranking-config.json` holds the ranking formula's settings and the industry lists used for the consensus boost.
- `player-notes.csv` holds your optional notes per player (Future Value grade, ETA, write-up).
- `rankings.csv` is only used if automatic ranking is turned off.
- `scripts/update.mjs` reads your rankings, looks up each player on MLB's Stats API, pulls his stats by level and recent transactions, and writes the full data to private storage. `scripts/build-preview.mjs` then writes the free preview to `site/data/site.json`.
- The updater also pulls every player who appeared at an affiliated minor league level this season (several thousand) into `players.json`, using a handful of bulk calls per level.
- `site/index.html` is the website. It shows the Top 150, a searchable and sortable **Players** directory of every minor leaguer, the Transaction Wire, and a page for each player. Ranked prospects get full career stats; everyone else gets the current season by level. Players on an affiliated roster who haven't played yet (recent draftees, injured players) also get a page.
- `.github/workflows/update.yml` runs the updater on a schedule (daily in the offseason, every 30 minutes April through September) and publishes the site to GitHub Pages. It also runs whenever you change a file.

## One-time setup (about 10 minutes)

1. Create a free account at github.com.
2. Create a new **public** repository (public repos get free GitHub Actions minutes and free Pages hosting).
3. Upload everything in this folder to the repository, keeping the folder structure. On the repo page, use **Add file → Upload files** and drag the folder contents in. The `.github` folder must be included; it's hidden on some computers, so check that it uploaded.
4. Go to **Settings → Pages** and set **Source** to **GitHub Actions**.
5. Go to the **Actions** tab, open **Update data and publish site**, and click **Run workflow**.
6. When it finishes (a minute or two), the site address appears in the run summary and under **Settings → Pages**. It looks like `https://YOUR-NAME.github.io/REPO-NAME/`.

## Updating your rankings

Open `rankings.csv` on GitHub, click the pencil icon, edit, and **Commit changes**. The site rebuilds automatically within a couple of minutes.

- `rank` and `name` are required. Use the player's full name as MLB.com lists it.
- If the update log warns that a name matched more than one player, add the `mlb_id` column: the number at the end of the player's MLB.com URL.
- `fv` (20-80 Future Value), `eta` and `blurb` are optional.
- Every time the list changes, the site saves a snapshot, and the Top 100 shows each player's movement since the previous version.

## Automatic Top 150

With `"auto": true` in `ranking-config.json`, every update scores every eligible player with the formula and rebuilds the Top 150. The "How the rankings work" page on the site reads the same settings, so it always matches.

- **Daily movement.** The site keeps one snapshot per day; arrows show the change from the previous day.
- **Graduations.** Players past the rookie limits (`rookieAB`, `rookieIP`) drop off automatically.
- **Early season.** In April and May the formula uses the previous season's stats; from June on it uses the current season.
- **Industry lists.** `consensus` holds the lists that give a boost, each with a `label`, `source`, `boost` and `names`. When a new list comes out, add it (for example a 2027 preseason list) and lower or remove the older ones. If a name matches more than one player, add it to `playerIds` with the player's MLB ID.
- **Weights and eligibility.** Change any number under `weights`, `typicalAge` or `eligibility` and the next update uses it.
- **Your notes.** Add Future Value grades, ETAs and write-ups in `player-notes.csv`. They follow the player wherever he ranks.
- **Ranking by hand instead.** Set `"auto": false` and the site goes back to the order in `rankings.csv`.

## Who gets scored

Every player in affiliated minor league baseball is scored, at every level and age. Players are skipped only if they've graduated (more than `rookieAB` MLB at-bats or `rookieIP` MLB innings) or haven't qualified at any level, unless they're on an industry list.

- **Qualifying at a level.** A level counts only if the player has at least `minAB` at-bats (hitters, default 25) or `minIP` innings (pitchers, default 5) there. A short call-up or rehab stint doesn't earn credit for the higher level; he's credited at the highest level where he qualified.
- **Short stints.** Credit for the highest level builds up with playing time there and is full at `fullLevelPA` plate appearances (default 100) or `fullLevelIP` innings (default 25). Below that he gets a matching share of the step up from the level below.
- **MLB performance.** Prospects who have been called up gain or lose points for how they played in the majors, using the numbers under `mlb`. Good play adds at most `maxGain`; poor play has no limit. If MLB stats can't be loaded, the update keeps the last good list.
- **Injured players.** If this season's sample is under `fallbackPA` plate appearances / `fallbackIP` innings (defaults 100 and 30) and last season's was bigger, last season's stats are used.
- Optional filters `maxAge` and `levels` can be added under `eligibility` to narrow the pool.

## Farm system rankings

Every update also ranks all 30 organizations by how many players they have in the Top 150, with ties going to the system whose players rank higher (#1 = 150 points, #150 = 1 point). The **Farm Systems** page shows each team's count, how many are in the top 10 and top 50, daily movement, and its ranked prospects. The standings are free to view; the full list of each team's prospects is for subscribers. History is kept in `farm-history.json` in private storage.

## Team Top 20 lists

Every update also builds a Top 20 for each organization with the same score (`teamSize` in `ranking-config.json`). A team's players in the Top 150 come first in their overall order; the rest are the team's next-best prospects by score, under the same rules as the Top 150. Each team's page is linked from the Farm Systems page. Free visitors see a team's #1; subscribers see all 20.

## Checking that it's running

The **Actions** tab lists every run. A green check means the data updated. A red X means something failed; click it to see the log. If a run fails, the site keeps showing the last good data.

## Changing the site name

Search for `MiLB Report` in `site/index.html` and replace it (three places: the `<title>`, the `SITE_NAME` line, and the header).

## Data use

MLB's Stats API is free but intended for individual, non-commercial use. Before charging for the site or running ads at scale, look into a licensed stats source. Never copy rankings or write-ups from other publications; the rankings and blurbs here should be your own.

## Subscriptions

$2.99 a month or $30 a year, paid through Stripe. Visitors see the top 10, those players' pages, the farm system standings, each team's #1, the 5 latest moves and "How the rankings work". Subscribers see everything.

**How it works**
- `site/data/site.json` is only the free preview. The full data is kept in a private Supabase storage bucket (`site-data`), and the updater reads and writes it there.
- People sign in with an email and password (Supabase Auth).
- `supabase/functions/membership` is the server: it opens Stripe's payment page, records what Stripe says about each subscription, and gives out 60-second links to the full data, only to accounts that have paid.
- If a card fails, access continues while Stripe retries it, and ends when Stripe cancels the subscription.

**Don't merge this into `main` until steps 1-5 are done.** If the settings are missing, the update stops with an error and the live site stays as it was.

### Setup
1. **Supabase.** Create a project. Run `supabase/migrations/20261222000000_memberships.sql` in the SQL Editor, and deploy the `membership` function with JWT verification off.
2. **Stripe.** Create one product, "MiLB Report", with two recurring prices in USD: $2.99 monthly with lookup key `milb_monthly`, and $30.00 yearly with lookup key `milb_yearly`. Turn on the customer portal (Settings > Billing > Customer portal) with canceling allowed. Under Billing settings, have failed subscriptions cancel after the last retry.
3. **Stripe webhook.** Add an endpoint at `https://YOUR-PROJECT.supabase.co/functions/v1/membership/webhook` for `customer.subscription.created`, `.updated`, `.deleted`, `.paused` and `.resumed`.
4. **Keys.** Never put a secret key in this repo or in a chat.
   - Supabase > Edge Functions > Secrets: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.
   - GitHub > Settings > Secrets and variables > Actions: `SUPABASE_URL`, `SUPABASE_SECRET_KEY`.
   - `site/index.html`: `SUPABASE_URL` and `SUPABASE_KEY` (the *publishable* key, which is safe to be public).
5. **Login emails.** Supabase's built-in email only reaches your own team, so password resets won't reach customers. Connect an email sender (for example Resend) under Authentication > SMTP. In Authentication > URL Configuration, set the Site URL to `https://milbreport.com` and add it as a redirect URL.
6. **Try it with Stripe's test keys first** (test card 4242 4242 4242 4242), then swap in the live key, the live webhook secret and live copies of the two prices. Clear the `memberships` table when you switch.

### Changing things
- Free preview size: `FREE_RANKS` and `FREE_MOVES` in `scripts/build-preview.mjs`.
- Prices: change `PLANS` in both `supabase/functions/membership/app.js` and `site/index.html`, and the prices in Stripe. The server refuses to charge a price that doesn't match.
- Tests: `node --test test/*.test.mjs`. They run before every update.

### Limits
Older copies of the full data remain in this repo's public history, and the formula and updater code are public. Making the repo private fixes both, but GitHub Pages on a private repo needs a paid GitHub plan.
